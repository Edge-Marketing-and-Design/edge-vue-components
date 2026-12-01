import { fromElementor } from './reveal.mjs'
// Normalizes Elementor layout JSON (sections/columns or containers) into one
// shape the skill builds blocks from:
//
//   section { kind, id, source, layout, style, columns: [column] }
//   column  { kind, id, size, style, items: [widget | row] }
//   row     { kind, id, source, layout, style, columns: [column] }   (inner section or nested container)
//   widget  { kind, id, type, origin, converted, content, style }
//
// Global colors and fonts are resolved from the kit, per-device settings
// are folded into { desktop, tablet, mobile }, and every image reference is
// collected for upload. A widget without a converter becomes type "custom"
// with converted: false and its raw settings: the agent rebuilds it from the
// rendered HTML and the screenshot. The same shape comes from divi.mjs,
// blocks.mjs and html.mjs.

const DEVICES = ['tablet', 'mobile']

export function kitTokens(kit = {}) {
  const colors = {}
  for (const entry of [...(kit.system_colors || []), ...(kit.custom_colors || [])])
    if (entry?._id) colors[entry._id] = { title: entry.title || entry._id, color: entry.color || null, system: (kit.system_colors || []).includes(entry) }
  const fonts = {}
  for (const entry of [...(kit.system_typography || []), ...(kit.custom_typography || [])])
    if (entry?._id) fonts[entry._id] = { title: entry.title || entry._id, family: entry.typography_font_family || null, weight: entry.typography_font_weight || null, size: entry.typography_font_size || null }
  return {
    colors,
    fonts,
    containerWidth: kit.container_width?.size || null,
    breakpoints: { mobile: Number(kit.viewport_mobile) || 767, tablet: Number(kit.viewport_tablet) || 1024 },
  }
}

// "globals/colors?id=primary" -> { group: 'colors', id: 'primary' }
function parseGlobal(ref) {
  const match = /^globals\/(colors|typography)\?id=([\w-]+)$/.exec(String(ref || ''))
  return match ? { group: match[1], id: match[2] } : null
}

// The value of a setting with its global resolved: a color string, or for
// typography the font token. Returns { value, token } where token names the
// kit entry when the setting is bound to one.
export function settingValue(settings, key, tokens) {
  const global = parseGlobal(settings?.__globals__?.[key])
  if (global?.group === 'colors')
    return { value: tokens.colors[global.id]?.color ?? null, token: global.id }
  if (global?.group === 'typography')
    return { value: tokens.fonts[global.id]?.family ?? null, token: global.id }
  const value = settings?.[key]
  return { value: value === '' || value === undefined ? null : value, token: null }
}

// { desktop, tablet?, mobile? } for a responsive setting, or null.
export function responsive(settings, key) {
  const out = {}
  if (present(settings?.[key])) out.desktop = settings[key]
  for (const device of DEVICES)
    if (present(settings?.[`${key}_${device}`])) out[device] = settings[`${key}_${device}`]
  return Object.keys(out).length ? out : null
}

function present(value) {
  if (value === undefined || value === null || value === '') return false
  if (typeof value === 'object' && !Array.isArray(value)) {
    if ('size' in value) return value.size !== '' && value.size !== null && value.size !== undefined
    if ('top' in value) return ['top', 'right', 'bottom', 'left'].some(side => value[side] !== '' && value[side] !== undefined)
  }
  return true
}

export const text = value => (typeof value === 'string' ? value : value == null ? '' : String(value))

export function imageRef(value, collect, where) {
  if (!value || typeof value !== 'object' || !value.url) return null
  const ref = { url: value.url, wpId: Number(value.id) || null, alt: text(value.alt) }
  collect?.(ref, where)
  return ref
}

export function linkRef(value) {
  if (!value) return null
  if (typeof value === 'string') return value ? { url: value, newTab: false } : null
  return value.url ? { url: value.url, newTab: Boolean(value.is_external), nofollow: Boolean(value.nofollow) } : null
}

