// The edge-wordpress-to-site converters beyond Elementor: Divi 4 shortcodes,
// Divi 5 blocks, block-editor content, rendered HTML, the fallbacks that
// convert everything else, and the crawl for sites without the plugin.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildScope, collectBehaviors, groupPatterns, loadSnapshot, normalizeAll, siteTokens } from '../skills/edge-wordpress-to-site/scripts/analyze.mjs'
import { normalizeBlocks } from '../skills/edge-wordpress-to-site/scripts/blocks.mjs'
import { crawl, sitemapLocations } from '../skills/edge-wordpress-to-site/scripts/crawl.mjs'
import { diviTokens, flattenDivi5, normalizeDivi, parseShortcodes, unwrapVariable } from '../skills/edge-wordpress-to-site/scripts/divi.mjs'
import { normalizeDocument, walkWidgets } from '../skills/edge-wordpress-to-site/scripts/elementor.mjs'
import { resolveFallbacks, settingsToWidgets } from '../skills/edge-wordpress-to-site/scripts/fallback.mjs'
import { extractChrome, htmlToSections, htmlToWidgets, pageMeta } from '../skills/edge-wordpress-to-site/scripts/html.mjs'

const diviFixture = fileURLToPath(new URL('./fixtures/wordpress-divi-snapshot', import.meta.url))
const types = sections => [...walkWidgets(sections)].map(w => w.type)

test('Divi 4 shortcodes parse into nested modules with decoded attributes', () => {
  const [section] = parseShortcodes('[et_pb_section fb_built="1" global_colors_info="{%22gcid-a%22:%91%22background_color%22%93}"][et_pb_row][et_pb_column type="1_2"][et_pb_text]<p>Hi [gallery ids="1"]</p>[/et_pb_text][/et_pb_column][/et_pb_row][/et_pb_section]')
  assert.equal(section.tag, 'et_pb_section')
  assert.equal(section.attrs.global_colors_info, '{"gcid-a":["background_color"]}')
  const text = section.children[0].children[0].children[0]
  assert.equal(text.tag, 'et_pb_text')
  assert.equal(text.text, '<p>Hi [gallery ids="1"]</p>', 'other shortcodes stay in the text')
})

test('Divi sections, specialty columns, global colors and modules normalize', () => {
  const tokens = diviTokens({ options: { accent_color: '#111111' }, globals: { et_global_data: { global_colors: { 'gcid-sky': { color: '#E8F4F8' } } } } })
  const sections = normalizeDivi({ content:
    '[et_pb_section background_color="gcid-sky" custom_padding="80px||80px||true|false" custom_padding_phone="40px||40px||true|false"][et_pb_row column_structure="1_3,2_3"][et_pb_column type="1_3"][et_pb_text]<h2>Title</h2>[/et_pb_text][/et_pb_column][et_pb_column type="2_3"][et_pb_blurb title="Exams" use_icon="on" font_icon="&#xe03c;||divi||400"]<p>Body</p>[/et_pb_blurb][et_pb_button button_text="Go" button_url="/go/"][/et_pb_button][/et_pb_column][/et_pb_row][/et_pb_section]'
    + '[et_pb_section specialty="on"][et_pb_column type="1_3"][et_pb_image src="https://x.test/a.png" alt="A"][/et_pb_image][/et_pb_column][et_pb_column type="2_3"][et_pb_row_inner][et_pb_column_inner type="1_2"][et_pb_number_counter number="20" percent_sign="off" title="Years"][/et_pb_number_counter][/et_pb_column_inner][/et_pb_row_inner][/et_pb_column][/et_pb_section]',
  }, { tokens, docKey: 'page:1' })
  assert.equal(sections.length, 2)
  assert.deepEqual(sections[0].style.background, { type: 'classic', color: '#E8F4F8', colorToken: 'gcid-sky' })
  assert.deepEqual(sections[0].style.padding.mobile, { top: '40px', bottom: '40px' })
  assert.deepEqual(sections[0].columns.map(c => c.size), [33, 67])
  assert.deepEqual(types([sections[0]]), ['heading', 'iconBox', 'button'])
  assert.equal(sections[1].columns[1].items[0].kind, 'row')
  assert.deepEqual([...walkWidgets([sections[1]])].find(w => w.type === 'stat').content, { value: '20', prefix: '', suffix: '', title: 'Years' })
})

