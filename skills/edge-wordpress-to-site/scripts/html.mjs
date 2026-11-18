// Rendered HTML into the normalized shape: the converter for every builder
// without a structured one (classic, WPBakery, Beaver, Oxygen, Bricks,
// unknown), for crawled pages, for site chrome from a page's header and
// footer, and the fallback for any widget, module or block the structured
// converters have no mapping for. No dependencies: a small tolerant parser.
import { imageRef, prune } from './elementor.mjs'

// ---------- Parsing ----------

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param'])
const RAW = new Set(['script', 'style', 'textarea', 'noscript', 'template'])
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul'])
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•' }

export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))
      return Number.isFinite(n) ? String.fromCodePoint(n) : match
    }
    return ENTITIES[code.toLowerCase()] ?? match
  })
}

export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null }
  let current = root
  const source = String(html || '')
  const pattern = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-z][\w:-]*)\s*>|<([a-z][\w:-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/gi
  let last = 0
  const addText = text => {
    if (text) current.children.push({ tag: '#text', text: decodeEntities(text), parent: current })
  }
  const close = tag => {
    for (let node = current; node && node !== root; node = node.parent) {
      if (node.tag === tag) {
        current = node.parent
        return
      }
    }
  }
  let match
  while ((match = pattern.exec(source))) {
    addText(source.slice(last, match.index))
    last = pattern.lastIndex
    const [whole, closing, opening, rawAttrs, selfClosing] = match
    if (whole.startsWith('<!')) continue
    if (closing) {
      close(closing.toLowerCase())
      continue
    }
    const tag = opening.toLowerCase()
    const attrs = {}
    for (const a of (rawAttrs || '').matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
      attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '')
    if (current.tag === 'p' && BLOCK.has(tag)) current = current.parent
    if ((tag === 'li' && current.tag === 'li') || (tag === 'option' && current.tag === 'option')) current = current.parent
    const node = { tag, attrs, children: [], parent: current }
    current.children.push(node)
    if (RAW.has(tag)) {
      const end = source.toLowerCase().indexOf(`</${tag}`, last)
      const stop = end < 0 ? source.length : end
      node.children.push({ tag: '#text', text: source.slice(last, stop), parent: node })
      pattern.lastIndex = last = end < 0 ? source.length : source.indexOf('>', end) + 1
      continue
    }
    if (!VOID.has(tag) && !selfClosing) current = node
  }
  addText(source.slice(last))
  return root
}

export const elements = node => (node.children || []).filter(child => child.tag !== '#text')
export const classes = node => String(node.attrs?.class || '').split(/\s+/).filter(Boolean)
export const hasClass = (node, pattern) => classes(node).some(name => (pattern instanceof RegExp ? pattern.test(name) : name === pattern))

export function textContent(node) {
  if (node.tag === '#text') return node.text
  if (RAW.has(node.tag)) return ''
  return (node.children || []).map(textContent).join(node.tag === 'br' ? '\n' : '')
}
const cleanText = node => textContent(node).replace(/\s+/g, ' ').trim()

const escapeAttr = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const escapeText = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export function outerHtml(node) {
  if (node.tag === '#text') return escapeText(node.text)
  if (node.tag === '#root') return node.children.map(outerHtml).join('')
  const attrs = Object.entries(node.attrs).map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`)).join('')
  if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`
  return `<${node.tag}${attrs}>${node.children.map(outerHtml).join('')}</${node.tag}>`
}
export const innerHtml = node => (node.children || []).map(outerHtml).join('')

export function findAll(node, predicate, out = []) {
  for (const child of elements(node)) {
    if (predicate(child)) out.push(child)
    findAll(child, predicate, out)
  }
  return out
}
export const find = (node, predicate) => findAll(node, predicate)[0] || null

// ---------- Recognizers ----------

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'head', 'title'])
const TEXT_BLOCKS = new Set(['p', 'ul', 'ol', 'blockquote', 'table', 'dl', 'pre', 'address'])
const INLINE = new Set(['a', 'abbr', 'b', 'br', 'cite', 'code', 'em', 'i', 'mark', 'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u'])
const BUTTON_CLASS = /^((btn|button)s?([-_].*)?|.*[-_](btn|button)s?([-_].*)?|.*button__link|vc_btn.*|et_pb_button.*|elementor-button.*|wp-element-button|fl-button.*|brxe-button.*)$/i
const SOCIAL = /(facebook|instagram|twitter|x\.com|linkedin|youtube|tiktok|pinterest|yelp|google\.com\/maps|nextdoor|threads\.net)/i
const ICON_CLASS = /^(fa[srbl]?|fa-.+|dashicons.*|et-pb-icon|eicon.*|icon-.+|bi-.+|material-icons)$/