function iconRef(value) {
  if (!value) return null
  if (typeof value === 'string') return { name: value, library: null }
  if (value.library === 'svg') return { name: null, library: 'svg', url: value.value?.url || null }
  return value.value ? { name: value.value, library: value.library || null } : null
}

function boxStyle(settings, tokens, collect, where) {
  const style = {}
  const backgroundType = settings.background_background
  if (backgroundType) {
    const color = settingValue(settings, 'background_color', tokens)
    style.background = {
      type: backgroundType,
      color: color.value,
      colorToken: color.token,
      image: backgroundType === 'classic' ? imageRef(settings.background_image, collect, `${where}:background`) : null,
      gradient: backgroundType === 'gradient' ? { from: settings.background_color || null, to: settings.background_color_b || null, angle: settings.background_gradient_angle?.size ?? null } : null,
      video: backgroundType === 'video' ? text(settings.background_video_link) || null : null,
    }
  }
  if (settings.background_overlay_background) {
    const color = settingValue(settings, 'background_overlay_color', tokens)
    style.overlay = { color: color.value, colorToken: color.token, opacity: settings.background_overlay_opacity?.size ?? null, image: imageRef(settings.background_overlay_image, collect, `${where}:overlay`) }
  }
  for (const key of ['padding', 'margin', 'border_radius'])
    if (responsive(settings, key)) style[camel(key)] = responsive(settings, key)
  if (settings.border_border) style.border = { type: settings.border_border, width: responsive(settings, 'border_width'), color: settingValue(settings, 'border_color', tokens).value }
  if (settings.box_shadow_box_shadow_type === 'yes') style.shadow = true
  if (fromElementor(settings)) style.animation = fromElementor(settings)
  if (settings.css_classes || settings._css_classes) style.cssClasses = settings.css_classes || settings._css_classes
  if (settings._element_id) style.anchor = settings._element_id
  // Elementor Pro sticky (sections, containers, widgets) and motion effects.
  if (settings.sticky) style.sticky = prune({ position: settings.sticky, offset: settings.sticky_offset ?? null, effectsOffset: settings.sticky_effects_offset ?? null, on: settings.sticky_on || null })
  if (settings.motion_fx_motion_fx_scrolling === 'yes' || settings.motion_fx_motion_fx_mouse === 'yes') style.motionEffects = true
  const hidden = ['desktop', 'tablet', 'mobile'].filter(device => settings[`hide_${device}`] === 'hidden-' + device || settings[`hide_${device}`] === 'yes')
  if (hidden.length) style.hiddenOn = hidden
  return style
}

const camel = key => key.replace(/_(\w)/g, (_, c) => c.toUpperCase())

// Every widget's design settings, whatever the widget: each typography group
// (title_typography_font_size, typography_font_weight, ...), colors, sizes and
// widths, spacing and custom CSS, so blocks match the original's sizes.
export function elementorDesign(settings = {}) {
  const text = {}
  const box = {}
  for (const [key, value] of Object.entries(settings)) {
    if (value === '' || value === null || value === undefined || key.startsWith('__') || /_hover|_animation|^_?element_id|^motion_fx/.test(key)) continue
    let m
    if ((m = /^(\w*?)_?typography_(font_family|font_size|font_weight|text_transform|font_style|line_height|letter_spacing)(_tablet|_mobile)?$/.exec(key))) {
      const group = (text[m[1] || 'text'] ||= {})
      group[`${m[2].replace(/_(\w)/g, (_, c) => c.toUpperCase())}${m[3] === '_tablet' ? 'Tablet' : m[3] === '_mobile' ? 'Phone' : ''}`] = value?.size !== undefined ? `${value.size}${value.unit || 'px'}` : value
    }
    else if (/(^|_)(width|height|size|space|spacing|gap|max_width|min_height|image_size|icon_size|border_radius)(_tablet|_mobile)?$/.test(key) && (typeof value !== 'object' || value?.size !== undefined || value?.top !== undefined))
      box[key] = value?.size !== undefined ? `${value.size}${value.unit || 'px'}` : value
    else if (/_color$/.test(key) && typeof value === 'string') box[key] = value
    else if (key === 'custom_css' || key === '_css_classes') box[key] = value
  }
  return prune({ text: Object.keys(text).length ? text : null, ...box })
}

