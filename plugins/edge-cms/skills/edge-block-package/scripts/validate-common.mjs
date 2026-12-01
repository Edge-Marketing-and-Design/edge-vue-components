// Shared assertions for Edge CMS Template v2 block packages. Copied into each package by scaffold.mjs.
import assert from 'node:assert/strict'
import { renderTemplateAsync } from '@edgedev/template-engine'

export const requiredBlockKeys = ['docId', 'name', 'content', 'templateVersion', 'template', 'schema', 'dataSources', 'values', 'Instructions', 'aiInstructions', 'tags', 'themes', 'type', 'previewType', 'synced', 'version']
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'path'])

export const assertBalancedHtml = (html, label) => {
  const stack = []
  for (const match of html.matchAll(/<\/?([a-z][\w-]*)(?:\s[^<>]*?)?\/?\s*>/gi)) {
    const tagName = match[1].toLowerCase()
    if (voidTags.has(tagName) || /\/\s*>$/.test(match[0])) continue
    if (match[0].startsWith('</')) { assert.equal(stack.pop(), tagName, `${label} has an unmatched closing </${tagName}>`); continue }
    stack.push(tagName)
  }
  assert.deepEqual(stack, [], `${label} has unclosed tags: ${stack.join(', ')}`)
}

export const defaults = block => Object.fromEntries(Object.entries(block.schema).map(([key, input]) => [key, input.value]))

/**
 * The design node a block was built from: the manifest entry's `design` and
 * the block's `meta.design` (cms-blocks contract, Library block). Same rules
 * as the Hub's block.create and block.draft checks. Empty means absent or valid.
 */
const designReferenceFields = { figma: { required: ['file', 'node'], optional: ['name'] }, handoff: { required: ['path'], optional: ['section', 'name'] } }
export const designReferenceProblems = (design, label = 'design') => {
  if (design === undefined || design === null) return []
  if (!design || typeof design !== 'object' || Array.isArray(design)) return [`${label} must be an object: { source: "figma", file, node, name? } or { source: "handoff", path, section?, name? }`]
  const shape = designReferenceFields[design.source]
  if (!shape) return [`${label}.source must be "figma" or "handoff"`]
  const problems = []
  for (const key of shape.required) if (typeof design[key] !== 'string' || !design[key].trim()) problems.push(`${label}.${key} is required for source "${design.source}"`)
  for (const key of Object.keys(design)) {
    if (key === 'source') continue
    if (!shape.required.includes(key) && !shape.optional.includes(key)) problems.push(`${label}.${key} is not a design reference field`)
    else if (typeof design[key] !== 'string') problems.push(`${label}.${key} must be a string`)
  }
  return problems
}
export const assertDesignReference = (design, label) => {
  const problems = designReferenceProblems(design, label)
  assert.deepEqual(problems, [], problems.join('\n'))
}

/** Render a block with its default values; `sources` maps a data-source name to sample records. */
export const renderBlock = (block, { values = defaults(block), sources = {} } = {}) => {
  let template = block.template
  for (const name of Object.keys(sources)) template = template.replaceAll(`source("${name}")`, name)
  return renderTemplateAsync(template, { ...values, ...sources }, {}, { templateVersion: 2 })
}

/** Same normalization the public renderer applies to a block name before looking up a Vue override. */
export const toCamelFromLabel = (label) => {
  const tokens = String(label).replace(/[^A-Z0-9]+/gi, ' ').trim().split(/\s+/)
  return tokens[0].toLowerCase() + tokens.slice(1).map(s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()).join('')
}

const validateInput = (input, location) => {
  assert.equal(typeof input.type, 'string', `${location}.type must be a string`)
  assert.equal(typeof input.label, 'string', `${location}.label must be a string`)
  assert.ok(!Object.hasOwn(input, 'title'), `${location} uses legacy title; use label`)
  if (input.type === 'array') {
    assert.ok(Array.isArray(input.value), `${location}.value must be an array`)
    for (const [name, child] of Object.entries(input.schema || {})) validateInput(child, `${location}.schema.${name}`)
  }
}

