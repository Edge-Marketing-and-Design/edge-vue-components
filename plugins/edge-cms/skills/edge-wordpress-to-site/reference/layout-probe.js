// Measures a page's content for compare-layout.mjs: every image (rendered
// size, alignment), every text block (font, size, weight, case, color,
// width, alignment) and every section band (height, background), in page
// order, without the site header (behavior-probe.js covers it). Run it with the chrome-devtools
// MCP (evaluate_script, as the function body, filePath to save) on the
// original page and on the rebuilt page (a Hub preview link works: it
// measures inside the preview frame), at the same viewport width, and once
// at 390px for mobile. It scrolls through the page first so lazy images and
// reveals settle, and reports reveal elements still hidden afterwards.
async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  // A Hub preview link renders the page in a frame; wait for its content.
  const preview = /cms-preview/.test(location.pathname)
  for (let i = 0; preview && i < 40; i++) {
    const inner = document.querySelector('iframe')?.contentDocument
    if (inner?.body && inner.body.innerText.trim().length > 50 && inner.images.length) break
    await sleep(500)
  }
  await sleep(preview ? 1500 : 0)
  const doc = preview ? document.querySelector('iframe').contentDocument : document
  const win = doc.defaultView
  // A frame as tall as its content doesn't scroll; the outer page does.
  const scroller = doc === document || win.innerHeight >= doc.documentElement.scrollHeight - 2 ? window : win
  const height = () => doc.documentElement.scrollHeight
  for (let y = 0; y < height(); y += Math.round(window.innerHeight / 2)) {
    scroller.scrollTo(0, y)
    await sleep(200)
  }
  scroller.scrollTo(0, height())
  await sleep(1500)
  scroller.scrollTo(0, 0)
  await sleep(300)

  // The site header is compared separately (behavior-probe.js); footers stay in.
  const chrome = 'header, nav, #main-header, #top-header, .elementor-location-header, [data-elementor-type="header"], .site-header, dialog'
  // Colors as rgb() whatever the CSS wrote (oklab, hex, named).
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgb = color => {
    if (!color || color === 'transparent') return color
    paint.clearRect(0, 0, 1, 1)
    paint.fillStyle = '#000'
    paint.fillStyle = color
    paint.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data
    return a === 255 ? `rgb(${r}, ${g}, ${b})` : a === 0 ? 'rgba(0, 0, 0, 0)' : `rgba(${r}, ${g}, ${b}, ${Math.round(a / 2.55) / 100})`
  }
  const visible = el => {
    const s = win.getComputedStyle(el)
    const r = el.getBoundingClientRect()
    // Off-screen slides (a carousel's other slides) aren't on the page as seen.
    return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 1 && r.height > 1 && r.right > 0 && r.left < doc.documentElement.clientWidth
  }
  const width = doc.documentElement.clientWidth
  // Text is measured by its own extent (a Range), not its block's full width.
  const textRect = el => {
    const range = doc.createRange()
    range.selectNodeContents(el)
    const r = range.getBoundingClientRect()
    return r.width ? r : el.getBoundingClientRect()
  }
  const box = (el, rect) => {
    const r = rect || el.getBoundingClientRect()
    const left = Math.round(r.left)
    const right = Math.round(width - r.right)
    return { top: Math.round(r.top + (scroller === win ? win.scrollY : 0)), width: Math.round(r.width), height: Math.round(r.height), left, align: Math.abs(left - right) <= 12 ? 'center' : left < right ? 'left' : 'right' }
  }
  const content = [...doc.body.querySelectorAll('*')].filter(el => !el.closest(chrome))

  const images = content.filter(el => el.tagName === 'IMG' && visible(el)).map(img => ({
    src: (img.currentSrc || img.src).split('?')[0],
    file: (img.currentSrc || img.src).split('?')[0].split('/').slice(-2).join('/'),
    alt: img.alt || '',
    natural: `${img.naturalWidth}x${img.naturalHeight}`,
    fit: win.getComputedStyle(img).objectFit,
    ...box(img),
  }))
  // Background images on sections and boxes count as images too.
  const backgrounds = content.filter(el => {
    const bg = win.getComputedStyle(el).backgroundImage
    return bg && bg !== 'none' && /url\(/.test(bg) && visible(el) && el.getBoundingClientRect().width > 100
  }).flatMap(el => {
    // url("..."), url('...') or url(...), possibly after a gradient.
    const match = /url\((['"]?)(.*?)\1\)/.exec(win.getComputedStyle(el).backgroundImage)
    return match ? [{ src: match[2].split('?')[0], background: true, ...box(el) }] : []
  })

  const renderedFont = stack => {
    const families = stack.split(',').map(f => f.replace(/["']/g, '').trim()).filter(Boolean)
    const fonts = win.document.fonts
    for (const family of families) {
      if (/^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/.test(family)) return family
      try { if (fonts.check(`16px "${family}"`)) return family } catch { return family }
    }
    return families[0] || ''
  }
  const TEXT = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, figcaption, label, button, a, span, div'
  const texts = content.filter(el => {
    if (!el.matches(TEXT) || !visible(el)) return false
    const own = [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim().length > 1)
    return own && el.innerText.trim().length > 1
  }).map(el => {
    const s = win.getComputedStyle(el)
    return {
      text: el.innerText.replace(/\s+/g, ' ').trim().slice(0, 80),
      tag: el.tagName.toLowerCase(),
      // The font the visitor sees: the first family in the stack that loaded
      // (a web font whose file fails falls back; declaredFont keeps the CSS).
      font: renderedFont(s.fontFamily),
      declaredFont: s.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      size: Math.round(parseFloat(s.fontSize)),
      weight: Number(s.fontWeight),
      case: s.textTransform,
      color: rgb(s.color),
      lineHeight: Math.round(parseFloat(s.lineHeight)) || null,
      textAlign: s.textAlign,
      ...box(el, textRect(el)),
    }
  })

  // Section bands: full-width elements that start a new background.
  const bands = []
  for (const el of content) {
    const r = el.getBoundingClientRect()
    if (r.width < width * 0.95 || r.height < 40 || !visible(el)) continue
    const s = win.getComputedStyle(el)
    // A section covered by an image (an <img> filling it) reads as an image band.
    const cover = [...el.children].some(child => child.tagName === 'IMG' && child.getBoundingClientRect().width >= r.width * 0.95 && child.getBoundingClientRect().height >= r.height * 0.9)
    const bg = cover || s.backgroundImage.includes('url(') ? 'image' : rgb(s.backgroundColor) !== 'rgba(0, 0, 0, 0)' ? rgb(s.backgroundColor) : null
    if (!bg) continue
    const top = Math.round(r.top + (scroller === win ? win.scrollY : 0))
    if (bands.some(b => Math.abs(b.top - top) < 4 && Math.abs(b.height - r.height) < 4)) continue
    bands.push({ top, height: Math.round(r.height), background: bg })
  }

  // Neighbouring bands of the same background read as one section.
  bands.sort((a, b) => a.top - b.top)
  const merged = []
  for (const band of bands) {
    const last = merged[merged.length - 1]
    if (last && last.background === band.background && band.top <= last.top + last.height + 2) last.height = Math.max(last.height, band.top + band.height - last.top)
    else if (!last || band.top >= last.top + last.height - 2 || band.background !== last.background) merged.push({ ...band })
  }
  bands.length = 0
  bands.push(...merged)

  const stuckHidden = [...doc.querySelectorAll('.sr, [data-aos], .et_animated, .elementor-invisible')].filter(el => {
    // Not displayed at all (a hidden tab panel, an off-screen slide): not stuck.
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || el.tagName === 'HTML' || r.right <= 0 || r.left >= doc.documentElement.clientWidth) return false
    const s = win.getComputedStyle(el)
    return Number(s.opacity) < 0.05 || s.visibility === 'hidden'
  }).map(el => ({ tag: el.tagName.toLowerCase(), className: String(el.getAttribute('class') || '').slice(0, 120), ...box(el) }))

  // Carousels the helper didn't start (a script error on the page stops them all).
  const carousels = [...doc.querySelectorAll('[data-carousel]')].map(root => ({ initialized: root.hasAttribute('data-embla'), slides: root.querySelectorAll('[data-carousel-track] > *').length, autoplay: root.hasAttribute('data-carousel-autoplay'), ...box(root) }))

  return { url: location.href, viewport: width, pageHeight: height(), images: [...images, ...backgrounds], texts, bands, stuckHidden, carousels }
}