function typography(settings, prefix, tokens) {
  const family = settingValue(settings, `${prefix}_font_family`, tokens)
  const out = {
    font: family.value,
    fontToken: parseGlobal(settings?.__globals__?.[`${prefix}_typography`])?.id || family.token,
    size: responsive(settings, `${prefix}_font_size`),
    weight: settings[`${prefix}_font_weight`] || null,
    transform: settings[`${prefix}_text_transform`] || null,
    lineHeight: responsive(settings, `${prefix}_line_height`),
  }
  return Object.values(out).some(Boolean) ? out : null
}

function color(settings, key, tokens) {
  const value = settingValue(settings, key, tokens)
  return value.value || value.token ? { value: value.value, token: value.token } : null
}

// Elementor carousel settings (Swiper): autoplay on unless "no", 5s, arrows
// and dots from navigation / pagination, loop, fade effect.
function carouselBehavior(s) {
  // Image carousels use one "navigation" setting; slides and testimonial
  // carousels set arrows and pagination separately.
  const nav = s.navigation
  const arrows = nav ? ['both', 'arrows'].includes(nav) : !['no', ''].includes(s.show_arrows ?? s.arrows ?? 'yes')
  const dots = nav ? ['both', 'dots'].includes(nav) : (s.pagination ?? s.dots) === undefined ? true : !['', 'none', 'no'].includes(s.pagination ?? s.dots)
  return { kind: 'carousel', arrows, dots, autoplay: s.autoplay !== 'no', interval: Number(s.autoplay_speed) || 5000, pauseOnHover: s.pause_on_hover !== 'no', loop: s.infinite !== 'no', fade: s.effect === 'fade' || s.transition === 'fade', slidesToShow: responsive(s, 'slides_to_show') || responsive(s, 'slides_per_view') }
}