function imageUrl(img) {
  const candidates = [img.attrs['data-src'], img.attrs['data-lazy-src'], img.attrs['data-orig-file'], img.attrs.src]
  const srcset = img.attrs['data-srcset'] || img.attrs.srcset
  if (srcset) {
    const largest = srcset.split(',').map(part => part.trim().split(/\s+/)).sort((a, b) => Number.parseInt(b[1], 10) - Number.parseInt(a[1], 10))[0]?.[0]
    if (largest) candidates.unshift(largest)
  }
  return candidates.find(url => url && !url.startsWith('data:')) || null
}

export function backgroundImage(node) {
  const style = node.attrs?.style || ''
  const match = /background(?:-image)?\s*:[^;]*url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec(style)
  return match?.[1] || node.attrs?.['data-bg'] || node.attrs?.['data-background'] || node.attrs?.['data-bg-image'] || null
}
const backgroundColor = node => /background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]*\))/i.exec(node.attrs?.style || '')?.[1] || null

const isButton = node => node.tag === 'a' && (hasClass(node, BUTTON_CLASS) || node.attrs.role === 'button' || Boolean(node.parent?.attrs && hasClass(node.parent, BUTTON_CLASS) && elements(node.parent).length === 1))
const onlyChild = (node, tag) => {
  const kids = elements(node)
  return kids.length === 1 && kids[0].tag === tag && !cleanText({ tag: '#root', children: node.children.filter(c => c.tag === '#text') })
}

function embedFor(src) {
  if (!src) return null
  if (/youtu\.?be|vimeo\.com|wistia|loom\.com/i.test(src)) return { type: 'video', content: { provider: /vimeo/i.test(src) ? 'vimeo' : /youtu/i.test(src) ? 'youtube' : 'embed', url: src, autoplay: false } }
  if (/google\.[a-z.]+\/maps|maps\.google/i.test(src)) {
    const q = (() => {
      try {
        return new URL(src, 'https://x').searchParams.get('q')
      }
      catch {
        return null
      }
    })()
    return { type: 'map', content: { address: q, embedUrl: src } }
  }
  return { type: 'embed', content: { url: src } }
}

function formWidget(form) {
  const labels = new Map(findAll(form, n => n.tag === 'label' && n.attrs.for).map(label => [label.attrs.for, cleanText(label)]))
  const fields = []
  for (const field of findAll(form, n => ['input', 'select', 'textarea'].includes(n.tag))) {
    const type = field.tag === 'input' ? (field.attrs.type || 'text').toLowerCase() : field.tag === 'select' ? 'select' : 'textarea'
    if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type)) continue
    if (/honeypot|captcha|nonce|^_/i.test(field.attrs.name || '')) continue
    let wrapping = field.parent
    while (wrapping && wrapping.tag !== 'label' && wrapping !== form) wrapping = wrapping.parent
    const label = labels.get(field.attrs.id) || (wrapping?.tag === 'label' ? cleanText(wrapping) : '') || field.attrs['aria-label'] || field.attrs.placeholder || field.attrs.name || ''
    const name = field.attrs.name || field.attrs.id || label
    if (['radio', 'checkbox'].includes(type) && fields.some(f => f.id === name)) {
      fields.find(f => f.id === name).options.push(field.attrs.value || label)
      continue
    }
    fields.push({ id: name, type, label: label.replace(/\s*\*\s*$/, ''), placeholder: field.attrs.placeholder || '', required: 'required' in field.attrs || field.attrs['aria-required'] === 'true' || /\*\s*$/.test(label), width: '100', options: type === 'select' ? findAll(field, n => n.tag === 'option').map(cleanText).filter(Boolean) : ['radio', 'checkbox'].includes(type) ? [field.attrs.value || label] : [] })
  }
  const submit = find(form, n => (n.tag === 'button' && (n.attrs.type || 'submit') === 'submit') || (n.tag === 'input' && n.attrs.type === 'submit'))
  return { type: 'form', content: { name: form.attrs.name || form.attrs.id || '', fields, submitText: submit ? (submit.tag === 'input' ? submit.attrs.value : cleanText(submit)) || 'Send' : 'Send', successMessage: '', emailTo: null, action: form.attrs.action || null } }
}