test('Divi 5 attributes flatten to Divi 4 names, variables included', () => {
  assert.equal(unwrapVariable('$variable({"type":"color","value":{"name":"gcid-sky","settings":{}}})$'), 'gcid-sky')
  const { attrs, html } = flattenDivi5({
    button: { innerContent: { desktop: { value: { text: 'Book', linkUrl: '/contact/', linkTarget: 'on' } } } },
    title: { innerContent: { desktop: { value: 'Meet us' } }, decoration: { font: { font: { desktop: { value: { headingLevel: 'h3' } } } } } },
    content: { innerContent: { desktop: { value: '<p>Hi</p>' } } },
    module: { decoration: { background: { desktop: { value: { color: '$variable({"type":"color","value":{"name":"gcid-a"}})$' } } } }, advanced: { columnStructure: { desktop: { value: '1_2,1_2' } } } },
  })
  assert.deepEqual([attrs.button_text, attrs.button_url, attrs.url_new_window, attrs.title, attrs.title_level, attrs.background_color, attrs.column_structure, html], ['Book', '/contact/', 'on', 'Meet us', 'h3', 'gcid-a', '1_2,1_2', '<p>Hi</p>'])
})

test('the Divi fixture converts every page: Divi 4, Divi 5, block editor, WPBakery-style and classic', async () => {
  const snap = await loadSnapshot(diviFixture)
  const { tokens, docs, fallbacks } = normalizeAll(snap)
  assert.ok(tokens.sources.includes('divi'))
  assert.equal(tokens.colors['gcid-sky'].color, '#E8F4F8')
  const byTitle = Object.fromEntries(docs.filter(d => d.kind === 'item').map(d => [d.title, d]))
  assert.equal(byTitle.Home.converter, 'divi4')
  assert.equal(byTitle.About.converter, 'divi5')
  assert.equal(byTitle.Insurance.converter, 'blocks')
  assert.equal(byTitle.Careers.converter, 'html')
  assert.equal(byTitle.Privacy.converter, 'html')
  assert.ok(types(byTitle.Home.sections).includes('hero'))
  const form = [...walkWidgets(byTitle.Home.sections)].find(w => w.type === 'form')
  assert.deepEqual(form.content.fields.map(f => [f.label, f.type, f.required, f.width]), [['Name', 'text', true, '50'], ['Email Address', 'email', true, '50'], ['Message', 'textarea', false, '100']])
  assert.equal(form.content.emailTo, 'front@example.com')
  assert.deepEqual(types(byTitle.Careers.sections), ['heading', 'richtext', 'button', 'image', 'heading', 'richtext'])
  assert.ok(!docs.some(d => [...walkWidgets(d.sections)].some(w => w.type === 'custom' || w.converted === false)), 'nothing left unconverted')
  assert.ok(fallbacks.settings >= 2, 'the countdown timer and the unknown Divi 5 module came from their settings')
  const about = [...walkWidgets(byTitle.About.sections)]
  assert.ok(about.some(w => w.via === 'settings' && w.type === 'richtext' && /Third-party module text/.test(w.content.html)))
  const chrome = docs.filter(d => d.kind === 'template' && ['header', 'footer'].includes(d.templateType))
  assert.deepEqual(chrome.map(d => [d.templateType, d.source]), [['header', 'divi'], ['footer', 'divi']])
  assert.ok(types(chrome[0].sections).includes('navMenu'))

  // The same image + text design across Divi 4, Divi 5 and the block editor.
  const patterns = groupPatterns(docs)
  assert.equal(patterns[0].signature, 'cols2:[image]|[heading,richtext]')
  assert.deepEqual([...new Set(patterns[0].occurrences.map(o => o.title))].sort(), ['About', 'Home', 'Insurance', 'Services'])

  const scope = buildScope(snap, docs, fallbacks)
  assert.equal(scope.status, 'ready')
  assert.deepEqual(scope.converters, { blocks: 3, divi4: 6, divi5: 1, html: 3 })
})