// widgetType -> (settings, ctx) => { type, content, style? }
const WIDGETS = {
  heading: (s, c) => ({ type: 'heading', content: { text: text(s.title), level: s.header_size || 'h2', link: linkRef(s.link) }, style: { align: responsive(s, 'align'), color: color(s, 'title_color', c.tokens), typography: typography(s, 'typography', c.tokens) } }),
  'text-editor': (s, c) => ({ type: 'richtext', content: { html: text(s.editor) }, style: { align: responsive(s, 'align'), color: color(s, 'text_color', c.tokens), typography: typography(s, 'typography', c.tokens) } }),
  image: (s, c) => ({ ...(s.link_to === 'file' && s.open_lightbox !== 'no' ? { behavior: { kind: 'lightbox', source: 'Elementor image linked to file' } } : {}), type: 'image', content: { image: imageRef(s.image, c.collect, c.where), caption: s.caption_source === 'custom' ? text(s.caption) : s.caption_source === 'attachment' ? 'attachment' : null, link: s.link_to === 'custom' ? linkRef(s.link) : s.link_to === 'file' ? { url: s.image?.url, newTab: false } : null, size: s.image_size || null }, style: { align: responsive(s, 'align'), width: responsive(s, 'width') } }),
  button: (s, c) => ({ type: 'button', content: { text: text(s.text), link: linkRef(s.link), icon: iconRef(s.selected_icon) }, style: { align: responsive(s, 'align'), size: s.size || null, variant: s.button_type || null, background: color(s, 'background_color', c.tokens), color: color(s, 'button_text_color', c.tokens) } }),
  icon: (s, c) => ({ type: 'icon', content: { icon: iconRef(s.selected_icon), link: linkRef(s.link) }, style: { align: responsive(s, 'align'), color: color(s, 'primary_color', c.tokens) } }),
  'icon-box': (s, c) => ({ type: 'iconBox', content: { icon: iconRef(s.selected_icon), title: text(s.title_text), text: text(s.description_text), link: linkRef(s.link), titleLevel: s.title_size || 'h3' }, style: { position: s.position || 'top', align: responsive(s, 'text_align'), iconColor: color(s, 'primary_color', c.tokens) } }),
  'image-box': (s, c) => ({ type: 'imageBox', content: { image: imageRef(s.image, c.collect, c.where), title: text(s.title_text), text: text(s.description_text), link: linkRef(s.link), titleLevel: s.title_size || 'h3' }, style: { position: s.position || 'top', align: responsive(s, 'text_align') } }),
  'icon-list': (s, c) => ({ type: 'list', content: { items: (s.icon_list || []).map(item => ({ text: text(item.text), icon: iconRef(item.selected_icon), link: linkRef(item.link) })) }, style: { layout: s.view || 'traditional', iconColor: color(s, 'icon_color', c.tokens) } }),
  testimonial: (s, c) => ({ type: 'testimonial', content: { quote: text(s.testimonial_content), name: text(s.testimonial_name), role: text(s.testimonial_job), image: imageRef(s.testimonial_image, c.collect, c.where), link: linkRef(s.link) }, style: { align: s.testimonial_alignment || null } }),
  // Linked to the file with the lightbox on (Elementor's default) opens Elementor's lightbox.
  'image-gallery': (s, c) => {
    const lightbox = (s.gallery_link || 'file') === 'file' && s.open_lightbox !== 'no'
    return { ...(lightbox ? { behavior: { kind: 'lightbox', source: 'Elementor basic gallery' } } : {}), type: 'gallery', content: { images: (s.wp_gallery || []).map((image, i) => imageRef(image, c.collect, `${c.where}:${i}`)).filter(Boolean), columns: Number(s.gallery_columns) || null, link: s.gallery_link || null, lightbox, showTitles: Boolean(s.gallery_display_caption && s.gallery_display_caption !== 'none') } }
  },
  gallery: (s, c) => {
    const lightbox = (s.link_to || 'file') === 'file' && s.open_lightbox !== 'no'
    return { ...(lightbox ? { behavior: { kind: 'lightbox', source: 'Elementor Pro gallery' } } : {}), type: 'gallery', content: { images: (s.gallery || []).map((image, i) => imageRef(image, c.collect, `${c.where}:${i}`)).filter(Boolean), columns: s.columns ?? null, layout: s.gallery_layout || 'grid', lightbox, showTitles: Boolean(s.overlay_title && s.overlay_title !== '') } }
  },
  'image-carousel': (s, c) => ({ type: 'carousel', content: { images: (s.carousel || []).map((image, i) => imageRef(image, c.collect, `${c.where}:${i}`)).filter(Boolean), slidesToShow: responsive(s, 'slides_to_show'), autoplay: s.autoplay !== 'no', loop: s.infinite !== 'no', navigation: s.navigation || 'both' }, behavior: carouselBehavior(s) }),
  'media-carousel': (s, c) => ({ type: 'carousel', content: { images: (s.slides || []).map((slide, i) => imageRef(slide.image, c.collect, `${c.where}:${i}`)).filter(Boolean), slidesToShow: responsive(s, 'slides_per_view') }, behavior: carouselBehavior(s) }),
  'loop-carousel': s => ({ type: 'postList', content: { postType: s.post_query_post_type || 'post', count: Number(s.posts_per_page) || null, loopTemplateId: s.template_id || null, layout: 'slider' }, behavior: carouselBehavior(s) }),
  slides: (s, c) => ({ type: 'slider', content: { slides: (s.slides || []).map((slide, i) => ({ heading: text(slide.heading), text: text(slide.description), buttonText: text(slide.button_text), link: linkRef(slide.link), image: imageRef(slide.background_image, c.collect, `${c.where}:${i}`), overlay: slide.background_overlay === 'yes' ? { value: slide.background_overlay_color || null, token: null } : null })), autoplay: s.autoplay !== 'no' }, behavior: carouselBehavior(s) }),
  'testimonial-carousel': (s, c) => ({ type: 'testimonials', content: { items: (s.slides || []).map((slide, i) => ({ quote: text(slide.content), name: text(slide.name), role: text(slide.title), image: imageRef(slide.image, c.collect, `${c.where}:${i}`) })) }, behavior: carouselBehavior(s) }),
  reviews: (s, c) => ({ type: 'testimonials', content: { items: (s.slides || []).map((slide, i) => ({ quote: text(slide.content), name: text(slide.name), role: text(slide.title), image: imageRef(slide.image, c.collect, `${c.where}:${i}`) })) }, behavior: carouselBehavior(s) }),
  video: s => ({ type: 'video', content: { provider: s.video_type || 'youtube', url: text(s.youtube_url || s.vimeo_url || s.dailymotion_url || s.external_url?.url || s.hosted_url?.url) || null, autoplay: s.autoplay === 'yes' } }),
  form: s => ({ type: 'form', content: { name: text(s.form_name), fields: (s.form_fields || []).map(field => ({ id: field.custom_id || field._id, type: field.field_type || 'text', label: text(field.field_label), placeholder: text(field.placeholder), required: field.required === 'true' || field.required === 'yes' || field.required === true, width: field.width || '100', options: field.field_options ? String(field.field_options).split('\n').filter(Boolean) : [] })), submitText: text(s.button_text) || 'Send', successMessage: text(s.success_message), emailTo: text(s.email_to) || null, redirect: s.redirect_to ? text(s.redirect_to) : null } }),
  posts: s => ({ type: 'postList', content: { postType: s.posts_post_type || 'post', count: Number(s.posts_per_page) || null, columns: s.classic_columns || s.cards_columns || null, skin: s._skin || 'classic', showExcerpt: s.classic_show_excerpt !== 'no' } }),
  'archive-posts': s => ({ type: 'postList', content: { postType: 'current-archive', count: Number(s.archive_classic_posts_per_page) || null, columns: s.archive_classic_columns || null } }),
  'loop-grid': s => ({ type: 'postList', content: { postType: s.post_query_post_type || 'post', count: Number(s.posts_per_page) || null, columns: s.columns || null, loopTemplateId: s.template_id || null } }),
  'nav-menu': s => ({ type: 'navMenu', content: { menu: s.menu || null, layout: s.layout || 'horizontal' } }),
  'theme-site-logo': () => ({ type: 'siteLogo', content: {} }),
  'site-logo': () => ({ type: 'siteLogo', content: {} }),
  'theme-site-title': () => ({ type: 'siteTitle', content: {} }),
  'theme-post-title': () => ({ type: 'postTitle', content: {} }),
  'theme-post-content': () => ({ type: 'postContent', content: {} }),
  'theme-post-featured-image': () => ({ type: 'postFeaturedImage', content: {} }),
  'post-info': () => ({ type: 'postMeta', content: {} }),
  spacer: s => ({ type: 'spacer', content: { height: responsive(s, 'space') } }),
  divider: (s, c) => ({ type: 'divider', content: { text: text(s.text) || null }, style: { color: color(s, 'color', c.tokens), width: responsive(s, 'width') } }),
  google_maps: s => ({ type: 'map', content: { address: text(s.address), zoom: s.zoom?.size ?? null } }),
  'social-icons': s => ({ type: 'socialIcons', content: { items: (s.social_icon_list || []).map(item => ({ network: networkName(item.social_icon), icon: iconRef(item.social_icon), url: linkRef(item.link)?.url || null })) } }),
  counter: s => ({ type: 'stat', content: { value: s.ending_number ?? null, prefix: text(s.prefix), suffix: text(s.suffix), title: text(s.title) } }),
  accordion: s => ({ type: 'accordion', content: { items: (s.tabs || []).map(tab => ({ title: text(tab.tab_title), html: text(tab.tab_content) })) } }),
  toggle: s => ({ type: 'accordion', content: { items: (s.tabs || []).map(tab => ({ title: text(tab.tab_title), html: text(tab.tab_content) })) } }),
  'nested-accordion': s => ({ type: 'accordion', content: { items: (s.items || []).map(item => ({ title: text(item.item_title), html: null })), nested: true } }),
  tabs: s => ({ type: 'tabs', content: { items: (s.tabs || []).map(tab => ({ title: text(tab.tab_title), html: text(tab.tab_content) })) } }),
  'call-to-action': (s, c) => ({ type: 'cta', content: { title: text(s.title), text: text(s.description), buttonText: text(s.button), link: linkRef(s.link), image: imageRef(s.bg_image, c.collect, c.where) } }),
  'price-table': s => ({ type: 'pricing', content: { title: text(s.heading), subtitle: text(s.sub_heading), price: text(s.price), currency: text(s.currency_symbol), period: text(s.period), features: (s.features_list || []).map(item => text(item.item_text)), buttonText: text(s.button_text), link: linkRef(s.link) } }),
  'star-rating': s => ({ type: 'rating', content: { rating: s.rating ?? null, scale: s.rating_scale ?? 5, title: text(s.title) } }),
  alert: s => ({ type: 'alert', content: { title: text(s.alert_title), text: text(s.alert_description), kind: s.alert_type || 'info' } }),
  blockquote: s => ({ type: 'quote', content: { quote: text(s.blockquote_content), author: text(s.author_name) } }),
  html: s => ({ type: 'html', content: { html: text(s.html) }, review: 'Custom HTML: rebuild as block markup by hand, never paste scripts.' }),
  shortcode: s => ({ type: 'shortcode', content: { shortcode: text(s.shortcode) }, review: 'Shortcode: use the rendered HTML or screenshot to decide what it shows.' }),
  'text-path': s => ({ type: 'heading', content: { text: text(s.text), level: 'p' } }),
}

