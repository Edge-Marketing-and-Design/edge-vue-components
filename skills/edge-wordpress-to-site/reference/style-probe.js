// Run on a page of the original site with the chrome-devtools MCP
// (evaluate_script, as the function body) to read what the theme really
// looks like: fonts, colors, sizes, widths, radii. Use it when the snapshot
// has no kit, theme options or theme.json, or to check them.
() => {
  const pick = (selector) => {
    const el = document.querySelector(selector)
    if (!el) return null
    const s = getComputedStyle(el)
    return {
      selector,
      font: s.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      size: s.fontSize,
      weight: s.fontWeight,
      lineHeight: s.lineHeight,
      color: s.color,
      background: s.backgroundColor,
      radius: s.borderRadius,
      transform: s.textTransform,
      letterSpacing: s.letterSpacing,
    }
  }
  const colors = {}
  for (const el of document.querySelectorAll('body *')) {
    if (colors.__count > 4000) break
    colors.__count = (colors.__count || 0) + 1
    const s = getComputedStyle(el)
    for (const value of [s.color, s.backgroundColor, s.borderTopColor])
      if (value && !/rgba\(0, 0, 0, 0\)|transparent/.test(value)) colors[value] = (colors[value] || 0) + 1
  }
  delete colors.__count
  const main = document.querySelector('main, #main-content, #content, .site-content, article') || document.body
  const inner = [...main.querySelectorAll('*')].find(el => {
    const w = el.getBoundingClientRect().width
    return w > 600 && w < window.innerWidth - 40 && getComputedStyle(el).marginLeft === getComputedStyle(el).marginRight
  })
  return {
    viewport: window.innerWidth,
    body: pick('body'),
    h1: pick('h1'),
    h2: pick('h2'),
    h3: pick('h3'),
    paragraph: pick('main p, article p, p'),
    link: pick('main a:not([class*=btn]):not([class*=button]), p a'),
    button: pick('a[class*=button], a[class*=btn], button[type=submit], .wp-block-button__link, .elementor-button, .et_pb_button'),
    header: pick('header, #masthead, #main-header, .site-header'),
    footer: pick('footer, #colophon, #main-footer, .site-footer'),
    contentWidth: inner ? Math.round(inner.getBoundingClientRect().width) : null,
    googleFonts: [...document.querySelectorAll('link[href*="fonts.googleapis.com"]')].map(l => l.href),
    topColors: Object.entries(colors).sort((a, b) => b[1] - a[1]).slice(0, 16),
  }
}