test('block-editor content: cover, columns, media-text and unknown blocks', () => {
  const sections = normalizeBlocks([
    { name: 'core/cover', attrs: { url: 'https://x.test/h.png', dimRatio: 40, align: 'full', minHeight: 70, minHeightUnit: 'vh' }, html: '', innerBlocks: [{ name: 'core/heading', attrs: { level: 1 }, html: '<h1>Hello</h1>', innerBlocks: [] }] },
    { name: 'core/columns', attrs: {}, html: '', innerBlocks: [
      { name: 'core/column', attrs: { width: '33.33%' }, html: '', innerBlocks: [{ name: 'core/paragraph', attrs: {}, html: '<p>One</p>', innerBlocks: [] }] },
      { name: 'core/column', attrs: { width: '66.66%' }, html: '', innerBlocks: [{ name: 'core/buttons', attrs: {}, html: '', innerBlocks: [{ name: 'core/button', attrs: {}, html: '<div class="wp-block-button"><a class="wp-block-button__link" href="/x/">Go</a></div>', innerBlocks: [] }] }] },
    ] },
    { name: 'acme/fancy-card', attrs: { title: 'x' }, html: '<div class="card"><h3>Card</h3><p>Text</p><img src="https://x.test/c.png" alt="C"></div>', innerBlocks: [] },
  ], { docKey: 'page:2' })
  assert.equal(sections[0].layout.width, 'full')
  assert.equal(sections[0].style.overlay.opacity, 0.4)
  assert.equal(sections[0].style.background.image.url, 'https://x.test/h.png')
  assert.deepEqual(sections[1].columns.map(c => c.size), [33.33, 66.66])
  assert.deepEqual(types(sections), ['heading', 'richtext', 'button', 'heading', 'richtext', 'image'])
})

test('rendered HTML converts into sections, columns and widgets, with the page chrome', () => {
  const page = `<html lang="en"><head><title>About – Acme</title><meta name="description" content="About us"><meta property="og:site_name" content="Acme"></head><body>
    <header class="site-header"><a href="/" rel="home"><img class="custom-logo" src="/logo.png" alt="Acme"></a><nav><ul><li><a href="/">Home</a></li><li><a href="/about/">About</a><ul><li><a href="/team/">Team</a></li></ul></li></ul></nav></header>
    <main><div class="entry-content">
      <section class="hero" style="background-image:url('/bg.jpg')"><h1>About Acme</h1><p>Since 1990.</p><a class="btn btn-primary" href="/contact/">Contact</a></section>
      <div class="row"><div class="col-md-8"><h2>Story</h2><p>Long <strong>story</strong>.</p></div><div class="col-md-4"><img src="/team.jpg" alt="Team"></div></div>
      <h2>Visit</h2><p>Come by.</p><iframe src="https://www.google.com/maps/embed?q=Main+St"></iframe>
      <form action="/send"><label for="n">Name *</label><input id="n" name="name" required><textarea name="msg" placeholder="Message"></textarea><input type="hidden" name="_wpnonce"><button type="submit">Send it</button></form>
    </div></main>
    <footer class="site-footer"><p>© Acme</p><a href="https://facebook.com/acme"><i class="fa fa-facebook"></i></a></footer></body></html>`
  const sections = htmlToSections(page, { baseUrl: 'https://acme.test/' })
  assert.equal(sections[0].style.background.image.url, 'https://acme.test/bg.jpg')
  assert.deepEqual(types([sections[0]]), ['heading', 'richtext', 'button'])
  assert.deepEqual(sections[1].columns.map(c => [c.size, c.items.map(i => i.type).join(',')]), [[67, 'heading,richtext'], [33, 'image']])
  const rest = [...walkWidgets(sections.slice(2))]
  assert.deepEqual(rest.map(w => w.type), ['heading', 'richtext', 'map', 'form'])
  assert.deepEqual(rest[3].content.fields.map(f => [f.label, f.required]), [['Name', true], ['Message', false]])
  assert.equal(rest[3].content.submitText, 'Send it')
  const chrome = extractChrome(page, { baseUrl: 'https://acme.test/' })
  assert.equal(chrome.logo.url, '/logo.png')
  assert.deepEqual(types(chrome.header), ['image', 'navMenu'])
  assert.deepEqual(types(chrome.footer), ['richtext', 'socialIcons'])
  assert.equal(pageMeta(page).siteName, 'Acme')
})