/**
 * The widgets a fragment shows, in reading order. ctx: { collect, where,
 * baseUrl } (image URLs are made absolute against baseUrl).
 */
export function htmlToWidgets(input, ctx = {}) {
  const root = typeof input === 'string' ? parseHtml(input) : input
  const out = []
  let buffer = []
  let socials = []
  const abs = url => {
    try {
      return ctx.baseUrl ? new URL(url, ctx.baseUrl).href : url
    }
    catch {
      return url
    }
  }
  const push = widget => {
    flush()
    out.push({ kind: 'widget', id: `${ctx.idPrefix || 'h'}${out.length}`, origin: widget.origin || 'html', converted: true, via: 'html', style: {}, ...widget })
  }
  const flush = () => {
    if (buffer.length) {
      const html = buffer.join('\n').trim()
      buffer = []
      if (html) out.push({ kind: 'widget', id: `${ctx.idPrefix || 'h'}${out.length}`, type: 'richtext', origin: 'html', converted: true, via: 'html', content: { html }, style: {} })
    }
    if (socials.length) {
      const items = socials
      socials = []
      out.push({ kind: 'widget', id: `${ctx.idPrefix || 'h'}${out.length}`, type: 'socialIcons', origin: 'html', converted: true, via: 'html', content: { items }, style: {} })
    }
  }
  const image = (img, link) => {
    const url = imageUrl(img)
    if (!url) return null
    const figure = img.parent?.tag === 'figure' ? img.parent : img.parent?.parent?.tag === 'figure' ? img.parent.parent : null
    const caption = figure ? find(figure, n => n.tag === 'figcaption') : null
    return { type: 'image', content: { image: imageRef({ url: abs(url), alt: img.attrs.alt || '' }, ctx.collect, `${ctx.where || 'html'}:img`), caption: caption ? cleanText(caption) : null, link: link ? { url: link, newTab: false } : null } }
  }
  const visit = node => {
    if (node.tag === '#text') {
      const text = node.text.replace(/\s+/g, ' ').trim()
      if (text) buffer.push(`<p>${escapeText(text)}</p>`)
      return
    }
    if (SKIP.has(node.tag) || node.attrs['aria-hidden'] === 'true' || /screen-reader-text|sr-only|visually-hidden/.test(node.attrs.class || '')) return
    const tag = node.tag
    if (/^h[1-6]$/.test(tag)) {
      const a = elements(node).length === 1 && elements(node)[0].tag === 'a' ? elements(node)[0] : null
      const text = cleanText(node)
      if (text) push({ type: 'heading', content: { text, level: tag, link: a ? { url: a.attrs.href, newTab: a.attrs.target === '_blank' } : null } })
      return
    }
    if (tag === 'img') {
      const widget = image(node, node.parent?.tag === 'a' ? node.parent.attrs.href : null)
      if (widget) push(widget)
      return
    }
    if (tag === 'a' && isButton(node) && cleanText(node)) {
      push({ type: 'button', content: { text: cleanText(node), link: { url: node.attrs.href || '#', newTab: node.attrs.target === '_blank' }, icon: null } })
      return
    }
    if (tag === 'a' && SOCIAL.test(node.attrs.href || '') && cleanText(node).length < 30 && !find(node, n => n.tag === 'img' && !hasClass(n, /icon/))) {
      socials.push({ network: SOCIAL.exec(node.attrs.href)[1].toLowerCase().replace(/\.com.*/, ''), icon: null, url: node.attrs.href })
      return
    }
    if (tag === 'a' && elements(node).length === 1 && elements(node)[0].tag === 'img') {
      const widget = image(elements(node)[0], node.attrs.href)
      if (widget) push(widget)
      return
    }
    if (tag === 'iframe') {
      const embed = embedFor(node.attrs['data-src'] || node.attrs.src)
      if (embed) push(embed)
      return
    }
    if (tag === 'video') {
      const src = node.attrs.src || find(node, n => n.tag === 'source')?.attrs.src
      if (src) push({ type: 'video', content: { provider: 'hosted', url: abs(src), autoplay: 'autoplay' in node.attrs } })
      return
    }
    if (tag === 'form') {
      push(formWidget(node))
      return
    }
    if (tag === 'hr') {
      push({ type: 'divider', content: {} })
      return
    }
    if (tag === 'nav') {
      const links = findAll(node, n => n.tag === 'a' && n.attrs.href).map(a => ({ text: cleanText(a), url: a.attrs.href })).filter(link => link.text)
      if (links.length) push({ type: 'navMenu', content: { menu: null, links } })
      return
    }
    if (tag === 'details') {
      const items = [node]
      for (let sibling = nextElement(node); sibling?.tag === 'details'; sibling = nextElement(sibling)) items.push(sibling)
      if (node.parent?.__detailsDone?.has(node)) return
      const done = node.parent.__detailsDone || (node.parent.__detailsDone = new Set())
      items.forEach(item => done.add(item))
      push({ type: 'accordion', content: { items: items.map(item => {
        const summary = find(item, n => n.tag === 'summary')
        return { title: summary ? cleanText(summary) : '', html: item.children.filter(c => c !== summary).map(outerHtml).join('').trim() }
      }) } })
      return
    }
    if (tag === 'figure' && find(node, n => n.tag === 'img') && findAll(node, n => n.tag === 'img').length >= 3) return pushGallery(node)
    if ((tag === 'i' || tag === 'span') && !cleanText(node) && hasClass(node, ICON_CLASS)) {
      push({ type: 'icon', content: { icon: { name: classes(node).join(' '), library: 'class' }, link: null } })
      return
    }
    if (TEXT_BLOCKS.has(tag)) {
      if (tag === 'p' && onlyChild(node, 'img')) return visit(elements(node)[0])
      if (tag === 'p' && elements(node).length === 1 && elements(node)[0].tag === 'a' && (isButton(elements(node)[0]) || onlyChild(elements(node)[0], 'img'))) return visit(elements(node)[0])
      if (tag === 'p' && !cleanText(node) && !find(node, n => n.tag === 'img')) return
      if (find(node, n => n.tag === 'img' || n.tag === 'iframe' || n.tag === 'form')) {
        // Keep text, lift media out.
        const clone = { ...node, children: node.children.filter(c => !(c.tag === 'img' || c.tag === 'iframe' || c.tag === 'form' || (c.tag === 'a' && onlyChild(c, 'img')))) }
        if (cleanText(clone)) buffer.push(outerHtml(clone))
        findAll(node, n => n.tag === 'img' || n.tag === 'iframe' || n.tag === 'form').forEach(child => visit(child))
        return
      }
      buffer.push(outerHtml(stripAttributes(node)))
      return
    }
    if (INLINE.has(tag) && !find(node, n => BLOCK.has(n.tag) || n.tag === 'img')) {
      const html = outerHtml(stripAttributes(node)).trim()
      if (cleanText(node)) buffer.push(`<p>${html}</p>`)
      return
    }
    // Containers: a gallery of images, or recurse.
    const kids = elements(node)
    if (kids.length >= 3 && kids.every(kid => (kid.tag === 'img' || find(kid, n => n.tag === 'img')) && cleanText(kid).length < 80)) return pushGallery(node)
    for (const child of node.children) visit(child)
  }
  const pushGallery = node => {
    const images = findAll(node, n => n.tag === 'img').map((img, i) => imageRef({ url: abs(imageUrl(img)), alt: img.attrs.alt || '' }, ctx.collect, `${ctx.where || 'html'}:gallery:${i}`)).filter(Boolean)
    push({ type: /carousel|slider|swiper|slick|splide/i.test(node.attrs.class || '') ? 'carousel' : 'gallery', content: { images, columns: null } })
  }
  for (const child of root.tag === '#root' ? root.children : [root]) visit(child)
  flush()
  return out
}

