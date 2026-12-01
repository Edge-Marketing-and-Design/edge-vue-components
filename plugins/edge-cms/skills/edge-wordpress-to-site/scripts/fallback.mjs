// Converts what the structured converters had no mapping for, so every
// element of a page ends up as normalized widgets:
//
// 1. Its rendered HTML: Elementor elements by data-id, Divi modules by their
//    numbered class (et_pb_countdown_timer_0), then htmlToWidgets().
// 2. Its stored settings: text, headings, links and images found in them.
//
// Custom HTML and code widgets convert through htmlToWidgets(); scripts are
// kept as an embed (their sources), since blocks can't run scripts.
import { imageRef } from './elementor.mjs'
import { classes, find, findAll, findByAttr, htmlToWidgets, parseHtml } from './html.mjs'

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif)(\?|#|$)/i
const NOISE = /^(yes|no|on|off|true|false|none|default|inherit|auto|custom|classic|solid|left|right|center|top|bottom|middle|full|boxed|px|em|rem|%|vh|vw|normal|bold|italic|uppercase|lowercase|h[1-6]|\d+(\.\d+)?(px|em|rem|%|vh|vw|s|ms)?|#[0-9a-f]{3,8}|rgba?\(.*\)|[\w-]+\|[\w-|]*|fa[srb]? fa-[\w-]+|[a-z]+(-[a-z]+)+|[a-z]+_[a-z_]+|[0-9a-f]{7})$/i

/** Widgets from a widget's stored settings, in their order. */
export function settingsToWidgets(settings, ctx = {}, prefix = 'f') {
  const out = []
  let n = 0
  const add = (type, content) => out.push({ kind: 'widget', id: `${prefix}${n++}`, type, origin: ctx.origin || 'settings', converted: true, via: 'settings', content, style: {} })
  const visit = (value, key = '') => {
    if (value === null || value === undefined) return
    if (Array.isArray(value)) return value.forEach(item => visit(item, key))
    if (typeof value === 'object') {
      if (typeof value.url === 'string' && IMAGE.test(value.url)) return add('image', { image: imageRef({ url: value.url, id: value.id, alt: value.alt || '' }, ctx.collect, `${ctx.where}:${key}`), caption: null, link: null })
      if (typeof value.url === 'string' && /url|link|href/i.test(key)) return
      const entries = Object.entries(value)
      // A link and the text that goes with it ("button_link" + "button_text") make a button.
      const linkEntry = entries.find(([k, v]) => /link|url|href/i.test(k) && (typeof v === 'string' ? v : v?.url) && !IMAGE.test(String(v?.url || v)))
      const prefix = linkEntry ? linkEntry[0].replace(/[-_]?(link|url|href)$/i, '') : null
      const isText = ([k, v]) => typeof v === 'string' && v.trim() && !NOISE.test(v.trim()) && k !== linkEntry?.[0]
      const textEntry = linkEntry && (entries.find(e => isText(e) && prefix && new RegExp(`^${prefix}[-_]?(text|label|title)?$`, 'i').test(e[0])) || entries.find(e => isText(e) && /button|label|cta/i.test(e[0])))
      if (linkEntry && textEntry) {
        for (const [k, v] of entries) {
          if (k === textEntry[0]) add('button', { text: textEntry[1].trim(), link: { url: typeof linkEntry[1] === 'string' ? linkEntry[1] : linkEntry[1].url, newTab: false }, icon: null })
          else if (k !== linkEntry[0]) visit(v, k)
        }
        return
      }
      for (const [k, v] of entries) if (!/^(_|__globals__|css|custom_css|motion_fx|typography|background_|border|box_shadow|padding|margin|width|height|align|color|size|animation|hide_|_id$)/i.test(k)) visit(v, k)
      return
    }
    if (typeof value !== 'string') return
    const text = value.trim()
    if (!text || NOISE.test(text) || text.length < 2) return
    if (/^https?:\/\//.test(text) || text.startsWith('/')) {
      if (IMAGE.test(text)) add('image', { image: imageRef({ url: text }, ctx.collect, `${ctx.where}:${key}`), caption: null, link: null })
      return
    }
    if (/<[a-z][\s\S]*>/i.test(text)) return out.push(...htmlToWidgets(text, { ...ctx, idPrefix: `${prefix}${n++}h` }).map(w => ({ ...w, origin: ctx.origin || w.origin, via: 'settings' })))
    if (/title|heading|name/i.test(key) && text.length < 120) return add('heading', { text, level: 'h3', link: null })
    add('richtext', { html: `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>` })
  }
  visit(settings)
  return out
}

/** Widgets from custom HTML: markup converts; scripts become an embed. */
export function htmlBlockWidgets(html, ctx, prefix) {
  const root = parseHtml(html)
  const widgets = htmlToWidgets(root, { ...ctx, idPrefix: prefix })
  const scripts = findAll(root, n => n.tag === 'script')
  if (scripts.length || find(root, n => n.tag === 'iframe' && !widgets.some(w => w.type === 'video' || w.type === 'map' || w.type === 'embed')))
    widgets.push({ kind: 'widget', id: `${prefix}e`, type: 'embed', origin: ctx.origin || 'html', converted: true, via: 'html', content: { url: null, scripts: scripts.map(s => s.attrs.src).filter(Boolean), inlineScript: scripts.some(s => !s.attrs.src && s.children?.[0]?.text?.trim()), html }, style: {} })
  return widgets
}

function renderedNode(widget, root, converter, counters) {
  if (!root) return null
  if (converter === 'elementor') return findByAttr(root, 'data-id', widget.id)
  if (converter === 'divi4' || converter === 'divi5') {
    const tag = widget.origin
    const index = counters.get(tag) ?? 0
    counters.set(tag, index + 1)
    return find(root, n => classes(n).includes(`${tag}_${index}`)) || null
  }
  return null
}

/**
 * Replaces every "custom", "html" and "shortcode" widget in a document's
 * sections with converted widgets. `rendered` is the item's rendered HTML
 * (or the full page). Returns the counts by method.
 */
export function resolveFallbacks(sections, { rendered, converter, collect, docKey, baseUrl } = {}) {
  const root = rendered ? parseHtml(rendered) : null
  const counters = new Map()
  const stats = { html: 0, settings: 0, embed: 0, empty: 0 }
  const resolveItems = (items, path) => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.kind !== 'widget') {
        for (const column of item.columns || []) resolveItems(column.items, `${path}/${item.id}/${column.id}`)
        continue
      }
      // A text widget holding a shortcode ([team], [events ...]) shows its
      // rendered output on the live page: convert from that HTML too.
      const shortcodeText = item.type === 'richtext' && /\[[a-z][\w-]*(?:\s[^\]]*)?\]/i.test(item.content?.html || '')
      if (!['custom', 'html', 'shortcode'].includes(item.type) && !shortcodeText) continue
      const ctx = { collect, where: `${docKey}${path}/${item.id}`, origin: item.origin, baseUrl }
      let replacement = []
      if (item.type === 'html') replacement = htmlBlockWidgets(item.content.html || '', ctx, `${item.id}-`)
      if (!replacement.length) {
        // Split widgets carry a "-N" suffix; the rendered element has the base id.
        const node = renderedNode(shortcodeText ? { ...item, id: String(item.id).replace(/-\d+$/, '') } : item, root, converter, counters)
        if (node) replacement = htmlToWidgets(node, { ...ctx, idPrefix: `${item.id}-` }).map(w => ({ ...w, origin: item.origin }))
        if (replacement.length) stats.html++
      }
      if (!replacement.length && shortcodeText) continue
      if (!replacement.length) {
        replacement = settingsToWidgets(item.type === 'shortcode' ? { shortcode: item.content.shortcode } : item.content, ctx, `${item.id}-`)
        if (replacement.length) stats.settings++
      }
      if (replacement.some(w => w.type === 'embed')) stats.embed++
      if (!replacement.length) stats.empty++
      replacement = replacement.map(w => ({ ...w, style: { ...item.style, ...w.style } }))
      items.splice(i, 1, ...replacement)
      i += replacement.length - 1
    }
  }
  for (const section of sections) for (const column of section.columns || []) resolveItems(column.items, `/${section.id}/${column.id}`)
  return stats
}