// Elementor 4 atomic elements store typed props: { $$type, value }.
export function unwrap(value) {
  if (Array.isArray(value)) return value.map(unwrap)
  if (value && typeof value === 'object') {
    if ('$$type' in value) return unwrap(value.value)
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, unwrap(inner)]))
  }
  return value
}

function atomicImage(image, c) {
  const src = unwrap(image)?.src || unwrap(image)
  const url = src?.url || null
  const id = src?.id || null
  return url ? imageRef({ url, id, alt: unwrap(image)?.alt || '' }, c.collect, c.where) : null
}

function atomicLink(link) {
  const value = unwrap(link)
  const url = value?.destination?.url || value?.destination || value?.href || null
  return typeof url === 'string' && url ? { url, newTab: value?.isTargetBlank === true || value?.target === '_blank' } : null
}

const ATOMIC = {
  'e-heading': (s) => ({ type: 'heading', content: { text: text(unwrap(s.title)), level: unwrap(s.tag) || 'h2', link: atomicLink(s.link) } }),
  'e-paragraph': (s) => ({ type: 'richtext', content: { html: `<p>${text(unwrap(s.paragraph))}</p>`, link: atomicLink(s.link) } }),
  'e-button': (s) => ({ type: 'button', content: { text: text(unwrap(s.text)), link: atomicLink(s.link), icon: null } }),
  'e-image': (s, c) => ({ type: 'image', content: { image: atomicImage(s.image, c), caption: null, link: atomicLink(s.link) } }),
  'e-svg': (s) => ({ type: 'icon', content: { icon: { name: null, library: 'svg', url: unwrap(s.svg)?.src?.url || null }, link: atomicLink(s.link) } }),
  'e-youtube': (s) => ({ type: 'video', content: { provider: 'youtube', url: text(unwrap(s.source)) || null } }),
  'e-divider': () => ({ type: 'divider', content: {} }),
}
for (const [name, handler] of Object.entries(ATOMIC)) WIDGETS[name] = handler

