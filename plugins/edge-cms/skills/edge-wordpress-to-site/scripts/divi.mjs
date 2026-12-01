// Divi layouts into the normalized shape (elementor.mjs): Divi 4 stores
// shortcodes ([et_pb_section]...[/et_pb_section]) in the post content; Divi 5
// stores blocks (divi/section ...), which are first flattened into the same
// module/attribute form so one mapper handles both.
//
// Divi 5 attribute paths are matched best-effort with fallbacks; a module the
// mapper doesn't know becomes type "custom" with its attributes and text, to
// rebuild from the rendered HTML and the screenshot.
import { fromDivi } from './reveal.mjs'
import { imageRef, prune, text } from './elementor.mjs'

// ---------- Shortcodes ----------

const ATTR_ESCAPES = [[/%22/gi, '"'], [/%91/gi, '['], [/%93/gi, ']'], [/%5c/gi, '\\'], [/&#8221;|&#8243;|&#8220;|&#8222;/g, '"'], [/&#8217;|&#8216;/g, '\''], [/&amp;/g, '&']]

export function decodeAttr(value) {
  let out = String(value ?? '')
  for (const [pattern, replacement] of ATTR_ESCAPES) out = out.replace(pattern, replacement)
  return out
}

export function parseAttrs(source) {
  const attrs = {}
  for (const match of String(source || '').matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g))
    attrs[match[1]] = decodeAttr(match[2] ?? match[3] ?? match[4] ?? '')
  return attrs
}

/**
 * Parses builder shortcodes (tags matching `prefix`) into a tree:
 * { tag, attrs, children: [node], text } where text is the HTML between a
 * module's tags. Other shortcodes and HTML stay in text. Unclosed tags close
 * at their parent's end.
 */
export function parseShortcodes(content, { prefix = /^et_pb_/ } = {}) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' }
  const stack = [root]
  const pattern = /\[(\/)?([a-z][a-z0-9_]*)((?:[^\]"']|"[^"]*"|'[^']*')*)\]/gi
  let last = 0
  for (const match of String(content || '').matchAll(pattern)) {
    const [whole, closing, tag, rest] = match
    if (!prefix.test(tag)) continue
    const top = stack.at(-1)
    top.text += content.slice(last, match.index)
    last = match.index + whole.length
    if (closing) {
      const index = stack.map(node => node.tag).lastIndexOf(tag)
      if (index > 0) stack.length = index
      continue
    }
    const node = { tag, attrs: parseAttrs(rest.replace(/\/\s*$/, '')), children: [], text: '' }
    top.children.push(node)
    if (!/\/\s*$/.test(rest)) stack.push(node)
  }
  stack.at(-1).text += String(content || '').slice(last)
  for (const node of stack) node.text = node.text.trim()
  return root.children
}

// ---------- Divi 5 blocks -> module nodes ----------

const desktop = attr => attr?.innerContent?.desktop?.value
const snake = key => String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

// "$variable({"type":"color","value":{"name":"gcid-x"}})$" -> "gcid-x"
export function unwrapVariable(value) {
  if (typeof value !== 'string' || !value.includes('$variable(')) return value
  const match = /\$variable\((\{[\s\S]*\})\)\$/.exec(value)
  try {
    return JSON.parse(match[1]).value?.name ?? value
  }
  catch {
    return value
  }
}

function padding(value) {
  if (!value || typeof value !== 'object') return null
  return [value.top, value.right, value.bottom, value.left].map(side => side ?? '').join('|')
}

// Divi 5 attributes in Divi 4 names (with generic fallbacks).
export function flattenDivi5(attrs = {}) {
  const out = {}
  let html = ''
  const set = (key, value) => {
    if (value === undefined || value === null || value === '') return
    out[key] = typeof value === 'string' ? unwrapVariable(value) : value
  }
  for (const [key, attr] of Object.entries(attrs)) {
    if (key === 'module' || key === 'builderVersion') continue
    const value = desktop(attr)
    const name = snake(key)
    if (typeof value === 'string') {
      if (key === 'content') html = value
      else set(name, value)
    }
    else if (value && typeof value === 'object') {
      for (const [inner, innerValue] of Object.entries(value))
        if (typeof innerValue !== 'object') set(`${name}_${snake(inner)}`, innerValue)
    }
  }
  const title = desktop(attrs.title)
  if (title && typeof title === 'object') {
    set('title', title.text)
    set('url', title.url)
  }
  set('title_level', attrs.title?.decoration?.font?.font?.desktop?.value?.headingLevel)
  const image = desktop(attrs.image)
  if (image && typeof image === 'object') {
    set('src', image.src)
    set('alt', image.alt)
    set('image_id', image.id)
    set('url', image.linkUrl)
  }
  const icon = desktop(attrs.imageIcon)
  if (icon && typeof icon === 'object') {
    set('image', icon.src)
    set('alt', icon.alt)
    set('use_icon', icon.useIcon)
    set('font_icon', icon.icon?.unicode)
  }
  const button = desktop(attrs.button)
  if (button && typeof button === 'object') {
    set('button_text', button.text)
    set('button_url', button.linkUrl)
    set('url_new_window', button.linkTarget === 'on' ? 'on' : 'off')
  }
  set('portrait_url', desktop(attrs.portrait)?.src)
  const module = attrs.module || {}
  const background = module.decoration?.background?.desktop?.value
  if (background) {
    set('background_color', background.color)
    set('background_image', background.image?.url)
  }
  for (const [device, suffix] of [['desktop', ''], ['tablet', '_tablet'], ['phone', '_phone']])
    set(`custom_padding${suffix}`, padding(module.decoration?.spacing?.[device]?.value?.padding))
  set('column_structure', module.advanced?.columnStructure?.desktop?.value)
  set('type', module.advanced?.type?.desktop?.value)
  const html5 = module.advanced?.htmlAttributes?.desktop?.value
  set('module_id', html5?.id)
  set('module_class', html5?.class)
  const animation = module.decoration?.animation?.desktop?.value || {}
  set('animation_style', animation.style)
  set('animation_direction', animation.direction)
  set('animation_duration', animation.duration)
  set('animation_delay', animation.delay)
  set('animation_starting_opacity', animation.startingOpacity)
  if (animation.style && animation.intensity !== undefined) set(`animation_intensity_${animation.style}`, typeof animation.intensity === 'object' ? animation.intensity[animation.style] : animation.intensity)
  set('text_orientation', module.advanced?.text?.text?.desktop?.value?.orientation)
  return { attrs: out, html }
}

// Divi 5 blocks (plugin `divi.blocks`) as Divi 4-style module nodes.
export function divi5Nodes(blocks = []) {
  const out = []
  for (const block of blocks) {
    if (!block?.name) continue
    const name = block.name.replace(/^divi\//, '')
    if (name === 'placeholder') {
      out.push(...divi5Nodes(block.innerBlocks))
      continue
    }
    if (!block.name.startsWith('divi/')) {
      out.push({ tag: `block:${block.name}`, attrs: {}, children: [], text: block.html || '' })
      continue
    }
    const { attrs, html } = flattenDivi5(block.attrs || {})
    out.push({ tag: `et_pb_${name.replace(/-/g, '_')}`, attrs, children: divi5Nodes(block.innerBlocks), text: html || '' })
  }
  return out
}

// ---------- Tokens ----------

export function diviTokens(divi) {
  const colors = {}
  const options = divi?.options || {}
  for (const [option, id, title] of [['accent_color', 'accent', 'Accent color'], ['secondary_accent_color', 'secondary', 'Secondary accent color'], ['font_color', 'text', 'Body text color'], ['header_color', 'heading', 'Header text color'], ['link_color', 'link', 'Link color']])
    if (options[option]) colors[id] = { title, color: options[option], system: true }
  // Divi 5's built-in variables point at the theme options.
  const aliases = { 'gcid-primary-color': 'accent', 'gcid-secondary-color': 'secondary', 'gcid-heading-color': 'heading', 'gcid-body-color': 'text' }
  for (const [gcid, id] of Object.entries(aliases)) if (colors[id]) colors[gcid] = { ...colors[id], system: false, title: gcid }
  const visit = value => {
    if (!value || typeof value !== 'object') return
    for (const [key, entry] of Object.entries(value)) {
      if (/^gcid-/.test(key) && entry && typeof entry === 'object' && (entry.color || entry.value))
        colors[key] = { title: entry.label || entry.name || key, color: entry.color || entry.value, system: false }
      else if (entry && typeof entry === 'object' && /^gcid-/.test(entry.id || '') && (entry.color || entry.value))
        colors[entry.id] = { title: entry.label || entry.name || entry.id, color: entry.color || entry.value, system: false }
      else visit(entry)
    }
  }
  visit(divi?.globals)
  const fonts = {}
  if (options.heading_font) fonts.heading = { title: 'Header font', family: options.heading_font.split('|')[0], weight: null }
  if (options.body_font) fonts.body = { title: 'Body font', family: options.body_font.split('|')[0], weight: null }
  return { colors, fonts, containerWidth: Number(options.content_width) || 1080, breakpoints: { mobile: 767, tablet: 980 } }
}

function color(value, tokens) {
  const raw = unwrapVariable(value)
  if (!raw) return null
  if (/^gcid-/.test(raw)) return { value: tokens.colors[raw]?.color ?? null, token: raw }
  return { value: raw, token: null }
}

// Divi 4 also records which attributes use a global color:
// global_colors_info="{"gcid-x":["background_color"]}".
function globalColorFor(attrs, key, tokens) {
  const own = color(attrs[key], tokens)
  if (own?.token || !attrs.global_colors_info) return own
  try {
    for (const [gcid, keys] of Object.entries(JSON.parse(attrs.global_colors_info)))
      if (keys.includes(key)) return { value: tokens.colors[gcid]?.color ?? own?.value ?? null, token: gcid }
  }
  catch {}
  return own
}

// ---------- Styles ----------

// "80px||80px||true|false" -> { top, right, bottom, left }
function spacing(value) {
  if (!value) return null
  const [top, right, bottom, left] = String(value).split('|')
  const side = v => (v ? v : null)
  const out = prune({ top: side(top), right: side(right), bottom: side(bottom), left: side(left) })
  return Object.keys(out).length ? out : null
}

function responsiveSpacing(attrs, key) {
  const out = prune({ desktop: spacing(attrs[key]), tablet: spacing(attrs[`${key}_tablet`]), mobile: spacing(attrs[`${key}_phone`]) })
  return Object.keys(out).length ? out : null
}

function boxStyle(attrs, ctx, where) {
  const background = globalColorFor(attrs, 'background_color', ctx.tokens)
  const image = attrs.background_image || attrs.background_url
  const hidden = String(attrs.disabled_on || '').split('|')
  return prune({
    background: background || image ? prune({ type: 'classic', color: background?.value ?? null, colorToken: background?.token ?? null, image: image ? imageRef({ url: image }, ctx.collect, `${where}:background`) : null, parallax: attrs.parallax === 'on' || null }) : null,
    overlay: attrs.background_overlay_color ? { color: attrs.background_overlay_color, colorToken: null, opacity: null } : null,
    padding: responsiveSpacing(attrs, 'custom_padding'),
    margin: responsiveSpacing(attrs, 'custom_margin'),
    animation: fromDivi(attrs),
    cssClasses: attrs.module_class || null,
    anchor: attrs.module_id || null,
    hiddenOn: hidden.length === 3 ? ['mobile', 'tablet', 'desktop'].filter((_, i) => hidden[i] === 'on') : null,
    globalModule: attrs.global_module || null,
  })
}

// ---------- Modules -> widgets ----------

const html = node => node.text || ''
const isOn = value => value === 'on'
const link = (url, newWindow) => (url ? { url, newTab: isOn(newWindow) } : null)
const icon = value => (value ? { name: decodeAttr(value), library: 'divi' } : null)

function textWidget(node, ctx) {
  const content = html(node).trim()
  // An empty text module showing a background image is an image.
  if (!content.replace(/<[^>]+>|&nbsp;/g, '').trim() && node.attrs.background_image)
    return { type: 'image', content: { image: imageRef({ url: node.attrs.background_image, alt: node.attrs.admin_label || '' }, ctx.collect, ctx.where), caption: null, link: null } }
  const heading = /^<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>$/i.exec(content)
  if (heading && !/<(p|div|ul|ol|h[1-6])\b/i.test(heading[2]))
    return { type: 'heading', content: { text: heading[2].replace(/<[^>]+>/g, '').trim(), level: heading[1].toLowerCase(), link: null }, style: { align: node.attrs.text_orientation || null, color: color(node.attrs.header_text_color, ctx.tokens) } }
  return { type: 'richtext', content: { html: content }, style: { align: node.attrs.text_orientation || null, color: color(node.attrs.text_text_color, ctx.tokens) } }
}

function fieldOptions(value) {
  if (!value) return []
  try {
    return JSON.parse(decodeAttr(value)).map(option => option.value ?? option)
  }
  catch {
    return []
  }
}

// Divi slider settings: arrows and dots default on, autoplay off, 7s.
const sliderBehavior = attrs => ({ kind: 'carousel', arrows: attrs.show_arrows !== 'off', dots: attrs.show_pagination !== 'off', autoplay: isOn(attrs.auto), interval: Number(attrs.auto_speed) || 7000, pauseOnHover: attrs.auto_ignore_hover !== 'on', loop: true })

const MODULES = {
  et_pb_text: textWidget,
  et_pb_heading: (n) => ({ type: 'heading', content: { text: text(n.attrs.title), level: n.attrs.title_level || 'h2', link: null } }),
  et_pb_image: (n, c) => ({ ...(isOn(n.attrs.show_in_lightbox) ? { behavior: { kind: 'lightbox', source: 'Divi image (show in lightbox)' } } : {}), type: 'image', content: { image: imageRef({ url: n.attrs.src, id: n.attrs.image_id, alt: n.attrs.alt }, c.collect, c.where), caption: null, link: link(n.attrs.url, n.attrs.url_new_window), lightbox: isOn(n.attrs.show_in_lightbox) }, style: { align: n.attrs.align || null } }),
  et_pb_fullwidth_image: (n, c) => MODULES.et_pb_image(n, c),
  et_pb_button: (n, c) => ({ type: 'button', content: { text: text(n.attrs.button_text), link: link(n.attrs.button_url, n.attrs.url_new_window), icon: null }, style: { align: n.attrs.button_alignment || null, background: globalColorFor(n.attrs, 'button_bg_color', c.tokens) } }),
  et_pb_blurb: (n, c) => (isOn(n.attrs.use_icon)
    ? { type: 'iconBox', content: { icon: icon(n.attrs.font_icon), title: text(n.attrs.title), text: html(n), link: link(n.attrs.url, n.attrs.url_new_window), titleLevel: n.attrs.header_level || 'h4' }, style: { iconColor: color(n.attrs.icon_color, c.tokens), position: n.attrs.icon_placement || 'top', mediaAnimation: blurbMediaAnimation(n.attrs) } }
    : { type: 'imageBox', content: { image: imageRef({ url: n.attrs.image, alt: n.attrs.alt }, c.collect, c.where), title: text(n.attrs.title), text: html(n), link: link(n.attrs.url, n.attrs.url_new_window), titleLevel: n.attrs.header_level || 'h4' }, style: { position: n.attrs.image_placement || 'top', mediaAnimation: blurbMediaAnimation(n.attrs) } }),
  et_pb_cta: (n) => ({ type: 'cta', content: { title: text(n.attrs.title), text: html(n), buttonText: text(n.attrs.button_text), link: link(n.attrs.button_url, n.attrs.url_new_window), image: null } }),
  et_pb_testimonial: (n, c) => ({ type: 'testimonial', content: { quote: html(n), name: text(n.attrs.author), role: [n.attrs.job_title, n.attrs.company_name].filter(Boolean).join(', '), image: imageRef({ url: n.attrs.portrait_url }, c.collect, c.where), link: link(n.attrs.url, n.attrs.url_new_window) } }),
  // Grid galleries open every image in Divi's lightbox and show each
  // attachment's title and caption unless show_title_and_caption is off.
  et_pb_gallery: (n, c) => ({ ...(isOn(n.attrs.fullwidth) ? { behavior: sliderBehavior(n.attrs) } : { behavior: { kind: 'lightbox', source: 'Divi gallery (grid)' } }), type: isOn(n.attrs.fullwidth) ? 'carousel' : 'gallery', content: { images: String(n.attrs.gallery_ids || '').split(',').map(id => c.media?.get(Number(id))).filter(Boolean).map((item, i) => ({ ...imageRef({ url: item.url, id: item.id, alt: item.alt }, c.collect, `${c.where}:${i}`), title: n.attrs.show_title_and_caption === 'off' ? null : text(item.title) || null, caption: n.attrs.show_title_and_caption === 'off' ? null : text(item.caption) || null })), columns: null, perPage: Number(n.attrs.posts_number) || null, orientation: n.attrs.orientation || 'landscape', lightbox: !isOn(n.attrs.fullwidth), showTitles: n.attrs.show_title_and_caption !== 'off', pagination: n.attrs.show_pagination !== 'off' } }),
  et_pb_slider: (n, c) => ({ type: 'slider', content: { slides: n.children.map((slide, i) => ({ heading: text(slide.attrs.heading), text: html(slide), buttonText: text(slide.attrs.button_text), link: link(slide.attrs.button_link, slide.attrs.url_new_window), image: imageRef({ url: slide.attrs.image || slide.attrs.background_image }, c.collect, `${c.where}:${i}`), overlay: isOn(slide.attrs.use_bg_overlay) || slide.attrs.bg_overlay_color ? color(slide.attrs.bg_overlay_color, c.tokens) : null, background: color(slide.attrs.background_color, c.tokens) })), autoplay: isOn(n.attrs.auto) }, behavior: sliderBehavior(n.attrs) }),
  et_pb_fullwidth_slider: (n, c) => MODULES.et_pb_slider(n, c),
  et_pb_video: (n) => ({ type: 'video', content: { provider: /vimeo/.test(n.attrs.src || '') ? 'vimeo' : /youtu/.test(n.attrs.src || '') ? 'youtube' : 'hosted', url: text(n.attrs.src) || null, autoplay: false } }),
  et_pb_contact_form: (n) => ({ type: 'form', content: { name: text(n.attrs.title), fields: n.children.filter(f => /contact_field$/.test(f.tag)).map(f => {
    const a = f.attrs
    const type = { input: 'text', text: 'textarea', email: 'email', checkbox: 'checkbox', radio: 'radio', select: 'select' }[a.field_type || a.field_item_type || 'input'] || 'text'
    return { id: a.field_id || a.field_item_id || null, type, label: text(a.field_title || a.field_item_title || a.title), placeholder: '', required: (a.required_mark || a.field_item_required) !== 'off', width: isOn(a.fullwidth_field || a.field_item_fullwidth) ? '100' : '50', options: fieldOptions(a.checkbox_options || a.radio_options || a.select_options) }
  }), submitText: text(n.attrs.submit_button_text) || 'Submit', successMessage: text(n.attrs.success_message), emailTo: text(n.attrs.email) || null, redirect: n.attrs.redirect_url || null } }),
  et_pb_blog: (n) => ({ type: 'postList', content: { postType: 'post', count: Number(n.attrs.posts_number) || null, columns: isOn(n.attrs.fullwidth) ? 1 : 3, categories: n.attrs.include_categories || null } }),
  et_pb_portfolio: (n) => ({ type: 'postList', content: { postType: 'project', count: Number(n.attrs.posts_number) || null, columns: null } }),
  et_pb_filterable_portfolio: (n) => ({ type: 'postList', content: { postType: 'project', count: Number(n.attrs.posts_number) || null, columns: null, filterable: true } }),
  et_pb_fullwidth_portfolio: (n) => ({ type: 'postList', content: { postType: 'project', count: Number(n.attrs.posts_number) || null, columns: null } }),
  et_pb_post_slider: (n) => ({ type: 'postList', content: { postType: 'post', count: Number(n.attrs.posts_number) || null, layout: 'slider' }, behavior: sliderBehavior(n.attrs) }),
  et_pb_map: (n) => ({ type: 'map', content: { address: text(n.attrs.address || n.children[0]?.attrs.pin_address), zoom: Number(n.attrs.zoom_level) || null } }),
  et_pb_fullwidth_map: (n, c) => MODULES.et_pb_map(n, c),
  et_pb_social_media_follow: (n) => ({ type: 'socialIcons', content: { items: n.children.map(child => ({ network: child.attrs.social_network || null, icon: null, url: child.attrs.url || null })) } }),
  et_pb_number_counter: (n) => ({ type: 'stat', content: { value: n.attrs.number ?? null, prefix: '', suffix: n.attrs.percent_sign === 'off' ? '' : '%', title: text(n.attrs.title) } }),
  et_pb_circle_counter: (n) => ({ type: 'stat', content: { value: n.attrs.number ?? null, prefix: '', suffix: '%', title: text(n.attrs.title) } }),
  et_pb_accordion: (n) => ({ type: 'accordion', content: { items: n.children.map(item => ({ title: text(item.attrs.title), html: html(item) })) } }),
  et_pb_toggle: (n) => ({ type: 'accordion', content: { items: [{ title: text(n.attrs.title), html: html(n) }] } }),
  et_pb_tabs: (n) => ({ type: 'tabs', content: { items: n.children.map(item => ({ title: text(item.attrs.title), html: html(item) })) } }),
  et_pb_divider: (n) => (n.attrs.show_divider === 'off' ? { type: 'spacer', content: { height: n.attrs.height ? { desktop: { size: Number.parseInt(n.attrs.height, 10), unit: 'px' } } : null } } : { type: 'divider', content: {} }),
  et_pb_code: (n) => ({ type: 'html', content: { html: html(n) }, review: 'Code module: rebuild the markup it renders; never copy scripts.' }),
  et_pb_fullwidth_code: (n, c) => MODULES.et_pb_code(n, c),
  et_pb_pricing_tables: (n) => ({ type: 'pricing', content: { plans: n.children.map(plan => ({ title: text(plan.attrs.title), subtitle: text(plan.attrs.subtitle), price: text(plan.attrs.sum), currency: text(plan.attrs.currency), period: text(plan.attrs.per), features: html(plan).split(/\n|<br\s*\/?>/).map(line => line.replace(/<[^>]+>/g, '').trim()).filter(Boolean).map(line => line.replace(/^[+-]\s*/, '')), buttonText: text(plan.attrs.button_text), link: link(plan.attrs.link_option_url) })) } }),
  et_pb_team_member: (n, c) => ({ type: 'person', content: { name: text(n.attrs.name), role: text(n.attrs.position), image: imageRef({ url: n.attrs.image_url }, c.collect, c.where), html: html(n), social: prune({ facebook: n.attrs.facebook_url || null, twitter: n.attrs.twitter_url || null, linkedin: n.attrs.linkedin_url || null, instagram: n.attrs.instagram_url || null }) } }),
  et_pb_menu: (n, c) => ({ type: 'navMenu', content: { menu: n.attrs.menu_id || null, logo: imageRef({ url: n.attrs.logo }, c.collect, c.where), layout: n.attrs.menu_style || null } }),
  et_pb_fullwidth_menu: (n, c) => MODULES.et_pb_menu(n, c),
  et_pb_fullwidth_header: (n, c) => ({ type: 'hero', ...(n.attrs.background_overlay_color ? { behavior: { kind: 'overlay', color: color(n.attrs.background_overlay_color, c.tokens) } } : {}), content: { title: text(n.attrs.title), subtitle: text(n.attrs.subhead), html: html(n), buttons: [[n.attrs.button_one_text, n.attrs.button_one_url], [n.attrs.button_two_text, n.attrs.button_two_url]].filter(([label]) => label).map(([label, url]) => ({ text: label, link: link(url) })), image: imageRef({ url: n.attrs.header_image_url, alt: n.attrs.image_alt_text }, c.collect, c.where), logo: imageRef({ url: n.attrs.logo_image_url }, c.collect, `${c.where}:logo`), fullscreen: isOn(n.attrs.header_fullscreen) }, style: { align: n.attrs.text_orientation || null } }),
  et_pb_fullwidth_post_title: () => ({ type: 'postTitle', content: {} }),
  et_pb_post_title: () => ({ type: 'postTitle', content: {} }),
  et_pb_post_content: () => ({ type: 'postContent', content: {} }),
  et_pb_icon: (n) => ({ type: 'icon', content: { icon: icon(n.attrs.font_icon), link: link(n.attrs.url, n.attrs.url_new_window) } }),
}

export const DIVI_MODULES = Object.freeze(Object.keys(MODULES))

const LAYOUT_TAGS = new Set(['et_pb_section', 'et_pb_row', 'et_pb_row_inner', 'et_pb_column', 'et_pb_column_inner', 'et_pb_group'])

// A blurb's icon or image fades in from the top by default (Divi `animation`:
// top, bottom, left, right, off), separately from the module's own animation.
function blurbMediaAnimation(attrs) {
  if (attrs.animation === 'off') return null
  const reveal = fromDivi({ animation_style: 'fade', animation_direction: attrs.animation || 'top', animation_duration: '1000ms' })
  return reveal && { ...reveal, target: 'icon or image' }
}

// Every module's own design settings, so blocks match the original's sizes:
// per text part (header, body, button, ...) the font (Divi "family|weight|
// italic|uppercase|underline|..." strings), size per device, color, line
// height, letter spacing and alignment; image/icon widths, max widths,
// alignment, margins, padding and custom CSS per element.
export function parseDiviFont(value) {
  if (!value || typeof value !== 'string') return null
  const [family, weight, italic, upper, underline] = value.split('|')
  return prune({ family: family || null, weight: weight === 'on' ? 700 : Number(weight) || null, italic: italic === 'on' || null, uppercase: upper === 'on' || null, underline: underline === 'on' || null })
}
export function diviDesign(attrs = {}) {
  const parts = {}
  const part = name => (parts[name] ||= {})
  for (const [key, value] of Object.entries(attrs)) {
    if (value === '' || value === undefined || /__hover|_last_edited|_enabled$/.test(key)) continue
    let m
    if ((m = /^(\w+?)_font$/.exec(key))) part(m[1]).font = parseDiviFont(value)
    else if ((m = /^(\w+?)_font_size(_tablet|_phone)?$/.exec(key))) part(m[1])[`size${m[2] === '_tablet' ? 'Tablet' : m[2] === '_phone' ? 'Phone' : ''}`] = value
    else if ((m = /^(\w+?)_text_color$/.exec(key))) part(m[1]).color = value
    else if ((m = /^(\w+?)_line_height(_tablet|_phone)?$/.exec(key))) part(m[1])[`lineHeight${m[2] === '_tablet' ? 'Tablet' : m[2] === '_phone' ? 'Phone' : ''}`] = value
    else if ((m = /^(\w+?)_letter_spacing$/.exec(key))) part(m[1]).letterSpacing = value
    else if ((m = /^(\w+?)_text_align$/.exec(key))) part(m[1]).align = value
  }
  const customCss = Object.fromEntries(Object.entries(attrs).filter(([key, value]) => key.startsWith('custom_css_') && value).map(([key, value]) => [key.slice(11), String(value).replace(/\|\|/g, '\n')]))
  return prune({
    text: Object.keys(parts).length ? parts : null,
    imageWidth: attrs.image_icon_width || attrs.image_max_width || null,
    iconSize: attrs.icon_font_size || null,
    width: attrs.width || null,
    maxWidth: attrs.max_width || null,
    maxWidthTablet: attrs.max_width_tablet || null,
    maxWidthPhone: attrs.max_width_phone || null,
    height: attrs.height || attrs.min_height || null,
    moduleAlignment: attrs.module_alignment || null,
    textOrientation: attrs.text_orientation || null,
    margin: attrs.custom_margin || null,
    padding: attrs.custom_padding || null,
    borderRadius: attrs.border_radii || null,
    customCss: Object.keys(customCss).length ? customCss : null,
  })
}

function moduleToWidget(node, ctx, id) {
  const where = `${ctx.where}/${id}`
  const style = boxStyle(node.attrs, ctx, where)
  const handler = MODULES[node.tag]
  if (!handler) {
    for (const [key, value] of Object.entries(node.attrs))
      if (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(value)) imageRef({ url: value }, ctx.collect, `${where}:${key}`)
    return { kind: 'widget', id, type: 'custom', origin: node.tag, converted: false, content: { attrs: node.attrs, html: node.text, children: node.children.map(child => child.tag) }, style: prune({ ...style, design: diviDesign(node.attrs) }), review: 'No automatic converter: rebuild it from the rendered HTML and the screenshot.' }
  }
  const out = handler(node, { ...ctx, where })
  return { kind: 'widget', id, type: out.type, origin: node.tag, converted: true, content: out.content, style: prune({ ...style, ...prune(out.style || {}), design: diviDesign(node.attrs) }), ...(out.behavior ? { behavior: out.behavior } : {}), ...(out.review ? { review: out.review } : {}) }
}

// "1_3" -> 33, "4_4" -> 100
const columnSize = type => {
  const [a, b] = String(type || '4_4').split('_').map(Number)
  return a && b ? Math.round((100 * a) / b) : 100
}

function itemsOf(nodes, ctx, prefix) {
  return nodes.map((node, i) => {
    const id = `${prefix}m${i}`
    if (/^et_pb_row/.test(node.tag) || node.tag === 'et_pb_group') return rowFrom(node, ctx, id)
    return moduleToWidget(node, ctx, id)
  })
}

function columnFrom(node, ctx, id) {
  const where = `${ctx.where}/${id}`
  return { kind: 'column', id, size: columnSize(node.attrs.type), sizeOn: {}, style: boxStyle(node.attrs, ctx, where), items: itemsOf(node.children, ctx, `${id}`) }
}

function rowFrom(node, ctx, id) {
  const columns = node.children.filter(child => /^et_pb_column/.test(child.tag))
  return {
    kind: 'row',
    id,
    source: node.tag.replace(/^et_pb_/, 'divi-'),
    layout: prune({ width: 'boxed', contentWidth: Number.parseInt(node.attrs.max_width || node.attrs.width, 10) || null, gap: node.attrs.gutter_width || null }),
    style: boxStyle(node.attrs, ctx, `${ctx.where}/${id}`),
    columns: columns.length ? columns.map((column, i) => columnFrom(column, ctx, `${id}c${i}`)) : [{ kind: 'column', id: `${id}c0`, size: 100, sizeOn: {}, style: {}, items: itemsOf(node.children, ctx, `${id}c0`) }],
  }
}

function sectionFrom(node, ctx, id) {
  const where = `${ctx.where}/${id}`
  const attrs = node.attrs
  const base = { kind: 'section', id, layout: prune({ width: isOn(attrs.fullwidth) ? 'full' : 'boxed', minHeight: attrs.min_height ? { unit: 'px', size: Number.parseInt(attrs.min_height, 10) } : null }), style: boxStyle(attrs, ctx, where) }
  if (isOn(attrs.fullwidth))
    return { ...base, source: 'divi-fullwidth', columns: [{ kind: 'column', id: `${id}c0`, size: 100, sizeOn: {}, style: {}, items: itemsOf(node.children, ctx, `${id}c0`) }] }
  if (isOn(attrs.specialty))
    return { ...base, source: 'divi-specialty', columns: node.children.filter(c => /^et_pb_column/.test(c.tag)).map((column, i) => columnFrom(column, ctx, `${id}c${i}`)) }
  const rows = node.children.filter(child => /^et_pb_row/.test(child.tag) || child.tag === 'et_pb_group')
  const loose = node.children.filter(child => !rows.includes(child))
  if (rows.length === 1 && !loose.length) {
    const row = rowFrom(rows[0], ctx, `${id}r0`)
    return { ...base, source: 'divi-section', layout: prune({ ...base.layout, ...row.layout, width: base.layout.width }), style: prune({ ...row.style, ...base.style }), columns: row.columns }
  }
  return { ...base, source: 'divi-section', columns: [{ kind: 'column', id: `${id}c0`, size: 100, sizeOn: {}, style: {}, items: itemsOf(node.children, ctx, `${id}c0`) }] }
}

/**
 * Normalizes a Divi document: `content` (Divi 4 shortcodes) or `blocks`
 * (Divi 5). ctx: { tokens (diviTokens), media: Map(wp id -> media),
 * docKey, collect }.
 */
export function normalizeDivi({ content, blocks }, { tokens = diviTokens(null), media, docKey = 'doc', collect } = {}) {
  const nodes = blocks ? divi5Nodes(blocks) : parseShortcodes(content)
  const ctx = { tokens, media, collect, where: docKey }
  const sections = []
  let loose = []
  const flush = () => {
    if (!loose.length) return
    const id = `s${sections.length}`
    sections.push({ kind: 'section', id, source: 'wrapped', layout: { width: 'boxed' }, style: {}, columns: [{ kind: 'column', id: `${id}c0`, size: 100, sizeOn: {}, style: {}, items: itemsOf(loose, ctx, `${id}c0`) }] })
    loose = []
  }
  for (const node of nodes) {
    if (node.tag === 'et_pb_section') {
      flush()
      sections.push(sectionFrom(node, ctx, `s${sections.length}`))
    }
    else if (!LAYOUT_TAGS.has(node.tag) || /^et_pb_row/.test(node.tag)) loose.push(node)
  }
  flush()
  // Text outside any module (classic content around a Divi layout).
  const outside = blocks ? '' : String(content || '').replace(/\[et_pb_section[\s\S]*?\[\/et_pb_section\]/g, '').trim()
  if (outside && !nodes.length) {
    sections.push({ kind: 'section', id: `s${sections.length}`, source: 'wrapped', layout: { width: 'boxed' }, style: {}, columns: [{ kind: 'column', id: `s${sections.length}c0`, size: 100, sizeOn: {}, style: {}, items: [{ kind: 'widget', id: 'text', type: 'richtext', origin: 'content', converted: true, content: { html: outside }, style: {} }] }] })
  }
  return sections
}