/** Structural checks every block must pass. `design` is the manifest entry's design node; the block's `meta.design` must match it. */
export const assertBlockBasics = (block, file, { themeId, allowedTags = null, design } = {}) => {
  for (const key of requiredBlockKeys) assert.ok(Object.hasOwn(block, key), `${file} is missing ${key}`)
  if (block.meta?.design !== undefined) assertDesignReference(block.meta.design, `${file}.meta.design`)
  if (design !== undefined) assert.deepEqual(block.meta?.design, design, `${file}: meta.design must equal the manifest entry's design`)
  assert.match(block.docId, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${file}: docId must be kebab case`)
  assert.equal(block.templateVersion, 2, `${file}: templateVersion must be 2`)
  assert.equal(block.content, block.template, `${file}: content and template must match`)
  assert.deepEqual(block.values, {}, `${file}: library values must be empty`)
  if (themeId) assert.deepEqual(block.themes, [themeId], `${file}: themes must be [${themeId}]`)
  assert.ok(Array.isArray(block.type) && block.type.length, `${file}: type must be a non-empty array`)
  assert.ok(['light', 'dark'].includes(block.previewType), `${file}: previewType must be light or dark`)
  assert.equal(typeof block.synced, 'boolean', `${file}: synced must be boolean`)
  assert.ok(block.Instructions.trim() && block.aiInstructions.trim(), `${file}: Instructions and aiInstructions are required`)
  if (allowedTags) {
    for (const tag of block.tags) assert.ok(allowedTags.includes(tag), `${file}: tag "${tag}" is not in the project tag set`)
    // One or two content tags; Quick Picks (the picker's first view) doesn't count.
    const contentTags = new Set(block.tags.filter(tag => tag !== 'Quick Picks'))
    assert.ok(contentTags.size >= 1 && contentTags.size <= 2, `${file}: a block needs one or two content tags (Quick Picks not counted); it has ${contentTags.size}`)
  }
  for (const [name, input] of Object.entries(block.schema)) validateInput(input, `${file}.schema.${name}`)
  // One scoped inline script is allowed (template-v2-contract.md, Behavior):
  // no src, run immediately, scoped through document.currentScript.
  const scripts = [...block.template.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  assert.ok(scripts.length <= 1, `${file}: at most one inline script per block`)
  for (const [, attrs, body] of scripts) {
    assert.doesNotMatch(attrs, /\bsrc\s*=/i, `${file}: no external scripts`)
    assert.doesNotMatch(body, /DOMContentLoaded/, `${file}: block scripts run once per route; never wait for DOMContentLoaded`)
    assert.match(body, /document\.currentScript/, `${file}: scope the script to its block through document.currentScript`)
  }
  // Sticky headers (chrome-and-helpers.md): the runtime pins cms-nav-main, so
  // it holds every bar that stays on screen and carries the background, and
  // the row's height comes only from the top/scrolled row classes.
  if (/\bcms-nav-sticky\b/.test(block.template)) {
    const classOf = hook => (new RegExp(`class="([^"]*\\b${hook}\\b[^"]*)"`).exec(block.template) || [])[1]
    const main = classOf('cms-nav-main')
    assert.ok(main, `${file}: a cms-nav-sticky header needs a cms-nav-main element (the part the runtime pins)`)
    assert.match(main, /(^|\s)bg-/, `${file}: cms-nav-main needs its own background class (bg-surface, or bg-transparent when the original is see-through); the root's background doesn't travel with the pinned bar`)
    const row = classOf('cms-nav-layout')
    if (row && /data-cms-nav-(top|scrolled)-row-class/.test(block.template))
      assert.doesNotMatch(row, /(^|\s)([a-z]+:)?(h|min-h)-/, `${file}: keep height classes off cms-nav-layout; the top/scrolled row classes set them (a static height overrides the scrolled one)`)
  }
  assert.doesNotMatch(block.template, /\s(?:v-if|v-for|v-model|@click|onclick)\s*=/i, `${file}: Vue directives and inline handlers are not supported`)
  assert.doesNotMatch(block.template, /(?<!\{)\{\{#if\s/i, `${file}: conditions require triple braces and JSON`)
  assert.doesNotMatch(block.template, /ld\+json/, `${file}: no JSON-LD inside blocks`)
  assertBalancedHtml(block.template, file)
  const declared = Object.keys(block.dataSources)
  const called = [...block.template.matchAll(/source\(\s*["']([^"']+)["']/g)].map(match => match[1])
  for (const name of declared) assert.ok(called.includes(name), `${file}: data source ${name} is declared but never called`)
  for (const name of called) assert.ok(declared.includes(name), `${file}: source(${name}) is called but not declared`)
  for (const [name, input] of Object.entries(block.schema)) {
    if (input.type === 'image')
      assert.ok(Object.hasOwn(block.schema, `${name}Alt`), `${file}: image input ${name} needs a paired ${name}Alt input`)
    if (input.type === 'array')
      for (const [child, childInput] of Object.entries(input.schema || {}))
        if (childInput.type === 'image') assert.ok(Object.hasOwn(input.schema, 'alt') || Object.hasOwn(input.schema, `${child}Alt`), `${file}: array image ${child} needs an alt field`)
  }
  assertLinkInputs(block, file)
}

/**
 * Editable links are Link inputs (`"picker": "link"`): a text input the
 * template writes as a whole href (`href="{{ ctaUrl }}"`, or `{{ card.link }}`
 * in a loop) must carry the picker, and its default is a site path with a
 * trailing slash or an outside address. The Hub validator's
 * `schema.link-picker` rule (cms-blocks contract).
 */
export const assertLinkInputs = (block, file) => {
  const loops = new Map([...block.template.matchAll(/\{\{#for\s+(\w+)\s+in\s+(\w+)\s*\}\}/g)].map(match => [match[1], match[2]]))
  for (const match of block.template.matchAll(/\bhref\s*=\s*["']\s*\{\{\s*(\w+)(?:\.(\w+))?\s*\}\}/g)) {
    const [, head, child] = match
    const name = child ? loops.get(head) : head
    const input = child ? block.schema[name]?.schema?.[child] : block.schema[name]
    if (input?.type === 'text' && !input.option)
      assert.equal(input.picker, 'link', `${file}: ${child ? `${name}.${child}` : name} is written as href="{{ ${match[1]}${child ? `.${child}` : ''} }}"; make it a Link input ("picker": "link")`)
  }
  const checkDefault = (input, location) => {
    const value = input?.picker === 'link' ? input.value : ''
    if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//'))
      assert.match(value, /^\/(?:[^?#]*\/|[^?#]*\.[a-z0-9]{1,8})?(?:[?#].*)?$/i, `${location}: a site link default ends with "/" (for example "/contact/")`)
  }
  for (const [name, input] of Object.entries(block.schema)) {
    checkDefault(input, `${file}.schema.${name}`)
    if (input.type === 'array')
      for (const [child, childInput] of Object.entries(input.schema || {})) checkDefault(childInput, `${file}.schema.${name}.schema.${child}`)
  }
}

/** Image URLs in `html` on hosts other than the Hub's media (Cloudflare Images, plus `mediaHosts` such as the Hub's R2 host). */
export const externalImageUrls = (html, mediaHosts = []) => {
  const hosts = ['imagedelivery.net', ...mediaHosts].map(host => String(host).toLowerCase())
  return [...String(html).matchAll(/https?:\/\/[^\s"'()<>\\]+/gi)].map(([raw]) => raw).filter((raw) => {
    try {
      const url = new URL(raw)
      const host = url.hostname.toLowerCase()
      return /\.(?:jpe?g|png|gif|webp|svg|avif|bmp|tiff?)$/i.test(url.pathname) && !hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`))
    }
    catch {
      return false
    }
  })
}