function nextElement(node) {
  const siblings = elements(node.parent)
  return siblings[siblings.indexOf(node) + 1] || null
}

// Rich text keeps meaning, not presentation: drop classes, styles, ids.
function stripAttributes(node) {
  if (node.tag === '#text') return node
  const keep = { a: ['href', 'target', 'rel', 'title'], img: ['src', 'alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan', 'scope'], ol: ['start', 'type'], li: ['value'] }[node.tag] || []
  return { ...node, attrs: Object.fromEntries(Object.entries(node.attrs).filter(([key]) => keep.includes(key))), children: node.children.map(stripAttributes) }
}

// ---------- Sections ----------

const COLUMN_HINT = /(^|[-_])(col|cols|column|columns|grid|cell|span\d*|vc_col|fl-col|wp-block-column|et_pb_column|elementor-column|e-con|brxe|ct-div|flex|half|third|quarter|one|two|three)([-_]|\d|$)/i
const CONTENT_ROOTS = [n => n.tag === 'main', n => n.attrs?.role === 'main', n => n.attrs?.id === 'main-content', n => n.attrs?.id === 'content' || n.attrs?.id === 'primary', n => hasClass(n, /^(site-content|entry-content|page-content|post-content|content-area)$/), n => n.tag === 'article']
const HEADER = [n => n.tag === 'header' && !find(n, m => m.tag === 'article'), n => n.attrs?.role === 'banner', n => n.attrs?.id === 'masthead' || n.attrs?.id === 'main-header', n => hasClass(n, /^(site-header|elementor-location-header|et-l--header|header-main)$/)]
const FOOTER = [n => n.tag === 'footer' && !find(n, m => m.tag === 'article'), n => n.attrs?.role === 'contentinfo', n => n.attrs?.id === 'colophon' || n.attrs?.id === 'main-footer', n => hasClass(n, /^(site-footer|elementor-location-footer|et-l--footer)$/)]