test('fallbacks convert anything without a mapping, from rendered HTML or settings', () => {
  const sections = [{ kind: 'section', id: 's0', columns: [{ kind: 'column', id: 'c0', items: [
    { kind: 'widget', id: 'abc1234', type: 'custom', origin: 'eael-card', converted: false, content: { settings: {} }, style: {} },
    { kind: 'widget', id: 'def5678', type: 'custom', origin: 'acme-promo', converted: false, content: { settings: { promo_title: 'Spring sale', promo_text: 'Half off frames', button_text: 'Shop', button_link: { url: '/shop/' }, photo: { url: 'https://x.test/p.jpg', id: 3 }, title_color: '#ff0000', layout: 'boxed' } }, style: {} },
    { kind: 'widget', id: 'ghi9012', type: 'html', origin: 'html', converted: true, content: { html: '<h3>Book online</h3><script src="https://widget.example/book.js"></script>' }, style: {} },
  ] }] }]
  const rendered = '<div class="elementor-element" data-id="abc1234"><div class="card"><h4>Card title</h4><p>Card body</p></div></div>'
  const stats = resolveFallbacks(sections, { rendered, converter: 'elementor', docKey: 'page:1' })
  const items = sections[0].columns[0].items
  assert.deepEqual(items.map(w => [w.type, w.via]), [['heading', 'html'], ['richtext', 'html'], ['heading', 'settings'], ['richtext', 'settings'], ['button', 'settings'], ['image', 'settings'], ['heading', 'html'], ['embed', 'html']])
  assert.deepEqual(items[7].content.scripts, ['https://widget.example/book.js'])
  assert.deepEqual(stats, { html: 1, settings: 1, embed: 1, empty: 0 })
  assert.deepEqual(settingsToWidgets({ a: 'on', b: '12px', c: '#fff', d: 'fa fa-star' }), [], 'style values are not content')
})

test('site tokens merge the kit, Divi, theme.json and the customizer', () => {
  const tokens = siteTokens({ divi: { options: { accent_color: '#0B6E99' } }, blockTheme: true, globalStyles: { palette: { theme: [{ slug: 'base', name: 'Base', color: '#fff' }] }, fontFamilies: { theme: [{ slug: 'body', name: 'Body', fontFamily: '"Inter", sans-serif' }] } }, themeMods: { mods: { header_background_color: '#123456' } } })
  assert.deepEqual(tokens.sources, ['divi', 'theme.json', 'theme settings'])
  assert.equal(tokens.colors.accent.color, '#0B6E99')
  assert.equal(tokens.colors.base.color, '#fff')
  assert.equal(tokens.fonts.body.family, 'Inter')
  assert.equal(tokens.colors['theme:mods.header_background_color'].color, '#123456')
})

test('the crawl builds a snapshot from sitemaps and pages, without the plugin', async () => {
  const site = 'https://acme.test'
  const page = (title, body, extra = '') => `<html><head><title>${title} – Acme</title><meta property="og:site_name" content="Acme">${extra}</head><body><header><img class="logo" src="/logo.png"><nav><ul><li><a href="/">Home</a></li><li><a href="/about/">About</a></li></ul></nav></header><main>${body}</main><footer><p>© Acme</p></footer></body></html>`
  const routes = {
    [`${site}/`]: page('Home', '<h1>Welcome</h1><p>Hi</p>'),
    [`${site}/robots.txt`]: 'Sitemap: https://acme.test/sitemap.xml',
    [`${site}/sitemap.xml`]: '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://acme.test/pages.xml</loc></sitemap></sitemapindex>',
    [`${site}/pages.xml`]: '<urlset><url><loc>https://acme.test/</loc></url><url><loc>https://acme.test/about/</loc></url><url><loc>https://acme.test/2026/05/news/</loc></url><url><loc>https://acme.test/category/x/</loc></url><url><loc>https://acme.test/brochure.pdf</loc></url></urlset>',
    [`${site}/about/`]: page('About', '<h1>About us</h1><div class="row"><div class="col-6"><p>A</p></div><div class="col-6"><img src="/a.jpg" alt="A"></div></div>'),
    [`${site}/2026/05/news/`]: page('News', '<article><h1>News</h1><p>Post</p></article>', '<meta property="og:type" content="article"><meta property="article:published_time" content="2026-05-01T00:00:00Z">'),
  }
  const fetchImpl = async url => {
    const body = routes[String(url)]
    return { status: body ? 200 : 404, url: String(url), headers: { get: () => (String(url).endsWith('.xml') || String(url).endsWith('.txt') ? 'text/xml' : 'text/html') }, text: async () => body || '' }
  }
  assert.deepEqual(sitemapLocations('<loc> https://a/x </loc><loc>https://a/y?a=1&amp;b=2</loc>'), ['https://a/x', 'https://a/y?a=1&b=2'])
  const out = await mkdtemp(path.join(os.tmpdir(), 'wp-crawl-'))
  const manifest = await crawl({ url: `${site}/`, out, fetchImpl, log: () => {} })
  assert.deepEqual(manifest.counts, { page: { total: 2, fetched: 2 }, post: { total: 1, fetched: 1 } })
  const pages = JSON.parse(await readFile(path.join(out, 'items/page.json'), 'utf8'))
  assert.deepEqual(pages.map(p => [p.title, p.path]), [['Home', '/'], ['About us', '/about/']])
  const siteJson = JSON.parse(await readFile(path.join(out, 'site.json'), 'utf8'))
  assert.equal(siteJson.name, 'Acme')
  assert.deepEqual(siteJson.menus[0].items.map(i => i.title), ['Home', 'About'])
  const snap = await loadSnapshot(out)
  const { docs } = normalizeAll(snap)
  const about = docs.find(d => d.title === 'About us')
  assert.equal(about.converter, 'html')
  assert.deepEqual(about.sections.at(-1).columns.map(c => c.items[0].type), ['richtext', 'image'])
  assert.ok(docs.some(d => d.templateType === 'header' && d.source === 'page-html'))
})