/** Voice and content checks on rendered output. Images must come from the Hub's media: upload them with cms_upload_media. */
export const assertRenderedCopy = (rendered, file, { bannedPhrases = [], mediaHosts = [] } = {}) => {
  assert.doesNotMatch(rendered, /\{\{/, `${file}: unresolved placeholder`)
  const external = externalImageUrls(rendered, mediaHosts)
  assert.deepEqual(external, [], `${file}: images outside the Hub's media (upload them with cms_upload_media and use the Hub URL): ${external.join(', ')}`)
  assert.doesNotMatch(rendered, /!(?=\s|<|$)/, `${file}: exclamation point in copy`)
  assert.doesNotMatch(rendered, /screenshot/i, `${file}: call renders and compositions illustrations, not screenshots`)
  for (const phrase of bannedPhrases)
    assert.doesNotMatch(rendered, new RegExp(phrase, 'i'), `${file}: banned phrase "${phrase}"`)
}

/** Manifest sanity against the generated blocks directory. Warns (never fails) when a block has no `design` entry: without one the update workflow cannot tell which block a design node became. */
export const assertManifest = (manifest, expectedIds, { organizationId, siteId, themeId, themeName, warn = message => console.warn(message) } = {}) => {
  assert.deepEqual(manifest.blocks.map(entry => entry.docId), expectedIds, 'manifest block ids must match expectedIds in order')
  for (const entry of manifest.blocks) {
    if (entry.design === undefined) warn(`warning: manifest entry ${entry.docId} has no design entry; add { source, file, node, name } (or a handoff path) so the update workflow can map its design node (edge-block-package reference/block-updates.md)`)
    else assertDesignReference(entry.design, `manifest ${entry.docId}.design`)
  }
  if (organizationId) assert.deepEqual(manifest.targetOrganization, { id: organizationId })
  if (siteId) assert.deepEqual(manifest.targetSite, { id: siteId })
  if (themeId) assert.deepEqual(manifest.targetTheme, { id: themeId, name: themeName })
  for (const entry of manifest.blocks) assert.equal(entry.file, `blocks/${entry.docId}.json`)
}
