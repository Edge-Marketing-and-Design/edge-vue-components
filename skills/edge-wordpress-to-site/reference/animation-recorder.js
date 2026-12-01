// Records every CSS animation and transition that starts on a page, from the
// first paint on. Load it before the page's own scripts: with the
// chrome-devtools MCP, navigate_page with this file's contents as `initScript`
// (it must be in place before load, or the hero's and the first screen's
// animations are missed). behavior-probe.js then scrolls the page and reports
// window.__edgeAnimations as `animations`. Any site: Divi (fadeBottom,
// et_pb_slideLeft), Elementor/animate.css (fadeInUp), AOS (transitions on
// [data-aos]), WOW, theme scripts.
;(() => {
  if (window.__edgeAnimations) return
  const list = []
  window.__edgeAnimations = list
  const describe = el => {
    const parts = []
    for (let node = el; node && node.tagName && node !== document.body && parts.length < 4; node = node.parentElement)
      parts.unshift(node.id ? `#${node.id}` : `${node.tagName.toLowerCase()}${[...node.classList].slice(0, 3).map(c => `.${c}`).join('')}`)
    return parts.join(' > ')
  }
  const record = kind => event => {
    const el = event.target
    if (!el || !el.getBoundingClientRect) return
    const name = event.animationName || event.propertyName
    if (kind === 'transition' && !/^(transform|opacity|translate|scale)$/.test(name)) return
    if (el.closest('header, nav, [role="navigation"], #top-header, #main-header')) return
    const key = `${describe(el)}|${name}`
    if (list.some(entry => entry.key === key)) return
    const style = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    const img = el.matches('img') ? el : el.querySelector('img')
    list.push({
      key,
      kind,
      name,
      at: Math.round(performance.now()),
      selector: describe(el),
      duration: kind === 'animation' ? style.animationDuration : style.transitionDuration,
      delay: kind === 'animation' ? style.animationDelay : style.transitionDelay,
      easing: kind === 'animation' ? style.animationTimingFunction : style.transitionTimingFunction,
      top: Math.round(rect.top + window.scrollY),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      tag: el.tagName.toLowerCase(),
      image: img ? (img.currentSrc || img.src).split('?')[0] : null,
      text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    })
  }
  document.addEventListener('animationstart', record('animation'), true)
  document.addEventListener('transitionrun', record('transition'), true)
})()