test('htmlToWidgets keeps rich text clean and lifts images and buttons out of paragraphs', () => {
  const widgets = htmlToWidgets('<p class="x" style="color:red">Hello <a href="/a" class="link">there</a></p><p><img src="/i.png" alt="I"></p><p><a class="button" href="/b">Go</a></p><ul><li>One</li></ul>')
  assert.deepEqual(widgets.map(w => w.type), ['richtext', 'image', 'button', 'richtext'])
  assert.equal(widgets[0].content.html, '<p>Hello <a href="/a">there</a></p>')
})

test('slider controls, overlays and empty image modules come through from Divi settings', () => {
  const tokens = diviTokens({ options: {} })
  const [hero, quotes, strip] = normalizeDivi({ content:
    '[et_pb_section fullwidth="on"][et_pb_fullwidth_slider show_arrows="off" show_pagination="off"][et_pb_slide heading="A legacy" use_bg_overlay="on" bg_overlay_color="rgba(116,132,164,0.71)" background_image="https://x.test/h.jpg"]<p>Since 1986</p>[/et_pb_slide][/et_pb_fullwidth_slider][/et_pb_section]'
    + '[et_pb_section fullwidth="on"][et_pb_fullwidth_slider auto="on" auto_speed="4000"][et_pb_slide bg_overlay_color="rgba(116,132,164,0.41)"]<h1>“Great”</h1>[/et_pb_slide][et_pb_slide]<h1>“Kind”</h1>[/et_pb_slide][/et_pb_fullwidth_slider][/et_pb_section]'
    + '[et_pb_section][et_pb_row column_structure="1_3,1_3,1_3"][et_pb_column type="1_3"][et_pb_text background_image="https://x.test/p1.jpg" admin_label="Project 1"][/et_pb_text][/et_pb_column][/et_pb_row][/et_pb_section]',
  }, { tokens, docKey: 'page:1' })
  const [heroSlider] = [...walkWidgets([hero])]
  assert.deepEqual(heroSlider.behavior, { kind: 'carousel', arrows: false, dots: false, autoplay: false, interval: 7000, pauseOnHover: true, loop: true })
  assert.deepEqual(heroSlider.content.slides[0].overlay, { value: 'rgba(116,132,164,0.71)', token: null })
  const [quoteSlider] = [...walkWidgets([quotes])]
  assert.equal(quoteSlider.behavior.autoplay, true)
  assert.equal(quoteSlider.behavior.interval, 4000)
  assert.equal(quoteSlider.behavior.dots, true)
  const [image] = [...walkWidgets([strip])]
  assert.equal(image.type, 'image', 'an empty text module with a background image is an image')
  assert.equal(image.content.image.url, 'https://x.test/p1.jpg')
})