const firstMatch = (root, tests) => {
  for (const test of tests) {
    const hit = find(root, test)
    if (hit) return hit
  }
  return null
}

// Single-child wrappers are skipped: <div><div><section>...</section></div></div>.
function unwrap(node) {
  let current = node
  for (let depth = 0; depth < 8; depth++) {
    const kids = elements(current).filter(k => !SKIP.has(k.tag))
    const loneText = current.children.some(c => c.tag === '#text' && c.text.trim())
    if (kids.length !== 1 || loneText || TEXT_BLOCKS.has(kids[0].tag) || /^h[1-6]$/.test(kids[0].tag) || ['img', 'form', 'iframe', 'figure', 'nav'].includes(kids[0].tag)) return current
    current = kids[0]
  }
  return current
}

function columnSize(node, count) {
  const cls = node.attrs?.class || ''
  const style = node.attrs?.style || ''
  let m
  if ((m = /(?:col|vc_col)-(?:xs|sm|md|lg|xl)-(\d{1,2})\b/.exec(cls))) return Math.round((Number(m[1]) / 12) * 100)
  if ((m = /\bspan(\d{1,2})\b/.exec(cls))) return Math.round((Number(m[1]) / 12) * 100)
  if ((m = /et_pb_column_(\d)_(\d)/.exec(cls))) return Math.round((Number(m[1]) / Number(m[2])) * 100)
  if ((m = /(?:flex-basis|width)\s*:\s*([\d.]+)%/.exec(style))) return Math.round(Number(m[1]))
  if ((m = /\b(one-half|half)\b/.exec(cls))) return 50
  if ((m = /\b(one-third|third)\b/.exec(cls))) return 33
  if ((m = /\b(two-thirds)\b/.exec(cls))) return 67
  if ((m = /\b(one-quarter|quarter)\b/.exec(cls))) return 25
  return Math.round(100 / count)
}