// Elementor 4 layout elements, treated as containers.
export const ATOMIC_CONTAINERS = new Set(['e-div-block', 'e-flexbox', 'e-grid', 'e-tabs', 'e-tab'])

function networkName(icon) {
  const name = typeof icon === 'string' ? icon : icon?.value || ''
  return name.replace(/^fa[bsr]? fa-/, '').replace(/-(square|f|alt)$/, '') || null
}

export const SUPPORTED_WIDGETS = Object.freeze(Object.keys(WIDGETS))

export function normalizeWidget(element, ctx) {
  const settings = element.settings || {}
  const where = `${ctx.where}/${element.id}`
  if (element.widgetType === 'global' || element.templateID) {
    return { kind: 'widget', id: element.id, type: 'templateRef', origin: 'global', converted: true, content: { templateId: Number(element.templateID) || null }, style: {} }
  }
  if (element.widgetType === 'template') {
    return { kind: 'widget', id: element.id, type: 'templateRef', origin: 'template', converted: true, content: { templateId: Number(settings.template_id) || null }, style: {} }
  }
  const handler = WIDGETS[element.widgetType]
  const common = { ...boxStyle(settings, ctx.tokens, ctx.collect, where), design: elementorDesign(settings) }
  if (!handler) {
    collectImages(settings, ctx.collect, where)
    return { kind: 'widget', id: element.id, type: 'custom', origin: element.widgetType, converted: false, content: { settings }, style: common, review: 'No automatic converter: rebuild it from the rendered HTML and the screenshot.' }
  }
  const out = handler(settings, { ...ctx, where })
  return {
    kind: 'widget',
    id: element.id,
    type: out.type,
    origin: element.widgetType,
    converted: true,
    content: out.content,
    ...(out.behavior ? { behavior: out.behavior } : {}),
    style: prune({ ...common, ...(out.style || {}) }),
    ...(out.review ? { review: out.review } : {}),
  }
}