test('Elementor carousel settings and sticky headers come through', () => {
  const [section] = normalizeDocument([{ id: 's1', elType: 'section', settings: { sticky: 'top', sticky_effects_offset: 90 }, elements: [{ id: 'c1', elType: 'column', settings: {}, elements: [
    { id: 'w1', elType: 'widget', widgetType: 'testimonial-carousel', settings: { slides: [{ content: 'Great', name: 'Ann' }], autoplay_speed: 4000, pagination: 'bullets', show_arrows: 'yes', effect: 'fade' } },
  ] }] }], { docKey: 'template:9' })
  assert.deepEqual(section.style.sticky, { position: 'top', effectsOffset: 90 })
  const [widget] = [...walkWidgets([section])]
  assert.equal(widget.type, 'testimonials')
  assert.deepEqual([widget.behavior.arrows, widget.behavior.dots, widget.behavior.interval, widget.behavior.fade], [true, true, 4000, true])
})

test('the analysis lists every behavior: Divi fixed header, sliders, reveals', async () => {
  const snap = await loadSnapshot(diviFixture)
  const { docs } = normalizeAll(snap)
  const behaviors = collectBehaviors(snap, docs)
  assert.ok(behaviors.some(b => b.kind === 'header' && b.sticky && /Divi/.test(b.source)))
})

test('blocks may carry one scoped inline script, never one that waits for DOMContentLoaded', async () => {
  const { assertBlockBasics } = await import('../skills/edge-block-package/scripts/validate-common.mjs')
  const base = { docId: 'x', name: 'X', templateVersion: 2, schema: {}, dataSources: {}, values: {}, Instructions: 'i', aiInstructions: 'a', tags: ['Content'], themes: [], type: ['Page'], previewType: 'light', isOverrideBlock: false, synced: false, version: 1 }
  const withScript = script => ({ ...base, template: `<section data-x></section><script>${script}</script>`, content: `<section data-x></section><script>${script}</script>` })
  assert.doesNotThrow(() => assertBlockBasics(withScript('(() => { const root = document.currentScript.previousElementSibling })()'), 'ok'))
  assert.throws(() => assertBlockBasics(withScript('document.addEventListener("DOMContentLoaded", () => { document.currentScript })'), 'late'), /DOMContentLoaded/)
  assert.throws(() => assertBlockBasics(withScript('document.querySelectorAll("x")'), 'unscoped'), /currentScript/)
})

test('a sticky header pins one cms-nav-main with its own background and no static row height', async () => {
  const { assertBlockBasics } = await import('../skills/edge-block-package/scripts/validate-common.mjs')
  const base = { docId: 'x', name: 'X', templateVersion: 2, schema: {}, dataSources: {}, values: {}, Instructions: 'i', aiInstructions: 'a', tags: ['Navigation'], themes: [], type: ['Page'], previewType: 'light', isOverrideBlock: false, synced: true, version: 1 }
  const header = (main, row) => {
    const t = `<header class="cms-nav-root cms-nav-sticky" data-cms-nav-top-row-class="h-[164px]" data-cms-nav-scrolled-row-class="h-[54px]"><div class="h-[198px]"></div><div class="${main}"><div class="h-[34px]">Top bar</div><div class="${row}"><a class="cms-nav-logo">Logo</a></div></div></header>`
    return { ...base, template: t, content: t }
  }
  assert.doesNotThrow(() => assertBlockBasics(header('cms-nav-main fixed inset-x-0 top-0 bg-surface', 'cms-nav-layout flex'), 'ok'))
  assert.throws(() => assertBlockBasics(header('cms-nav-main fixed inset-x-0 top-0', 'cms-nav-layout flex'), 'transparent'), /own background/)
  assert.throws(() => assertBlockBasics(header('cms-nav-main fixed bg-surface', 'cms-nav-layout flex md:h-[164px]'), 'static'), /height classes off cms-nav-layout/)
})

