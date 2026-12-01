// Block-editor (Gutenberg) content, block-theme template parts and synced
// patterns into the normalized shape. The plugin exports parse_blocks()
// output: { name, attrs, html, innerBlocks }. Core blocks map directly;
// any other block (third-party, unknown) converts through its HTML.
import { imageRef, prune } from './elementor.mjs'
import { find, findAll, htmlToWidgets, parseHtml, textContent } from './html.mjs'

const clean = value => String(value || '').replace(/\s+/g, ' ').trim()
const firstAttr = (html, tag, attr) => find(parseHtml(html), n => n.tag === tag)?.attrs?.[attr] || null
const innerText = html => clean(textContent(parseHtml(html)))

export function blockTokens(globalStyles) {
  const colors = {}
  for (const entry of globalStyles?.palette?.theme || globalStyles?.palette?.default || []) colors[entry.slug] = { title: entry.name || entry.slug, color: entry.color, system: true }
  for (const entry of globalStyles?.palette?.custom || []) colors[entry.slug] = { title: entry.name || entry.slug, color: entry.color, system: false }
  const fonts = {}
  for (const entry of [...(globalStyles?.fontFamilies?.theme || []), ...(globalStyles?.fontFamilies?.custom || [])]) fonts[entry.slug] = { title: entry.name || entry.slug, family: String(entry.fontFamily || '').split(',')[0].replace(/["']/g, '').trim(), weight: null }
  const width = Number.parseInt(globalStyles?.layout?.contentSize, 10) || Number.parseInt(globalStyles?.layout?.wideSize, 10) || null
  return { colors, fonts, containerWidth: width, breakpoints: { mobile: 600, tablet: 782 } }
}

// "var:preset|color|primary" / slug -> token; hex stays a value.
function blockColor(slug, custom, tokens) {
  if (slug) return { value: tokens.colors[slug]?.color ?? null, token: slug }
  if (typeof custom === 'string') {
    const preset = /var:preset\|color\|([\w-]+)/.exec(custom)
    if (preset) return { value: tokens.colors[preset[1]]?.color ?? null, token: preset[1] }
    return { value: custom, token: null }
  }
  return null
}

function spacing(value) {
  if (!value || typeof value !== 'object') return null
  const unpreset = v => (typeof v === 'string' ? v.replace(/var:preset\|spacing\|([\w-]+)/, 'spacing-$1') : v)
  return prune({ top: unpreset(value.top) || null, right: unpreset(value.right) || null, bottom: unpreset(value.bottom) || null, left: unpreset(value.left) || null })
}

function blockStyle(block, ctx, where) {
  const a = block.attrs || {}
  const background = blockColor(a.backgroundColor, a.style?.color?.background, ctx.tokens)
  const image = a.url && block.name === 'core/cover' ? a.url : null
  return prune({
    background: background || image || a.gradient ? prune({ type: a.gradient ? 'gradient' : 'classic', color: background?.value ?? null, colorToken: background?.token ?? null, image: image ? imageRef({ url: image, id: a.id, alt: a.alt || '' }, ctx.collect, `${where}:background`) : null, gradient: a.gradient || a.style?.color?.gradient || null }) : null,
    overlay: block.name === 'core/cover' ? { color: a.overlayColor || a.customOverlayColor || '#000000', colorToken: a.overlayColor || null, opacity: (a.dimRatio ?? 50) / 100 } : null,
    padding: spacing(a.style?.spacing?.padding) ? { desktop: spacing(a.style.spacing.padding) } : null,
    margin: spacing(a.style?.spacing?.margin) ? { desktop: spacing(a.style.spacing.margin) } : null,
    anchor: a.anchor || null,
    cssClasses: a.className || null,
    color: blockColor(a.textColor, a.style?.color?.text, ctx.tokens),
  })
}

let counter = 0
const widget = (block, type, content, ctx, extra = {}) => ({ kind: 'widget', id: `${ctx.idPrefix || 'b'}${counter++}`, type, origin: block.name || 'html', converted: true, content, style: prune({ align: block.attrs?.textAlign || block.attrs?.align || null, ...(extra.style || {}) }), ...(extra.via ? { via: extra.via } : {}) })

function viaHtml(block, ctx) {
  const html = [block.html, ...(block.innerBlocks || []).map(inner => inner.html)].filter(Boolean).join('\n')
  return htmlToWidgets(html, { ...ctx, idPrefix: `${ctx.idPrefix || 'b'}${counter++}h` }).map(w => ({ ...w, origin: block.name || 'html' }))
}

// Widgets for one non-layout block (or several, for HTML fallbacks).
function blockWidgets(block, ctx) {
  const a = block.attrs || {}
  const where = `${ctx.where}/${block.name || 'html'}`
  switch (block.name) {
    case 'core/heading': return [widget(block, 'heading', { text: innerText(block.html), level: `h${a.level || 2}`, link: null }, ctx)]
    case 'core/paragraph': return innerText(block.html) || /<img/.test(block.html) ? (/<img/.test(block.html) ? viaHtml(block, ctx) : [widget(block, 'richtext', { html: block.html }, ctx)]) : []
    case 'core/list': case 'core/table': case 'core/code': case 'core/preformatted': case 'core/verse': case 'core/freeform':
      return [widget(block, 'richtext', { html: block.html || (block.innerBlocks || []).map(inner => inner.html).join('') }, ctx)]
    case 'core/quote': case 'core/pullquote': {
      const root = parseHtml(block.html || '')
      const cite = find(root, n => n.tag === 'cite')
      const quote = [...(block.innerBlocks || []).map(inner => innerText(inner.html)), clean(textContent(root)).replace(cite ? clean(textContent(cite)) : '', '')].filter(Boolean).join(' ').trim()
      return [widget(block, 'quote', { quote, author: cite ? clean(textContent(cite)) : '' }, ctx)]
    }
    case 'core/image': {
      const src = firstAttr(block.html, 'img', 'src') || a.url
      const caption = find(parseHtml(block.html || ''), n => n.tag === 'figcaption')
      return src ? [widget(block, 'image', { image: imageRef({ url: src, id: a.id, alt: firstAttr(block.html, 'img', 'alt') || a.alt || '' }, ctx.collect, where), caption: caption ? clean(textContent(caption)) : null, link: firstAttr(block.html, 'a', 'href') ? { url: firstAttr(block.html, 'a', 'href'), newTab: false } : null }, ctx)] : []
    }
    case 'core/gallery': {
      const inners = block.innerBlocks?.length ? block.innerBlocks : [block]
      const images = inners.flatMap(inner => {
        const tree = parseHtml(inner.html || '')
        const caption = find(tree, n => n.tag === 'figcaption')
        return findAll(tree, n => n.tag === 'img').map(img => ({ img, caption: caption ? clean(textContent(caption)) : null }))
      }).map(({ img, caption }, i) => ({ ...imageRef({ url: img.attrs.src, alt: img.attrs.alt || '' }, ctx.collect, `${where}:${i}`), caption }))
      // Linked to the media file, or the core lightbox ("Expand on click") on.
      const lightbox = a.linkTo === 'media' || inners.some(inner => inner.attrs?.lightbox?.enabled || /data-wp-interactive="core\/image"/.test(inner.html || ''))
      const out = widget(block, 'gallery', { images, columns: a.columns || null, lightbox, showTitles: images.some(image => image.caption) }, ctx)
      if (lightbox) out.behavior = { kind: 'lightbox', source: 'block editor gallery' }
      return [out]
    }
    case 'core/buttons': return (block.innerBlocks || []).flatMap(inner => blockWidgets(inner, ctx))
    case 'core/button': {
      const href = firstAttr(block.html, 'a', 'href')
      return [widget(block, 'button', { text: innerText(block.html), link: href ? { url: href, newTab: firstAttr(block.html, 'a', 'target') === '_blank' } : null, icon: null }, ctx, { style: { variant: /is-style-outline/.test(a.className || '') ? 'outline' : null } })]
    }
    case 'core/separator': return [widget(block, 'divider', {}, ctx)]
    case 'core/spacer': return [widget(block, 'spacer', { height: a.height ? { desktop: { size: Number.parseInt(a.height, 10), unit: 'px' } } : null }, ctx)]
    case 'core/embed': {
      const url = a.url || innerText(block.html)
      return [widget(block, a.type === 'video' || /youtu|vimeo/.test(url) ? 'video' : 'embed', { provider: a.providerNameSlug || null, url }, ctx)]
    }
    case 'core/video': return [widget(block, 'video', { provider: 'hosted', url: firstAttr(block.html, 'video', 'src') }, ctx)]
    case 'core/html': return htmlToWidgets(block.html || '', { ...ctx, idPrefix: `${ctx.idPrefix || 'b'}${counter++}h` })
    case 'core/shortcode': return ctx.renderedFallback?.(block) || [widget(block, 'richtext', { html: block.html }, ctx, { via: 'shortcode' })]
    case 'core/details': {
      const summary = find(parseHtml(block.html || ''), n => n.tag === 'summary')
      return [widget(block, 'accordion', { items: [{ title: summary ? clean(textContent(summary)) : '', html: (block.innerBlocks || []).map(inner => inner.html).join('') }] }, ctx)]
    }
    case 'core/social-links': return [widget(block, 'socialIcons', { items: (block.innerBlocks || []).map(inner => ({ network: inner.attrs?.service || null, icon: null, url: inner.attrs?.url || null })) }, ctx)]
    case 'core/navigation': return [widget(block, 'navMenu', { menu: a.ref || null, links: (block.innerBlocks || []).filter(inner => inner.attrs?.label).map(inner => ({ text: inner.attrs.label, url: inner.attrs.url })) }, ctx)]
    case 'core/site-logo': return [widget(block, 'siteLogo', {}, ctx)]
    case 'core/site-title': return [widget(block, 'siteTitle', {}, ctx)]
    case 'core/site-tagline': return [widget(block, 'siteTagline', {}, ctx)]
    case 'core/post-title': return [widget(block, 'postTitle', {}, ctx)]
    case 'core/post-content': return [widget(block, 'postContent', {}, ctx)]
    case 'core/post-featured-image': return [widget(block, 'postFeaturedImage', {}, ctx)]
    case 'core/query': case 'core/latest-posts': return [widget(block, 'postList', { postType: a.query?.postType || 'post', count: a.query?.perPage || a.postsToShow || null, columns: a.displayLayout?.columns || null }, ctx)]
    case 'core/block': return [widget(block, 'templateRef', { templateId: a.ref || null }, ctx)]
    case 'core/template-part': return [widget(block, 'templateRef', { slug: a.slug || null, area: a.tagName || null }, ctx)]
    case 'core/file': return [widget(block, 'richtext', { html: block.html }, ctx)]
    case null: case undefined: return block.html ? htmlToWidgets(block.html, { ...ctx, idPrefix: `${ctx.idPrefix || 'b'}${counter++}h` }) : []
    default:
      // Third-party or unknown blocks: their markup, then their inner blocks.
      if (isLayout(block)) return [rowOf(block, ctx)]
      return viaHtml(block, ctx)
  }
}

const LAYOUT = new Set(['core/group', 'core/columns', 'core/cover', 'core/media-text', 'core/row', 'core/stack'])
const isLayout = block => LAYOUT.has(block.name) || (block.innerBlocks?.length && !String(block.name || '').startsWith('core/'))

function columnsOfBlock(block, ctx) {
  const a = block.attrs || {}
  if (block.name === 'core/columns') {
    const columns = block.innerBlocks || []
    return columns.map((column, i) => ({ kind: 'column', id: `${ctx.idPrefix}c${i}`, size: Number.parseFloat(column.attrs?.width) || Math.round(100 / columns.length), sizeOn: {}, style: blockStyle(column, ctx, ctx.where), items: itemsOf(column.innerBlocks || [], { ...ctx, idPrefix: `${ctx.idPrefix}c${i}` }) }))
  }
  if (block.name === 'core/media-text') {
    const src = a.mediaUrl || firstAttr(block.html, 'img', 'src')
    const media = { kind: 'column', id: `${ctx.idPrefix}cm`, size: a.mediaWidth || 50, sizeOn: {}, style: {}, items: src ? [widget(block, a.mediaType === 'video' ? 'video' : 'image', a.mediaType === 'video' ? { provider: 'hosted', url: src } : { image: imageRef({ url: src, id: a.mediaId, alt: a.mediaAlt || firstAttr(block.html, 'img', 'alt') || '' }, ctx.collect, `${ctx.where}:media`), caption: null, link: null }, ctx)] : [] }
    const body = { kind: 'column', id: `${ctx.idPrefix}ct`, size: 100 - (a.mediaWidth || 50), sizeOn: {}, style: {}, items: itemsOf(block.innerBlocks || [], ctx) }
    return a.mediaPosition === 'right' ? [body, media] : [media, body]
  }
  if (block.name === 'core/row' || (block.name === 'core/group' && a.layout?.type === 'flex' && a.layout?.orientation !== 'vertical' && (block.innerBlocks || []).length > 1 && (block.innerBlocks || []).every(inner => isLayout(inner)))) {
    const inner = block.innerBlocks || []
    return inner.map((child, i) => ({ kind: 'column', id: `${ctx.idPrefix}c${i}`, size: Math.round(100 / inner.length), sizeOn: {}, style: blockStyle(child, ctx, ctx.where), items: isLayout(child) ? itemsOf(child.innerBlocks || [], ctx) : blockWidgets(child, ctx) }))
  }
  return [{ kind: 'column', id: `${ctx.idPrefix}c0`, size: 100, sizeOn: {}, style: {}, items: itemsOf(block.innerBlocks || [], ctx) }]
}

function rowOf(block, ctx) {
  const node = sectionOf(block, ctx)
  return { ...node, kind: 'row' }
}

function itemsOf(blocks, ctx) {
  return blocks.flatMap(block => (isLayout(block) ? [rowOf(block, { ...ctx, idPrefix: `${ctx.idPrefix}r${counter++}` })] : blockWidgets(block, ctx)))
}

function sectionOf(block, ctx) {
  const a = block.attrs || {}
  return {
    kind: 'section',
    id: ctx.idPrefix,
    source: block.name ? block.name.replace(/^core\//, 'block-') : 'block-html',
    layout: prune({ width: a.align === 'full' ? 'full' : a.align === 'wide' ? 'wide' : 'boxed', minHeight: a.minHeight ? { unit: a.minHeightUnit || 'px', size: a.minHeight } : null, direction: a.layout?.type === 'flex' ? { desktop: a.layout.orientation === 'vertical' ? 'column' : 'row' } : null }),
    style: blockStyle(block, ctx, `${ctx.where}/${ctx.idPrefix}`),
    columns: columnsOfBlock(block, ctx),
  }
}

/**
 * Sections of block content. Layout blocks (group, columns, cover,
 * media-text, row) are sections; runs of other blocks are grouped, a new
 * h1/h2 after content starting a new section.
 */
export function normalizeBlocks(blocks, { tokens = blockTokens(null), docKey = 'doc', collect, renderedFallback } = {}) {
  const ctx = { tokens, collect, where: docKey, renderedFallback }
  const sections = []
  let loose = []
  const flush = () => {
    if (!loose.length) return
    const id = `s${sections.length}`
    sections.push({ kind: 'section', id, source: 'blocks', layout: { width: 'boxed' }, style: {}, columns: [{ kind: 'column', id: `${id}c0`, size: 100, sizeOn: {}, style: {}, items: loose.flatMap(block => blockWidgets(block, { ...ctx, idPrefix: `${id}c0w` })) }] })
    loose = []
  }
  for (const block of blocks || []) {
    if (!block.name && !String(block.html || '').trim()) continue
    if (isLayout(block)) {
      flush()
      sections.push(sectionOf(block, { ...ctx, idPrefix: `s${sections.length}` }))
      continue
    }
    if (block.name === 'core/heading' && (block.attrs?.level || 2) <= 2 && loose.length) flush()
    loose.push(block)
  }
  flush()
  return sections.filter(section => section.columns.some(column => column.items.length) || section.style.background)
}