// Images inside settings of an unknown widget (any { url, id } object).
export function collectImages(value, collect, where) {
  if (!value || typeof value !== 'object') return
  if (typeof value.url === 'string' && /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(value.url)) {
    imageRef(value, collect, where)
    return
  }
  for (const child of Array.isArray(value) ? value : Object.values(value)) collectImages(child, collect, where)
}

export function prune(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== null && value !== undefined && !(typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length)))
}

function sectionLayout(settings) {
  return prune({
    width: settings.layout === 'full_width' ? 'full' : 'boxed',
    contentWidth: settings.content_width?.size ?? null,
    minHeight: settings.height === 'min-height' || settings.height === 'full' ? (settings.height === 'full' ? { unit: 'vh', size: 100 } : settings.custom_height || null) : null,
    gap: settings.gap || null,
    verticalAlign: settings.content_position || null,
    columnsOnMobile: settings.reverse_order_mobile === 'reverse-mobile' ? 'reverse' : null,
  })
}

function containerLayout(settings) {
  return prune({
    width: settings.content_width === 'full' ? 'full' : 'boxed',
    contentWidth: settings.boxed_width?.size ?? null,
    direction: responsive(settings, 'flex_direction') || { desktop: settings.container_type === 'grid' ? 'grid' : 'column' },
    gap: responsive(settings, 'flex_gap') || responsive(settings, 'gap'),
    justify: responsive(settings, 'flex_justify_content'),
    align: responsive(settings, 'flex_align_items'),
    wrap: responsive(settings, 'flex_wrap'),
    minHeight: responsive(settings, 'min_height'),
    grid: settings.container_type === 'grid' ? { columns: responsive(settings, 'grid_columns_grid'), rows: responsive(settings, 'grid_rows_grid') } : null,
  })
}

function normalizeColumn(element, ctx) {
  const settings = element.settings || {}
  const where = `${ctx.where}/${element.id}`
  return {
    kind: 'column',
    id: element.id,
    size: Number(settings._inline_size || settings._column_size) || 100,
    sizeOn: prune({ tablet: settings._inline_size_tablet || null, mobile: settings._inline_size_mobile || null }),
    style: prune({ ...boxStyle(settings, ctx.tokens, ctx.collect, where), verticalAlign: settings.content_position || null, align: responsive(settings, 'align') }),
    items: (element.elements || []).map(child => normalizeChild(child, { ...ctx, where })),
  }
}

function normalizeChild(element, ctx) {
  if (element.elType === 'widget') return normalizeWidget(element, ctx)
  if (element.elType === 'section') return { ...normalizeSection(element, ctx), kind: 'row' }
  if (element.elType === 'container' || ATOMIC_CONTAINERS.has(element.elType)) return { ...normalizeContainer(element, ctx), kind: 'row' }
  return { kind: 'widget', id: element.id, type: 'custom', origin: element.elType, converted: false, content: {}, style: {}, review: 'No automatic converter: rebuild it from the rendered HTML and the screenshot.' }
}