// The element whose children are the section's columns, if any.
function columnsOf(node) {
  let current = node
  for (let depth = 0; depth < 5 && current; depth++) {
    const kids = elements(current).filter(k => !SKIP.has(k.tag))
    const substantial = kids.filter(k => cleanText(k) || find(k, n => n.tag === 'img' || n.tag === 'iframe' || n.tag === 'form'))
    const layout = /display\s*:\s*(flex|grid)/i.test(current.attrs?.style || '') || /(^|[-_])(row|columns|grid|flex|wp-block-columns|vc_row|fl-row-content|et_pb_row|elementor-container|e-con-inner)([-_]|$)/i.test(current.attrs?.class || '')
    if (substantial.length >= 2 && substantial.length <= 6 && substantial.every(k => k.tag === 'div' || k.tag === 'section' || k.tag === 'article' || k.tag === 'aside' || k.tag === 'figure') && (layout || substantial.filter(k => COLUMN_HINT.test(k.attrs?.class || '')).length >= 2))
      return substantial
    if (kids.length !== 1) return null
    current = kids[0]
  }
  return null
}

function sectionStyle(node, ctx, where) {
  let bg = null
  let color = null
  for (let n = node, depth = 0; n && depth < 3; n = elements(n).length === 1 ? elements(n)[0] : null, depth++) {
    bg ||= backgroundImage(n)
    color ||= backgroundColor(n)
  }
  const cover = find(node, n => n.tag === 'img' && /cover__image|background|bg-image|hero/i.test(n.attrs.class || ''))
  bg ||= cover ? imageUrl(cover) : null
  return prune({
    background: bg || color ? prune({ type: 'classic', color, colorToken: null, image: bg ? imageRef({ url: ctx.baseUrl ? new URL(bg, ctx.baseUrl).href : bg }, ctx.collect, `${where}:background`) : null }) : null,
    anchor: node.attrs?.id && !/^(post|page)-\d+/.test(node.attrs.id) ? node.attrs.id : null,
  })
}

function sectionFrom(node, ctx, id) {
  const where = `${ctx.where || 'html'}/${id}`
  const wide = /(^|[-_])(alignfull|full-?width|fullwidth|stretch|wide)([-_]|$)/i.test(node.attrs?.class || '')
  const columns = columnsOf(node)
  const coverImg = find(node, n => n.tag === 'img' && /cover__image|background|bg-image/i.test(n.attrs.class || ''))
  const strip = n => (coverImg && n === coverImg ? null : n)
  const widgetsOf = (n, prefix) => htmlToWidgets({ ...n, children: n.children.filter(strip) }, { ...ctx, where, idPrefix: prefix })
  return {
    kind: 'section',
    id,
    source: 'html',
    layout: { width: wide ? 'full' : 'boxed' },
    style: sectionStyle(node, ctx, where),
    columns: columns
      ? columns.map((column, i) => ({ kind: 'column', id: `${id}c${i}`, size: columnSize(column, columns.length), sizeOn: {}, style: {}, items: widgetsOf(column, `${id}c${i}w`) }))
      : [{ kind: 'column', id: `${id}c0`, size: 100, sizeOn: {}, style: {}, items: widgetsOf(node, `${id}c0w`) }],
  }
}

/**
 * Sections of an HTML fragment or a whole page (its main content). Loose
 * text, headings and images are grouped into sections; a new h1/h2 after
 * content starts a new one.
 */
