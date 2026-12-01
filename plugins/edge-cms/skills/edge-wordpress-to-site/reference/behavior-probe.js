// Run on a page of the original site with the chrome-devtools MCP
// (evaluate_script, as the function body). Screenshots show how a page looks;
// this records how it behaves, so the rebuild uses the right CMS helper:
// - header: sticky/fixed on scroll, whether it (or the logo) shrinks, and the
//   pinned layers (top bar, main header) with their heights and backgrounds;
// - carousels: library, slide count, arrows, dots, autoplay, fade, overlays;
// - overlays: colored layers over backgrounds and slides;
// - animations: every animation that ran while scrolling, with where it comes
//   from and the matching sr classes (load reference/animation-recorder.js as
//   navigate_page's initScript first); entrances: animation markers by class;
// - lightboxes: images that open larger on click, hover overlays and captions;
// - interactions: elements with hover/click handlers (jQuery) and :hover CSS
//   rules that show, hide or swap content (tabs, hover cards, accordions).
async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const box = el => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return { top: Math.round(r.top), height: Math.round(r.height), position: s.position, background: s.backgroundColor, boxShadow: s.boxShadow !== 'none', className: String(el.className || '').slice(0, 160) }
  }
  const path = el => {
    const parts = []
    for (let node = el; node && node !== document.body && parts.length < 4; node = node.parentElement)
      parts.unshift(node.id ? `#${node.id}` : `${node.tagName.toLowerCase()}${node.classList.length ? `.${[...node.classList].slice(0, 2).join('.')}` : ''}`)
    return parts.join(' > ')
  }
  const text = el => (el?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80)

  // Header on scroll.
  const header = document.querySelector('#main-header, .elementor-location-header, [data-elementor-type="header"], header.site-header, #masthead, header')
  const logo = header?.querySelector('img')
  window.scrollTo(0, 0)
  await sleep(500)
  const before = { header: box(header), logo: box(logo) }
  window.scrollTo(0, Math.min(800, document.body.scrollHeight / 3))
  await sleep(1200)
  const after = { header: box(header), logo: box(logo) }
  window.scrollTo(0, 0)
  await sleep(300)
  // Stuck: still in view at the same place (or pinned to the top) after scrolling,
  // which also covers a header fixed below a fixed top bar.
  const stuck = Boolean(after.header && ['fixed', 'sticky'].includes(after.header.position) && after.header.top >= 0 && after.header.top <= Math.max(2, (before.header?.top ?? 0) + 2))
  const headerResult = {
    selector: header ? path(header) : null,
    before,
    after,
    sticky: stuck,
    shrinks: Boolean(stuck && before.header && after.header.height < before.header.height - 4),
    logoShrinks: Boolean(before.logo && after.logo && after.logo.height < before.logo.height - 2),
    changesBackground: Boolean(before.header && after.header && before.header.background !== after.header.background),
    addsShadow: Boolean(after.header?.boxShadow && !before.header?.boxShadow),
  }
  // Every bar pinned at the top while scrolled (top bar, main header): the
  // rebuild puts all of them, in this order, inside one fixed cms-nav-main
  // with these backgrounds, plus a spacer of the total height at the top.
  window.scrollTo(0, Math.min(800, document.body.scrollHeight / 3))
  await sleep(1200)
  const opaque = el => { for (let node = el; node && node !== document.documentElement; node = node.parentElement) { const bg = getComputedStyle(node).backgroundColor; if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg } return null }
  const pinned = [...document.querySelectorAll('body *')].filter(el => {
    const s = getComputedStyle(el)
    if (!['fixed', 'sticky'].includes(s.position) || s.display === 'none' || s.visibility === 'hidden') return false
    const r = el.getBoundingClientRect()
    return r.top < 200 && r.bottom > 0 && r.width >= innerWidth * 0.8 && r.height > 10 && r.height < innerHeight / 2
  }).filter((el, _, all) => !all.some(other => other !== el && other.contains(el)))
  const layers = pinned.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(el => ({ selector: path(el), top: Math.round(el.getBoundingClientRect().top), height: Math.round(el.getBoundingClientRect().height), background: opaque(el), text: text(el).slice(0, 60) }))
  window.scrollTo(0, 0)
  await sleep(1200)
  const topLayers = layers.map(layer => { const el = document.querySelector(layer.selector.split(' > ').pop()); return { ...layer, topHeight: el ? Math.round(el.getBoundingClientRect().height) : null } })
  headerResult.pinnedLayers = topLayers
  headerResult.topBar = Boolean(document.querySelector('#top-header, .et-secondary-nav, .top-bar, .elementor-location-header .elementor-top-section:first-child')) || topLayers.length > 1
  headerResult.spacer = topLayers.reduce((sum, layer) => sum + (layer.topHeight || layer.height), 0)
  if (topLayers.length) headerResult.sticky = true

  // Carousels.
  const carouselSelectors = '.et_pb_slider, .et_pb_fullwidth_slider, .et_pb_post_slider, .swiper, .swiper-container, .elementor-swiper, .elementor-slides-wrapper, .slick-slider, .owl-carousel, .flexslider, .glide, .splide, .rev_slider, .n2-section-smartslider, [data-carousel], .wp-block-jetpack-slideshow'
  const carousels = [...document.querySelectorAll(carouselSelectors)].filter(el => !el.parentElement?.closest(carouselSelectors)).map(el => {
    const cls = String(el.className)
    const slides = el.querySelectorAll('.et_pb_slide, .swiper-slide:not(.swiper-slide-duplicate), .slick-slide:not(.slick-cloned), .owl-item:not(.cloned), li.glide__slide, .splide__slide, [data-carousel-track] > *').length
    const overlay = el.querySelector('.et_pb_slide_overlay_container, .elementor-background-overlay, .swiper-slide-bg + *, [class*="overlay"]')
    const auto = /et_slider_auto|autoplay/.test(cls) || el.hasAttribute('data-autoplay') || /"autoplay":\s*"?(yes|true)/.test(el.getAttribute('data-settings') || '')
    return {
      selector: path(el),
      library: /et_pb/.test(cls) ? 'divi' : /swiper|elementor/.test(cls) ? 'swiper' : /slick/.test(cls) ? 'slick' : /owl/.test(cls) ? 'owl' : 'other',
      slides,
      arrows: Boolean(el.querySelector('.et-pb-arrow-prev, .et-pb-slider-arrows, .swiper-button-next, .elementor-swiper-button, .slick-arrow, .owl-nav, .flex-direction-nav, .glide__arrows')),
      dots: Boolean(el.querySelector('.et-pb-controllers, .swiper-pagination, .slick-dots, .owl-dots, .flex-control-nav, .glide__bullets')),
      autoplay: auto,
      speed: Number((/et_slider_speed_(\d+)/.exec(cls) || [])[1]) || null,
      fade: /et_pb_slider_fullwidth|fade/.test(cls) || /"effect":\s*"fade"/.test(el.getAttribute('data-settings') || ''),
      overlay: overlay ? { background: getComputedStyle(overlay).backgroundColor, opacity: getComputedStyle(overlay).opacity } : null,
      firstSlideText: text(el.querySelector('.et_pb_slide, .swiper-slide, .slick-slide, li') || el),
    }
  })

  // Colored overlays over section backgrounds.
  const overlays = [...document.querySelectorAll('.et_pb_section, .et_pb_slide, .elementor-section, .e-con, .wp-block-cover, section')].slice(0, 80).flatMap(section => {
    const layer = [...section.children].find(child => {
      const s = getComputedStyle(child)
      return s.position === 'absolute' && /rgba?\(/.test(s.backgroundColor) && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && child.offsetWidth >= section.offsetWidth * 0.9
    })
    const pseudo = getComputedStyle(section, '::before')
    const pseudoBg = pseudo.content !== 'none' && pseudo.backgroundColor !== 'rgba(0, 0, 0, 0)' ? pseudo.backgroundColor : null
    const sectionBg = getComputedStyle(section).backgroundImage
    if (!layer && !pseudoBg) return []
    return [{ selector: path(section), color: layer ? getComputedStyle(layer).backgroundColor : pseudoBg, opacity: layer ? getComputedStyle(layer).opacity : pseudo.opacity, overImage: sectionBg !== 'none' || Boolean(section.querySelector('img, video')) }]
  })

  // Interactions bound by scripts (jQuery keeps a registry) and :hover CSS.
  const interactions = []
  const $ = window.jQuery
  if ($?._data) {
    for (const el of document.querySelectorAll('main *, #main-content *, #content *, .site-content *, .et_pb_section *')) {
      const events = $._data(el, 'events')
      if (!events) continue
      const names = Object.keys(events).filter(name => /mouse|hover|click|focus/.test(name))
      if (names.length && interactions.length < 30 && !el.closest('nav, header, footer, form'))
        interactions.push({ selector: path(el), events: names, text: text(el), handlers: names.flatMap(name => events[name].map(h => String(h.handler).replace(/\s+/g, ' ').slice(0, 200))) })
    }
  }
  const hoverRules = []
  for (const sheet of document.styleSheets) {
    let rules
    try { rules = sheet.cssRules } catch { continue }
    for (const rule of rules || []) {
      if (hoverRules.length >= 30) break
      const sel = rule.selectorText || ''
      if (!sel.includes(':hover') || /(^|,)\s*(a|button|\.button|\.btn)[^,]*:hover/.test(sel) || /nav|menu|header|footer/.test(sel)) continue
      const changes = ['display', 'opacity', 'visibility', 'background-image', 'transform', 'max-height', 'height'].filter(prop => rule.style?.getPropertyValue(prop))
      if (changes.length) {
        // Removing :hover can leave an invalid selector (:not(:hover) -> :not()).
        let matches = 0
        try { matches = document.querySelectorAll(sel.replace(/:not\(:hover\)/g, '').replace(/:hover/g, '')).length } catch { matches = null }
        hoverRules.push({ selector: sel.slice(0, 160), changes, matches })
      }
    }
  }
  // Entrance animations (Divi, Elementor, AOS, WOW/animate.css): what moves
  // in, from where, how long. Each becomes the sr classes on that element.
  const fromName = name => { const m = /(Up|Down|Left|Right|Top|Bottom)/.exec(name || ''); return m ? ({ Up: 'bottom', Down: 'top', Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' })[m[1]] : 'center' }
  const entrances = [...document.querySelectorAll('.et_animated, .et_pb_animation_top, .et_pb_animation_bottom, .et_pb_animation_left, .et_pb_animation_right, .elementor-invisible, [data-settings*="_animation"], [data-aos], .wow, .animate__animated')].slice(0, 60).map(el => {
    const cls = String(el.className)
    let name = /\b(slide|fade|zoom|bounce|flip|fold|roll)(Top|Bottom|Left|Right|Center)?\b/.exec(cls)?.[0] || /et_pb_animation_(top|bottom|left|right)/.exec(cls)?.[1] || el.getAttribute('data-aos') || ''
    try { name ||= JSON.parse(el.getAttribute('data-settings') || '{}')._animation || '' } catch {}
    name ||= /\banimate__(\w+)/.exec(cls)?.[1] || ''
    const from = /^(top|bottom|left|right)$/.test(name) ? name : fromName(name.replace(/^[a-z]+/, m => m) )
    const s = getComputedStyle(el)
    const img = el.matches('img') ? el : el.querySelector('img')
    return { selector: path(el), name, from, duration: s.animationDuration !== '0s' ? s.animationDuration : (el.getAttribute('data-aos-duration') || null), what: img ? `image ${img.getAttribute('src')?.split('/').pop()} ${img.naturalWidth}x${img.naturalHeight}` : el.tagName.toLowerCase(), text: text(el).slice(0, 40) }
  })
  // Lightboxes: images that open larger on click (Divi/Magnific, Elementor,
  // core "Expand on click", Fancybox, GLightbox, Lightbox2, or a plain link
  // from a thumbnail to the image file).
  const lightboxLinks = [...document.querySelectorAll('a[href]')].filter(a => a.querySelector('img') && /\.(jpe?g|png|gif|webp)(\?|$)/i.test(a.getAttribute('href')) || a.matches('[data-elementor-open-lightbox="yes"], [data-lightbox], [data-fancybox], .glightbox, .et_pb_lightbox_image, .mfp-image'))
  const lightboxes = {
    count: lightboxLinks.length + document.querySelectorAll('.et_pb_gallery_grid .et_pb_gallery_item, [data-wp-interactive="core/image"]').length,
    library: document.querySelector('.et_pb_gallery_grid, .et_pb_lightbox_image') || window.jQuery?.magnificPopup ? 'divi (magnific)' : document.querySelector('[data-elementor-open-lightbox], .elementor-lightbox') ? 'elementor' : document.querySelector('[data-wp-interactive="core/image"]') ? 'core' : document.querySelector('[data-fancybox]') ? 'fancybox' : document.querySelector('.glightbox') ? 'glightbox' : document.querySelector('[data-lightbox]') ? 'lightbox2' : lightboxLinks.length ? 'plain links to image files' : null,
    hoverOverlay: Boolean(document.querySelector('.et_overlay, .elementor-gallery-item__overlay, .gallery-item:hover')),
    captions: [...document.querySelectorAll('.et_pb_gallery_title, .et_pb_gallery_caption, figcaption, .elementor-image-gallery .gallery-caption')].slice(0, 12).map(el => text(el)),
  }
  // Animations seen while scrolling the whole page (animation-recorder.js,
  // loaded as navigate_page's initScript, catches the first screen's too).
  for (let y = 0; y < document.body.scrollHeight; y += Math.round(innerHeight / 3)) {
    window.scrollTo(0, y)
    await sleep(250)
  }
  await sleep(800)
  window.scrollTo(0, 0)
  const originOf = name => /(Bottom|Up)\b|Bottom|Up$/.test(name) ? 'bottom' : /(Top|Down)/.test(name) ? 'top' : /Left/.test(name) ? 'left' : /Right/.test(name) ? 'right' : 'center'
  const toMs = value => Math.round(parseFloat(value || '0') * (/ms$/.test(value || '') ? 1 : 1000))
  const animations = (window.__edgeAnimations || []).map(({ key, ...entry }) => {
    const from = entry.kind === 'animation' ? originOf(entry.name) : 'bottom'
    const duration = toMs(String(entry.duration).split(',')[0])
    return { ...entry, from, classes: ['sr', from === 'center' ? null : `sr-origin-${from}`, from === 'center' ? 'sr-dist-0' : 'sr-dist-40', duration ? `sr-dur-${duration}` : null, toMs(entry.delay) ? `sr-delay-${toMs(entry.delay)}` : null].filter(Boolean).join(' ') }
  })
  const recorder = Boolean(window.__edgeAnimations)
  const customScripts = [...document.scripts].filter(s => s.src && /themes\/[^/]*child|wp-content\/themes\/(?!Divi\/|twenty)/i.test(s.src)).map(s => s.src)

  return { url: location.href, header: headerResult, carousels, overlays, animations, recorder, entrances, lightboxes, interactions, hoverRules, customScripts }
}
