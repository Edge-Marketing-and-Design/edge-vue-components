#!/usr/bin/env node
// Turns a snapshot (snapshot.mjs) into what the rebuild works from:
//
//   analysis/scope.json      what the site uses and how each part is carried over
//   analysis/layouts/*.json  every page, post and template, normalized: Elementor
//                            (elementor.mjs), Divi 4/5 (divi.mjs), block editor
//                            (blocks.mjs), anything else from its HTML (html.mjs),
//                            with leftovers converted by fallback.mjs
//   analysis/patterns.json   sections grouped by structure: the block library candidates
//   analysis/media.json      every image the site shows, with alt text and where it is used
//   analysis/urls.json       every old URL path and the item it belongs to
//   analysis/plan.md         the whole picture for the person and the agent
//
//   node analyze.mjs --snapshot importfiles/<site>/wordpress
import { revealClasses } from './reveal.mjs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { blockTokens, normalizeBlocks } from './blocks.mjs'
import { originalUploadUrl, sitePath } from './content.mjs'
import { diviTokens, normalizeDivi } from './divi.mjs'
import { kitTokens, normalizeDocument, signature, walkWidgets } from './elementor.mjs'
import { resolveFallbacks } from './fallback.mjs'
import { extractChrome, htmlToSections } from './html.mjs'

// How each kind of feature (compat `features`) is carried over. Nothing stops
// an import.
export const FEATURE_PLANS = {
  commerce: 'Products become a catalog custom post type (title, price, sale price, images, description, attributes, SKU); cart, checkout and accounts are not rebuilt, so buy buttons point to the contact page (or the old store until launch).',
  membership: 'Restricted items (restricted: true) are imported as drafts and listed; set their access in the Hub before publishing.',
  community: 'Forum and profile pages are imported as pages from their HTML; posting and profiles are listed in the report.',
  lms: 'Courses and lessons become custom post types with their content; enrolment and progress are listed in the report.',
  events: 'Events become a custom post type with event: true (dates, time zone, venue, cost, links).',
  multilingual: 'The default language is the site; every other language\'s pages are listed with their translations for a second pass or a second site.',
  builder: 'Pages built with it are converted from their rendered HTML.',
}

// ACF field types with a direct CMS custom post field.
export const ACF_SUPPORTED = new Set(['text', 'textarea', 'wysiwyg', 'number', 'email', 'url', 'image', 'select', 'radio', 'true_false', 'button_group', 'repeater', 'date_picker', 'date_time_picker', 'link', 'oembed'])

const readJson = async file => JSON.parse(await readFile(file, 'utf8'))
const readText = async file => readFile(file, 'utf8').catch(() => null)
const writeJson = (file, data) => writeFile(file, `${JSON.stringify(data, null, 2)}\n`)

export async function loadSnapshot(dir) {
  const items = {}
  for (const file of await readdir(path.join(dir, 'items')).catch(() => [])) {
    if (file.endsWith('.json')) items[file.slice(0, -5)] = await readJson(path.join(dir, 'items', file))
  }
  return {
    manifest: await readJson(path.join(dir, 'snapshot.json')),
    site: await readJson(path.join(dir, 'site.json')),
    compat: await readJson(path.join(dir, 'compat.json')),
    templates: (await readJson(path.join(dir, 'templates.json'))).items || [],
    media: await readJson(path.join(dir, 'media.json')),
    items,
    // Full public pages (pages.mjs or crawl.mjs): key -> HTML.
    pages: await loadPages(dir),
  }
}

async function loadPages(dir) {
  const index = await readJson(path.join(dir, 'pages', 'index.json')).catch(() => ({}))
  const pages = {}
  for (const [key, entry] of Object.entries(index)) {
    if (entry.file) {
      const html = await readText(path.join(dir, 'pages', entry.file))
      if (html) pages[key] = html
    }
  }
  return pages
}