test('entrance animations become scroll-reveal classes with the right origin', async () => {
  const { fromDivi, fromElementor, revealClasses } = await import('../skills/edge-wordpress-to-site/scripts/reveal.mjs')
  assert.equal(revealClasses(fromDivi({ animation_style: 'slide', animation_direction: 'left', animation_duration: '500ms', animation_intensity_slide: '10%' })), 'sr sr-origin-left sr-dist-40 sr-dur-500')
  assert.match(revealClasses(fromElementor({ _animation: 'fadeInUp' })), /sr-origin-bottom/)
  assert.match(revealClasses(fromElementor({ _animation: 'slideInRight', _animation_delay: 300 })), /sr-origin-right.*sr-delay-300/)
  assert.match(revealClasses(fromDivi({ animation_style: 'zoom' })), /sr-scale-/)
  assert.equal(fromDivi({ animation_style: 'none' }), null)
})

test('galleries keep titles and their lightbox', async () => {
  const { normalizeDivi } = await import('../skills/edge-wordpress-to-site/scripts/divi.mjs')
  const media = new Map([[5, { id: 5, url: 'https://x.test/a.jpg', alt: '', title: 'Great Divide Dental', caption: '' }]])
  const doc = normalizeDivi({ content: '[et_pb_section][et_pb_row][et_pb_column type="4_4"][et_pb_gallery gallery_ids="5"][/et_pb_gallery][/et_pb_column][/et_pb_row][/et_pb_section]' }, { media, tokens: {}, collect: () => {} })
  const gallery = JSON.stringify(doc)
  assert.match(gallery, /Great Divide Dental/)
  assert.match(gallery, /"kind":"lightbox"/)
})

test('carousel arrows and dots must sit inside the carousel root', async () => {
  const { assertBlockBasics } = await import('../skills/edge-block-package/scripts/validate-common.mjs')
  const base = { docId: 'x', name: 'X', templateVersion: 2, schema: {}, dataSources: {}, values: {}, Instructions: 'i', aiInstructions: 'a', tags: ['Content'], themes: [], type: ['Page'], previewType: 'light', isOverrideBlock: false, synced: false, version: 1 }
  const t = inside => `<section><div data-carousel class="overflow-hidden"><div data-carousel-track class="flex"><div class="min-w-0 shrink-0 flex-[0_0_100%]">A</div></div>${inside ? '<button type="button" data-carousel-next>Next</button>' : ''}</div>${inside ? '' : '<button type="button" data-carousel-next>Next</button>'}</section>`
  assert.doesNotThrow(() => assertBlockBasics({ ...base, template: t(true), content: t(true) }, 'ok'))
  assert.throws(() => assertBlockBasics({ ...base, template: t(false), content: t(false) }, 'outside'), /inside its data-carousel/)
})

test('Divi and Elementor widgets keep their design settings', async () => {
  const { diviDesign, parseDiviFont } = await import('../skills/edge-wordpress-to-site/scripts/divi.mjs')
  const { elementorDesign } = await import('../skills/edge-wordpress-to-site/scripts/elementor.mjs')
  assert.deepEqual(parseDiviFont('Montserrat|700|||on'), { family: 'Montserrat', weight: 700, underline: true })
  assert.deepEqual(parseDiviFont('|on|||'), { weight: 700 })
  const blurb = diviDesign({ header_font: '|on|||', header_font_size: '22', header_text_color: '#6f86b3', image_icon_width: '26px', custom_css_blurb_image: 'padding-right: 18px;' })
  assert.equal(blurb.imageWidth, '26px')
  assert.equal(blurb.text.header.size, '22')
  assert.equal(blurb.text.header.color, '#6f86b3')
  assert.equal(blurb.customCss.blurb_image, 'padding-right: 18px;')
  const heading = elementorDesign({ typography_font_size: { size: 27, unit: 'px' }, typography_font_weight: '700', title_color: '#222', width: { size: 60, unit: 'px' } })
  assert.equal(heading.text.text.fontSize, '27px')
  assert.equal(heading.width, '60px')
})