export function htmlToSections(input, ctx = {}) {
  const root = typeof input === 'string' ? parseHtml(input) : input
  const main = firstMatch(root, CONTENT_ROOTS) || find(root, n => n.tag === 'body') || root
  const container = unwrap(main)
  const sections = []
  let loose = []
  const flushLoose = () => {
    const content = loose.filter(n => n.tag !== '#text' || n.text.trim())
    loose = []
    if (content.length) sections.push(sectionFrom({ tag: 'div', attrs: {}, children: content, parent: container }, ctx, `s${sections.length}`))
  }
  for (const child of container.children) {
    if (child.tag !== '#text' && (SKIP.has(child.tag) || FOOTER.some(t => t(child)) || HEADER.some(t => t(child)) || /sidebar|widget-area|comments|post-navigation|sharedaddy|jp-relatedposts/i.test(`${child.attrs?.id || ''} ${child.attrs?.class || ''}`))) continue
    const block = child.tag !== '#text' && !TEXT_BLOCKS.has(child.tag) && !/^h[1-6]$/.test(child.tag) && !INLINE.has(child.tag) && child.tag !== 'img' && (elements(child).length > 1 || backgroundImage(child) || ['section', 'form', 'figure', 'iframe', 'nav'].includes(child.tag) || columnsOf(child))
    const startsTopic = /^h[12]$/.test(child.tag) && loose.some(n => n.tag !== '#text' || n.text.trim())
    if (block || startsTopic) flushLoose()
    if (block) sections.push(sectionFrom(child, ctx, `s${sections.length}`))
    else loose.push(child)
  }
  flushLoose()
  return sections.filter(section => section.columns.some(column => column.items.length) || section.style.background)
}

/** The header and footer of a full page, as sections, with the logo. */
export function extractChrome(fullHtml, ctx = {}) {
  const root = parseHtml(fullHtml)
  const header = firstMatch(root, HEADER)
  const footer = firstMatch(root, FOOTER)
  const logoImg = header ? find(header, n => n.tag === 'img' && (/logo/i.test(`${n.attrs.class || ''} ${n.attrs.alt || ''} ${n.attrs.src || ''}`) || n.parent?.attrs?.rel === 'home')) || find(header, n => n.tag === 'img') : null
  const asSections = (node, prefix) => (node ? [sectionFrom(node, { ...ctx, where: `${ctx.where || 'page'}:${prefix}` }, `${prefix}0`)] : [])
  return {
    header: asSections(header, 'header'),
    footer: asSections(footer, 'footer'),
    logo: logoImg ? imageRef({ url: imageUrl(logoImg), alt: logoImg.attrs.alt || '' }, ctx.collect, `${ctx.where || 'page'}:logo`) : null,
  }
}

/** Page metadata from a full HTML document. */
export function pageMeta(fullHtml) {
  const root = parseHtml(fullHtml)
  const meta = name => find(root, n => n.tag === 'meta' && (n.attrs.name === name || n.attrs.property === name))?.attrs.content || null
  const title = find(root, n => n.tag === 'title')
  const h1 = find(root, n => n.tag === 'h1')
  const icon = find(root, n => n.tag === 'link' && /(^|\s)icon(\s|$)/i.test(n.attrs.rel || ''))
  const canonical = find(root, n => n.tag === 'link' && n.attrs.rel === 'canonical')
  return {
    title: title ? cleanText(title) : null,
    h1: h1 ? cleanText(h1) : null,
    description: meta('description') || meta('og:description'),
    siteName: meta('og:site_name'),
    ogType: meta('og:type'),
    ogImage: meta('og:image'),
    published: meta('article:published_time'),
    modified: meta('article:modified_time'),
    noindex: /noindex/i.test(meta('robots') || ''),
    canonical: canonical?.attrs.href || null,
    icon: icon?.attrs.href || null,
    generator: meta('generator'),
    language: find(root, n => n.tag === 'html')?.attrs.lang || null,
  }
}

/** Element by attribute value, for locating one widget's HTML in a page. */
export function findByAttr(root, name, value) {
  return find(root, n => n.attrs?.[name] === value)
}