// Colors, fonts and widths from whatever the site defines: the Elementor kit,
// Divi's options and global colors, theme.json, the customizer.
export function siteTokens(site) {
  const sources = []
  const merged = { colors: {}, fonts: {}, containerWidth: null, breakpoints: { mobile: 767, tablet: 1024 } }
  const add = (name, tokens) => {
    if (!tokens || (!Object.keys(tokens.colors).length && !Object.keys(tokens.fonts).length)) return
    sources.push(name)
    for (const [id, color] of Object.entries(tokens.colors)) merged.colors[id] ??= { ...color, source: name }
    for (const [id, font] of Object.entries(tokens.fonts)) merged.fonts[id] ??= { ...font, source: name }
    merged.containerWidth ??= tokens.containerWidth
    if (sources.length === 1) merged.breakpoints = tokens.breakpoints
  }
  if (site.elementor) add('elementor', kitTokens(site.elementor.kit || {}))
  if (site.divi) add('divi', diviTokens(site.divi))
  if (site.blockTheme || site.globalStyles?.palette?.theme) add('theme.json', blockTokens(site.globalStyles))
  const mods = { colors: {}, fonts: {}, containerWidth: null, breakpoints: merged.breakpoints }
  const visit = (value, key) => {
    if (typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) && /colou?r|palette|accent|primary|secondary|link|background|text/i.test(key)) mods.colors[`theme:${key}`] = { title: key, color: value, system: false }
    else if (typeof value === 'string' && /font[-_]?family|font$/i.test(key) && value.length < 60 && !/^\d/.test(value)) mods.fonts[`theme:${key}`] = { title: key, family: value.split(',')[0].replace(/["']/g, ''), weight: null }
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) visit(v, key ? `${key}.${k}` : k)
  }
  visit(site.themeMods || {}, '')
  add('theme settings', mods)
  return { ...merged, sources }
}

function wpautop(text) {
  return String(text || '').split(/\n\s*\n/).map(part => part.trim()).filter(Boolean).map(part => (/^<(h[1-6]|ul|ol|div|table|blockquote|figure|p|img|iframe|form)\b/i.test(part) ? part : `<p>${part.replace(/\n/g, '<br>')}</p>`)).join('\n')
}

// Normalizes every page, post and template with the converter its data
// calls for, then converts leftovers (fallback.mjs). Collects image refs.
export function normalizeAll(snapshot) {
  const tokens = siteTokens(snapshot.site)
  const media = new Map(snapshot.media.map(item => [item.id, item]))
  const refs = []
  const collect = (ref, where) => refs.push({ ...ref, where })
  const baseUrl = snapshot.site.url
  const docs = []
  const fallbacks = { html: 0, settings: 0, embed: 0, empty: 0 }
  const convert = (key, { elementor, divi, blocks, contentRaw, html, page }) => {
    let converter
    let sections
    if (elementor) {
      converter = 'elementor'
      sections = normalizeDocument(elementor, { tokens, docKey: key, collect })
    }
    else if (divi) {
      converter = divi.format === 5 ? 'divi5' : 'divi4'
      sections = normalizeDivi({ content: contentRaw, blocks: divi.blocks }, { tokens, media, docKey: key, collect })
    }
    else if (blocks?.length) {
      converter = 'blocks'
      sections = normalizeBlocks(blocks, { tokens, docKey: key, collect })
    }
    else {
      converter = 'html'
      sections = htmlToSections(html || page || wpautop(contentRaw), { collect, where: key, baseUrl })
    }
    const stats = resolveFallbacks(sections, { rendered: html || page, converter, collect, docKey: key, baseUrl })
    for (const [k, v] of Object.entries(stats)) fallbacks[k] += v
    return { converter, sections, fallbacks: stats }
  }
  for (const [type, items] of Object.entries(snapshot.items)) {
    for (const item of items) {
      const key = `${type}:${item.id}`
      const result = convert(key, { elementor: item.elementor?.data, divi: item.divi, blocks: item.blocks, contentRaw: item.contentRaw, html: item.html, page: snapshot.pages?.[key] })
      docs.push({ key, kind: 'item', type, id: item.id, title: item.title, path: item.path, builder: item.builder, ...result })
    }
  }
  for (const template of snapshot.templates) {
    if (template.templateType === 'kit') continue
    const key = `template:${template.id}`
    const result = convert(key, { elementor: template.data, divi: template.divi, blocks: template.blocks, contentRaw: template.contentRaw })
    if (!result.sections.length) continue
    docs.push({ key, kind: 'template', source: template.source || 'elementor', templateType: template.templateType, id: template.id, title: template.title, conditions: template.conditions, ...result })
  }
  // No header or footer template: take them from the front page as rendered.
  for (const area of ['header', 'footer']) {
    if (docs.some(doc => doc.kind === 'template' && doc.templateType === area)) continue
    const frontKey = snapshot.site.frontPage ? `page:${snapshot.site.frontPage}` : Object.keys(snapshot.pages || {})[0]
    const page = snapshot.pages?.[frontKey] || Object.values(snapshot.pages || {})[0]
    if (!page) continue
    const chrome = extractChrome(page, { collect, where: `page-${area}`, baseUrl })
    if (chrome[area].length) docs.push({ key: `page-${area}`, kind: 'template', source: 'page-html', templateType: area, id: `page-${area}`, title: `${area} (from the rendered page)`, conditions: ['all pages'], converter: 'html', sections: chrome[area], fallbacks: {} })
  }
  return { tokens, docs, refs, fallbacks }
}

export function buildScope(snapshot, docs, fallbacks = {}) {
  const { compat, site } = snapshot
  const notes = []
  const counts = {}
  for (const doc of docs) counts[doc.converter] = (counts[doc.converter] || 0) + 1
  notes.push(`Converters: ${Object.entries(counts).map(([name, n]) => `${name} ${n}`).join(', ')}.`)
  if (counts.divi5) notes.push('Divi 5 layouts convert from their block attributes; compare those pages closely in step 15.')
  if (counts.html) notes.push(`${counts.html} item(s) convert from their rendered HTML (no structured layout data); compare them closely in step 15.`)
  if (fallbacks.html || fallbacks.settings) notes.push(`${fallbacks.html || 0} element(s) converted through their rendered HTML and ${fallbacks.settings || 0} through their settings (no dedicated mapping).`)
  if (fallbacks.embed) notes.push(`${fallbacks.embed} embed(s) with scripts: rebuild them as embeds (iframe or the provider's embed) in their blocks.`)
  const builders = Object.entries(compat.builders || {}).filter(([, n]) => n).map(([name, n]) => `${name} ${n}`)
  if (builders.length) notes.push(`Builders: ${builders.join(', ')}.`)
  if (compat.source === 'crawl') notes.push('Crawled without the plugin: content, menus and media come from the public pages only.')
  if (compat.comments?.approved) notes.push(`${compat.comments.approved} approved comments: the CMS has no comments; their count per post is in the report.`)
  for (const pack of compat.addonPacks || []) notes.push(`Widget pack ${pack.name}: its widgets convert through their rendered HTML.`)
  for (const form of compat.formPlugins || []) notes.push(`${form.name} forms become CMS forms with the same fields, from their rendered HTML.`)
  const popups = snapshot.templates.filter(t => t.templateType === 'popup')
  if (popups.length) notes.push(`${popups.length} popup(s) become sections or a CTA block on the pages they showed on: ${popups.map(t => t.title).join(', ')}.`)
  const loops = snapshot.templates.filter(t => t.templateType === 'loop-item')
  if (loops.length) notes.push(`${loops.length} loop item template(s) define post cards: the list block's card follows them.`)
  const restricted = Object.values(snapshot.items).flat().filter(item => item.restricted)
  if (restricted.length) notes.push(`${restricted.length} restricted item(s): imported as drafts, listed for access settings.`)
  if (site.multilingual) notes.push(`Multilingual (${site.multilingual.plugin}): languages ${site.multilingual.languages.join(', ')}; default ${site.multilingual.default}.`)

  const acf = []
  for (const group of site.acfFieldGroups || []) {
    for (const field of flattenAcf(group.fields)) {
      if (!ACF_SUPPORTED.has(field.type)) acf.push({ group: group.title, field: field.name, type: field.type, plan: ACF_PLANS[field.type] || 'Stored as text with its value as written.' })
    }
  }
  const customTypes = (site.postTypes || []).filter(type => !type.builtin && type.published > 0).map(type => ({ name: type.name, label: type.label, published: type.published, rewriteSlug: type.rewriteSlug }))
  const fallbackWidgets = {}
  for (const doc of docs) {
    if (doc.converter === 'html') continue
    for (const widget of walkWidgets(doc.sections)) if (widget.via && widget.origin !== 'html') (fallbackWidgets[widget.origin] ||= new Set()).add(doc.key)
  }

  return {
    status: 'ready',
    behaviors: collectBehaviors(snapshot, docs),
    features: (compat.features || compat.outOfScope || []).map(feature => ({ ...feature, plan: FEATURE_PLANS[feature.kind] || 'Converted from its public pages.' })),
    notes,
    converters: counts,
    fallbacks,
    convertedViaFallback: Object.entries(fallbackWidgets).map(([origin, keys]) => ({ origin, docs: [...keys] })),
    shortcodes: compat.shortcodes || {},
    customPostTypes: customTypes,
    acfFields: acf,
  }
}

// What moves on the original, from the builders' own settings: sliders and
// their controls, overlays, sticky headers, post-fed lists. The behavior
// probe (reference/behavior-probe.js) adds what only the live page shows.
export function collectBehaviors(snapshot, docs) {
  const out = []
  const options = snapshot.site.divi?.options || {}
  if (snapshot.site.divi && options.divi_fixed_nav !== 'off')
    out.push({ kind: 'header', where: 'site', source: 'Divi theme option (fixed navigation, on by default)', sticky: true, shrinks: true, heights: { top: Number(options.menu_height) || 66, scrolled: Number(options.minimized_menu_height) || 40 } })
  for (const doc of docs) {
    for (const section of doc.sections) {
      if (section.style?.sticky) out.push({ kind: 'header', where: doc.key, title: doc.title, source: 'Elementor sticky', sticky: true, settings: section.style.sticky })
    }
    for (const widget of walkWidgets(doc.sections)) {
      if (widget.behavior) out.push({ kind: widget.behavior.kind, where: doc.key, title: doc.title, origin: widget.origin, ...widget.behavior, ...(widget.type === 'slider' ? { slides: widget.content.slides.length, overlays: widget.content.slides.map(s => s.overlay?.value).filter(Boolean) } : {}) })
      else if (widget.type === 'postList') out.push({ kind: 'posts', where: doc.key, title: doc.title, origin: widget.origin, postType: widget.content.postType, count: widget.content.count })
      else if (['accordion', 'tabs'].includes(widget.type)) out.push({ kind: widget.type, where: doc.key, title: doc.title, origin: widget.origin, items: widget.content.items.length })
      for (const animation of [widget.style?.animation, widget.style?.mediaAnimation].filter(Boolean)) {
        const classes = revealClasses(animation)
        const target = animation.target || null
        const same = out.find(b => b.kind === 'reveal' && b.where === doc.key && b.classes === classes && b.widget === widget.type && (b.target || null) === target)
        if (same) {
          same.count++
          same.ids.push(widget.id)
        }
        else out.push({ kind: 'reveal', where: doc.key, title: doc.title, widget: widget.type, ...(target ? { target } : {}), animation, classes, count: 1, ids: [widget.id] })
      }
    }
  }
  return out
}

// ACF field types without a direct CMS field, and how they are stored.
export const ACF_PLANS = {
  gallery: 'An array of images.',
  file: 'A link to the file (uploaded by a person in the Hub; files are not media).',
  relationship: 'An array of the related entries\' slugs and titles.',
  post_object: 'The related entry\'s slug and title.',
  page_link: 'A URL to the page\'s new path.',
  taxonomy: 'Tags.',
  user: 'The user\'s display name as text.',
  google_map: 'The address as text (and a map embed in the detail block).',
  color_picker: 'The color as text.',
  checkbox: 'An array of options.',
  flexible_content: 'An array of items with a "layout" option field and every layout\'s fields.',
  group: 'Nested fields with dotted paths.',
  clone: 'The cloned fields, flattened.',
  time_picker: 'Text.',
  password: 'Left out (never imported).',
}

function flattenAcf(fields, prefix = '') {
  const out = []
  for (const field of fields || []) {
    out.push({ ...field, name: prefix + field.name })
    if (field.type !== 'repeater' && field.subFields) out.push(...flattenAcf(field.subFields, `${prefix}${field.name}.`))
  }
  return out
}

// Sections of pages and saved templates grouped by structure. Patterns
// that occur twice or more are the block library; one-offs become their
// own block or reuse the closest pattern.
export function groupPatterns(docs) {
  const groups = new Map()
  for (const doc of docs) {
    // Pages and saved sections make the library; posts and entries become posts.
    if (doc.kind === 'item' && doc.type !== 'page') continue
    if (doc.kind === 'template' && ['header', 'footer', 'popup', 'single', 'archive', 'loop-item', 'body'].includes(doc.templateType)) continue
    doc.sections.forEach((section, index) => {
      const sig = signature(section)
      if (!groups.has(sig)) groups.set(sig, { signature: sig, occurrences: [] })
      groups.get(sig).occurrences.push({ doc: doc.key, title: doc.title, sectionId: section.id, index, hasBackground: Boolean(section.style?.background), width: section.layout?.width || 'boxed' })
    })
  }
  const patterns = [...groups.values()]
    .sort((a, b) => b.occurrences.length - a.occurrences.length)
    .map((group, i) => {
      const first = group.occurrences[0]
      const doc = docs.find(d => d.key === first.doc)
      const section = doc.sections[first.index]
      return {
        id: `p${String(i + 1).padStart(2, '0')}`,
        signature: group.signature,
        count: group.occurrences.length,
        widgetTypes: [...new Set([...walkWidgets([section])].map(w => w.type))],
        variants: { background: group.occurrences.some(o => o.hasBackground), fullWidth: group.occurrences.some(o => o.width === 'full') },
        occurrences: group.occurrences,
      }
    })
  return patterns
}

// Every image the site shows: Elementor references, featured images,
// images in HTML content, the logo and icon, with library metadata.
export function collectMedia(snapshot, refs) {
  const library = new Map()
  for (const item of snapshot.media) library.set(item.id, item)
  const byUrl = new Map()
  const libraryByUrl = new Map(snapshot.media.map(item => [item.url, item]))
  const add = (url, wpId, alt, where) => {
    if (!url || /^data:/.test(url)) return
    const original = originalUploadUrl(url)
    const lib = (wpId && library.get(wpId)) || libraryByUrl.get(original) || libraryByUrl.get(url)
    const key = lib?.url || original
    if (!byUrl.has(key)) {
      byUrl.set(key, {
        url: key,
        wpId: lib?.id || wpId || null,
        alt: lib?.alt || alt || '',
        caption: lib?.caption || '',
        title: lib?.title || '',
        mime: lib?.mime || null,
        width: lib?.width || null,
        height: lib?.height || null,
        svg: /\.svg(\?|$)/i.test(key) || lib?.mime === 'image/svg+xml',
        aliases: [],
        usedIn: [],
      })
    }
    const entry = byUrl.get(key)
    if (url !== key && !entry.aliases.includes(url)) entry.aliases.push(url)
    if (!entry.alt && alt) entry.alt = alt
    entry.usedIn.push(where)
  }
  for (const ref of refs) add(ref.url, ref.wpId, ref.alt, ref.where)
  for (const [type, items] of Object.entries(snapshot.items)) {
    for (const item of items) {
      if (item.featuredImage) add(item.featuredImage.url, item.featuredImage.id, item.featuredImage.alt, `${type}:${item.id}:featured`)
      for (const html of [item.html, item.contentRaw]) {
        for (const match of String(html || '').matchAll(/<img[^>]+src="([^"]+)"[^>]*>/g)) {
          const alt = /alt="([^"]*)"/.exec(match[0])?.[1] || ''
          add(match[1], null, alt, `${type}:${item.id}:content`)
        }
      }
    }
  }
  if (snapshot.site.logo) add(snapshot.site.logo.url, snapshot.site.logo.id, snapshot.site.logo.alt, 'site:logo')
  if (snapshot.site.siteIcon) add(snapshot.site.siteIcon.url, snapshot.site.siteIcon.id, '', 'site:icon')
  // Images only the rendered pages know: theme and plugin graphics in <img>,
  // inline styles, stylesheets in the page, and inline scripts (hover swaps,
  // sliders). They aren't in the media library but the rebuild uses them.
  const host = (() => { try { return new URL(snapshot.site.url).host.replace(/^www\./, '') } catch { return '' } })()
  const known = new Set([...byUrl.keys()].map(url => url.replace(/^https?:\/\/(www\.)?/, '')))
  for (const [key, html] of Object.entries(snapshot.pages || {})) {
    const head = String(html).split(/<header\b|id="main-header"/)[0].length
    for (const match of String(html).matchAll(/(?:https?:)?\/\/[^"'()\s<>]+?\.(?:png|jpe?g|gif|webp|svg)(?=["'()\s<>?])/gi)) {
      let url = match[0].startsWith('//') ? `https:${match[0]}` : match[0]
      url = url.replace(/\\\//g, '/')
      const bare = url.replace(/^https?:\/\/(www\.)?/, '')
      if (!host || !bare.startsWith(host) || !/\/wp-content\/(themes|plugins|uploads)\//.test(bare) || /\/(emoji|gravatar|wp-includes)\//.test(bare)) continue
      if (known.has(bare) || known.has(originalUploadUrl(url).replace(/^https?:\/\/(www\.)?/, ''))) continue
      known.add(bare)
      add(url, null, '', `page-html:${key}${match.index < head ? ':head' : ''}`)
      byUrl.get(url) && (byUrl.get(url).asset = /\/wp-content\/(themes|plugins)\//.test(bare) ? 'theme or plugin file' : 'upload not in the content')
    }
  }
  for (const entry of byUrl.values()) entry.usedIn = [...new Set(entry.usedIn)]
  return [...byUrl.values()]
}

// Old URL paths: every item, term archive and the posts page.
export function buildUrls(snapshot) {
  const siteUrl = snapshot.site.url
  const urls = []
  for (const [type, items] of Object.entries(snapshot.items)) {
    for (const item of items) urls.push({ path: sitePath(item.link, siteUrl) || item.path, type, id: item.id, slug: item.slug, title: item.title, parent: item.parent })
  }
  for (const tax of snapshot.site.taxonomies || []) {
    for (const term of tax.terms) {
      if (!term.count) continue
      const base = tax.name === 'category' ? 'category' : tax.name === 'post_tag' ? 'tag' : tax.name
      urls.push({ path: `/${base}/${term.slug}/`, type: `term:${tax.name}`, id: term.id, slug: term.slug, title: term.name })
    }
  }
  return urls
}

function pageTree(snapshot) {
  const pages = snapshot.items.page || []
  const children = new Map()
  for (const page of pages) {
    const parent = page.parent || 0
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(page)
  }
  const lines = []
  const walk = (parent, depth) => {
    for (const page of (children.get(parent) || []).sort((a, b) => a.menuOrder - b.menuOrder || a.title.localeCompare(b.title))) {
      const flags = [page.id === snapshot.site.frontPage ? 'front page' : null, page.id === snapshot.site.postsPage ? 'posts page' : null, page.builder].filter(Boolean)
      lines.push(`${'  '.repeat(depth)}- ${page.title} \`${page.path}\` (${flags.join(', ')})`)
      walk(page.id, depth + 1)
    }
  }
  walk(0, 0)
  return lines
}

export function buildPlan({ snapshot, tokens, docs, scope, patterns, media }) {
  const { site, compat } = snapshot
  const patternOf = new Map()
  for (const pattern of patterns) for (const o of pattern.occurrences) patternOf.set(`${o.doc}#${o.sectionId}`, pattern.id)
  const lines = []
  const push = (...l) => lines.push(...l)
  const builder = [compat.elementor ? `Elementor ${compat.elementor.version}${compat.elementor.pro ? ` with Pro ${compat.elementor.pro}` : ''}` : null, compat.divi || site.divi ? `Divi ${(compat.divi || site.divi).version}` : null].filter(Boolean).join(', ') || 'no structured builder'
  push(`# Import plan: ${site.name}`, '', `Source ${site.url}, snapshot ${snapshot.manifest.fetchedAt}${site.plugin ? ` (plugin ${site.plugin})` : ' (crawled)'}. ${site.wordpress ? `WordPress ${site.wordpress}, theme ${site.theme?.name}, ` : ''}${builder}.`, '')
  push('## How it converts', '', ...scope.notes.map(n => `- ${n}`), '')
  if (scope.features.length) push('Features and how they come over:', '', ...scope.features.map(f => `- ${f.name} (${f.kind}): ${f.plan}`), '')
  if (scope.convertedViaFallback.length) push('Converted through their HTML or settings (no dedicated mapping; compare these closely):', '', ...scope.convertedViaFallback.map(w => `- \`${w.origin}\`: ${w.docs.join(', ')}`), '')
  if (Object.keys(scope.shortcodes).length) push(`Shortcodes in content (converted from their rendered HTML): ${Object.entries(scope.shortcodes).map(([k, v]) => `\`[${k}]\` ×${v}`).join(', ')}.`, '')
  push('## Behavior', '', 'From the builders\' settings (run reference/behavior-probe.js on every page for what only the live site shows: sticky and shrinking headers, hover and click interactions, overlays):', '', ...(scope.behaviors.length ? scope.behaviors.map(b => `- ${b.kind}${b.title ? ` on ${b.title}` : ''}${b.origin ? ` (\`${b.origin}\`)` : ''}: ${JSON.stringify(Object.fromEntries(Object.entries(b).filter(([k]) => !['kind', 'where', 'title', 'origin'].includes(k))))}`) : ['- None in the settings.']), '')
  push('## Theme', '', `From: ${tokens.sources.join(', ') || 'nothing defined; take colors and fonts from the screenshots (style probe)'}.`, '', 'Colors:', '', ...Object.entries(tokens.colors).map(([id, c]) => `- ${c.title} (\`${id}\`${c.system ? ', system' : ''}, ${c.source}): ${c.color}`), '', 'Fonts:', '', ...Object.entries(tokens.fonts).map(([id, f]) => `- ${f.title} (\`${id}\`, ${f.source}): ${f.family || 'default'} ${f.weight || ''}`.trimEnd()), '', `Content width ${tokens.containerWidth || 'unknown'} px; breakpoints mobile ≤${tokens.breakpoints.mobile}, tablet ≤${tokens.breakpoints.tablet}.`, '')
  const chrome = docs.filter(d => d.kind === 'template' && ['header', 'footer'].includes(d.templateType))
  push('## Site chrome', '', ...(chrome.length ? chrome.map(d => `- ${d.templateType}: "${d.title}" (${d.source}, ${d.id}, conditions ${JSON.stringify(d.conditions)}): ${[...walkWidgets(d.sections)].map(w => w.type).join(', ')}`) : ['- No header or footer found in templates or pages: run pages.mjs, or build them from the screenshots.']), '')
  push('## Block library candidates', '', '| Pattern | Uses | Structure | Widgets | Where |', '| --- | --- | --- | --- | --- |', ...patterns.map(p => `| ${p.id} | ${p.count} | \`${p.signature}\` | ${p.widgetTypes.join(', ')} | ${[...new Set(p.occurrences.map(o => o.title))].join(', ')} |`), '')
  push('## Pages', '', ...pageTree(snapshot), '')
  for (const doc of docs.filter(d => d.kind === 'item' && d.type === 'page')) push(`- ${doc.title} (${doc.converter}): ${doc.sections.map(s => patternOf.get(`${doc.key}#${s.id}`) || '?').join(' → ') || 'no content'}`)
  push('')
  const types = (site.postTypes || []).filter(t => t.published)
  push('## Content', '', ...types.map(t => `- ${t.label} (\`${t.name}\`${t.builtin ? '' : ', custom'}): ${t.published}`), '')
  for (const tax of site.taxonomies || []) if (tax.terms.length) push(`- ${tax.label}: ${tax.terms.map(t => `${t.name} (${t.count})`).join(', ')}`)
  push('')
  if (scope.customPostTypes.length) push('Custom post types become CMS custom post types (an index/detail page with marked detail blocks; entries by post.create with values).', '')
  if (scope.acfFields.length) push('ACF fields stored another way:', '', ...scope.acfFields.map(f => `- ${f.group} / ${f.field} (${f.type}): ${f.plan}`), '')
  push('## Menus', '')
  for (const menu of site.menus || []) push(`- ${menu.name} (${menu.locations.join(', ') || 'no location'}): ${menu.items.filter(i => !i.parent).map(i => i.title).join(', ')}`)
  push('')
  const forms = docs.flatMap(d => [...walkWidgets(d.sections)].filter(w => w.type === 'form').map(w => `${d.title}: "${w.content.name}" (${w.content.fields.length} fields${w.content.emailTo ? `, to ${w.content.emailTo}` : ''})`))
  push('## Forms', '', ...(forms.length ? forms.map(f => `- ${f}`) : ['- None found.']), '')
  const svgs = media.filter(m => m.svg).length
  push('## Media', '', `${media.length} images in use (${snapshot.media.length} in the library)${svgs ? `; ${svgs} SVG to render to PNG before upload` : ''}. ${media.filter(m => !m.alt).length} have no alt text.`, '')
  push('## SEO', '', `SEO plugin: ${site.seoPlugin?.name || 'none'}. Permalinks: \`${site.permalinkStructure || 'plain'}\`.`, '')
  return `${lines.join('\n')}\n`
}

export async function analyze(dir) {
  const snapshot = await loadSnapshot(dir)
  const { tokens, docs, refs, fallbacks } = normalizeAll(snapshot)
  const scope = buildScope(snapshot, docs, fallbacks)
  const patterns = groupPatterns(docs)
  const media = collectMedia(snapshot, refs)
  const urls = buildUrls(snapshot)
  const out = path.join(dir, 'analysis')
  await mkdir(path.join(out, 'layouts'), { recursive: true })
  for (const doc of docs) await writeJson(path.join(out, 'layouts', `${doc.key.replace(':', '-')}.json`), doc)
  await writeJson(path.join(out, 'tokens.json'), tokens)
  await writeJson(path.join(out, 'scope.json'), scope)
  await writeJson(path.join(out, 'patterns.json'), patterns)
  await writeJson(path.join(out, 'media.json'), media)
  await writeJson(path.join(out, 'urls.json'), urls)
  const plan = buildPlan({ snapshot, tokens, docs, scope, patterns, media })
  await writeFile(path.join(out, 'plan.md'), plan)
  return { scope, patterns: patterns.length, media: media.length, docs: docs.length, urls: urls.length }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--snapshot')
  if (index < 0 || !process.argv[index + 1]) {
    console.error('Usage: analyze.mjs --snapshot <snapshot folder>')
    process.exit(1)
  }
  try {
    const result = await analyze(process.argv[index + 1])
    console.log(JSON.stringify({ converters: result.scope.converters, fallbacks: result.scope.fallbacks, features: result.scope.features.map(f => f.name), docs: result.docs, patterns: result.patterns, media: result.media, urls: result.urls }, null, 2))
  }
  catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