test('the layout comparison finds size, font and missing-image differences', async () => {
  const { compareLayouts } = await import('../skills/edge-wordpress-to-site/scripts/compare-layout.mjs')
  const page = (over = {}) => ({ viewport: 1552, pageHeight: 3000, bands: [], stuckHidden: [], images: [{ src: 'https://old.test/wp-content/uploads/divider.png', file: 'uploads/divider.png', width: 79, height: 18, top: 700, align: 'center' }], texts: [{ text: 'OUR SERVICES', font: 'Montserrat', size: 27, weight: 700, case: 'none', color: 'rgb(46, 48, 102)', top: 680, width: 200, align: 'center' }], ...over })
  const original = page()
  const media = { 'https://old.test/wp-content/uploads/divider.png': { url: 'https://imagedelivery.net/x/job_1/public' } }
  assert.deepEqual(compareLayouts(original, page({ images: [{ ...original.images[0], src: 'https://imagedelivery.net/x/job_1/public' }] }), { media }), [])
  const worse = compareLayouts(original, page({ images: [], texts: [{ ...original.texts[0], size: 22, font: 'Open Sans' }], stuckHidden: [{ tag: 'svg', className: 'sr', width: 80, height: 80, top: 2400 }] }), { media })
  const kinds = worse.map(issue => issue.kind)
  for (const kind of ['image-missing', 'text-size', 'text-font', 'reveal-stuck']) assert.ok(kinds.includes(kind), kind)
})

test('scroll-reveal classes are refused on SVG', async () => {
  const { assertBlockBasics } = await import('../skills/edge-block-package/scripts/validate-common.mjs')
  const base = { docId: 'x', name: 'X', templateVersion: 2, schema: {}, dataSources: {}, values: {}, Instructions: 'i', aiInstructions: 'a', tags: ['Content'], themes: [], type: ['Page'], previewType: 'light', isOverrideBlock: false, synced: false, version: 1 }
  const t = el => `<section>${el}</section>`
  assert.doesNotThrow(() => assertBlockBasics({ ...base, template: t('<div class="sr sr-origin-bottom"><svg class="h-8 w-8"></svg></div>'), content: t('<div class="sr sr-origin-bottom"><svg class="h-8 w-8"></svg></div>') }, 'ok'))
  assert.throws(() => assertBlockBasics({ ...base, template: t('<svg class="sr sr-origin-bottom h-8"></svg>'), content: t('<svg class="sr sr-origin-bottom h-8"></svg>') }, 'svg'), /never reveal/)
})

test('block scripts that swap an image also change its srcset', async () => {
  const { assertBlockBasics } = await import('../skills/edge-block-package/scripts/validate-common.mjs')
  const base = { docId: 'x', name: 'X', templateVersion: 2, schema: {}, dataSources: {}, values: {}, Instructions: 'i', aiInstructions: 'a', tags: ['Content'], themes: [], type: ['Page'], previewType: 'light', isOverrideBlock: false, synced: false, version: 1 }
  const withScript = script => ({ ...base, template: `<section data-x><img src="a.png" alt=""></section><script>${script}</script>`, content: `<section data-x><img src="a.png" alt=""></section><script>${script}</script>` })
  assert.throws(() => assertBlockBasics(withScript('(() => { const r = document.currentScript.previousElementSibling; r.querySelector("img").setAttribute("src", "b.png") })()'), 'src-only'), /srcset/)
  assert.doesNotThrow(() => assertBlockBasics(withScript('(() => { const r = document.currentScript.previousElementSibling; const i = r.querySelector("img"); i.setAttribute("srcset", ""); i.setAttribute("src", "b.png") })()'), 'ok'))
})

test('block-level conditions inside a loop are refused', async () => {
  const { assertBlockBasics } = await import('../skills/edge-block-package/scripts/validate-common.mjs')
  const base = { docId: 'x', name: 'X', templateVersion: 2, schema: {}, dataSources: {}, values: {}, Instructions: 'i', aiInstructions: 'a', tags: ['Content'], themes: [], type: ['Page'], previewType: 'light', isOverrideBlock: false, synced: false, version: 1 }
  const t = body => ({ ...base, template: `<section>${body}</section>`, content: `<section>${body}</section>` })
  assert.throws(() => assertBlockBasics(t('{{#for s in slides}}<div class="{{{#if {"cond":"item.fit == \'logo\'"} }}}a{{{/if}}}">{{ s.x }}</div>{{/for}}'), 'inside'), /loop entry/)
  assert.doesNotThrow(() => assertBlockBasics(t('<div class="{{{#if {"cond":"item.fit == \'logo\'"} }}}a{{{/if}}}">{{#for s in slides}}<p>{{ s.x }}</p>{{/for}}</div>'), 'outside'))
  assert.doesNotThrow(() => assertBlockBasics(t('{{#for item in items}}{{{#if {"cond":"item.x"} }}}<p>x</p>{{{/if}}}{{/for}}'), 'loop var named item'))
})