function normalizeSection(element, ctx) {
  const settings = element.settings || {}
  const where = `${ctx.where}/${element.id}`
  return {
    kind: 'section',
    id: element.id,
    source: 'section',
    layout: sectionLayout(settings),
    style: prune(boxStyle(settings, ctx.tokens, ctx.collect, where)),
    columns: (element.elements || []).map(column => normalizeColumn(column, { ...ctx, where })),
  }
}

// A container becomes a section with columns: a row container's child
// containers are its columns; anything else is one column holding the
// children (nested containers become rows).
function normalizeContainer(element, ctx) {
  const settings = element.settings || {}
  const where = `${ctx.where}/${element.id}`
  const layout = containerLayout(settings)
  const direction = layout.direction?.desktop || 'column'
  const children = element.elements || []
  const childContainers = children.filter(child => child.elType === 'container' || ATOMIC_CONTAINERS.has(child.elType))
  let columns
  if ((direction === 'row' || direction === 'grid') && children.length && childContainers.length === children.length) {
    columns = childContainers.map(child => {
      const childSettings = child.settings || {}
      const width = childSettings.width?.size
      return {
        kind: 'column',
        id: child.id,
        size: Number(width) || Math.round(100 / childContainers.length),
        sizeOn: prune({ tablet: childSettings.width_tablet?.size ?? null, mobile: childSettings.width_mobile?.size ?? null }),
        style: prune({ ...boxStyle(childSettings, ctx.tokens, ctx.collect, `${where}/${child.id}`), layout: containerLayout(childSettings) }),
        items: (child.elements || []).map(grandchild => normalizeChild(grandchild, { ...ctx, where: `${where}/${child.id}` })),
      }
    })
  }
  else {
    columns = [{ kind: 'column', id: `${element.id}-c`, size: 100, sizeOn: {}, style: {}, items: children.map(child => normalizeChild(child, { ...ctx, where })) }]
  }
  return {
    kind: 'section',
    id: element.id,
    source: 'container',
    layout,
    style: prune(boxStyle(settings, ctx.tokens, ctx.collect, where)),
    columns,
  }
}

// Normalizes one document's top-level elements. `collect(ref, where)` is
// called for every image; `where` is "<docKey>/<element path>".
export function normalizeDocument(data, { tokens = kitTokens(), docKey = 'doc', collect } = {}) {
  const ctx = { tokens, collect, where: docKey }
  return (Array.isArray(data) ? data : []).map(element => {
    if (element.elType === 'section') return normalizeSection(element, ctx)
    if (element.elType === 'container' || ATOMIC_CONTAINERS.has(element.elType)) return normalizeContainer(element, ctx)
    // A stray top-level widget: wrap it.
    return { kind: 'section', id: element.id, source: 'wrapped', layout: { width: 'boxed' }, style: {}, columns: [{ kind: 'column', id: `${element.id}-c`, size: 100, sizeOn: {}, style: {}, items: [normalizeChild(element, ctx)] }] }
  })
}

// Every widget in a normalized tree, depth first.
export function* walkWidgets(nodes) {
  for (const node of nodes || []) {
    if (node.kind === 'widget') yield node
    else if (node.columns) for (const column of node.columns) yield* walkWidgets(column.items)
  }
}

// A section's structural signature: column count and each column's widget
// types, so repeated designs group together whatever their content.
// "cols2:[image]|[heading,richtext]"; identical columns collapse:
// "cols3*:[iconBox]".
export function signature(node) {
  const columnSig = column => '[' + (column.items || []).map(item => (item.kind === 'widget' ? item.type : `row(${signature(item)})`)).join(',') + ']'
  const columns = (node.columns || []).map(columnSig)
  const same = columns.length > 1 && columns.every(sig => sig === columns[0])
  return `cols${columns.length}${same ? '*' : ''}:${same ? columns[0] : columns.join('|')}`
}
