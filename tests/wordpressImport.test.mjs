// The edge-wordpress-to-site scripts: import codes, the export client, the
// converters (Elementor, Divi 4/5, block editor, HTML, fallbacks), the crawl,
// the analysis, content rewriting and the ledger. fixtures/wordpress-snapshot
// (Elementor) and fixtures/wordpress-divi-snapshot (Divi 4/5, block editor,
// WPBakery-style, classic) are real exports of the seeded Playground sites in
// edge-wp-export dev/playground, mostly without rendered HTML.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildScope, buildUrls, collectMedia, groupPatterns, loadSnapshot, normalizeAll } from '../skills/edge-wordpress-to-site/scripts/analyze.mjs'
import { blurb, originalUploadUrl, rewriteHtml, sitePath } from '../skills/edge-wordpress-to-site/scripts/content.mjs'
import { kitTokens, normalizeDocument, signature, unwrap, walkWidgets } from '../skills/edge-wordpress-to-site/scripts/elementor.mjs'
import { linkMap, mediaMap, redirects } from '../skills/edge-wordpress-to-site/scripts/ledger.mjs'
import { mergeItems, snapshot, typesToFetch } from '../skills/edge-wordpress-to-site/scripts/snapshot.mjs'
import { createClient, endpointUrl, loadImportCode, parseImportCode } from '../skills/edge-wordpress-to-site/scripts/wp-client.mjs'

const fixture = fileURLToPath(new URL('./fixtures/wordpress-snapshot', import.meta.url))
const SECRET = 'A'.repeat(40)
const code = header => `edgewp1.${Buffer.from(JSON.stringify(header)).toString('base64url')}.${SECRET}`
const HEADER = { v: 1, site: 'https://old.example/', rest: 'https://old.example/wp-json/edge-export/v1/', id: 'abc123' }

test('an import code parses into the site, REST root and credential', () => {
  const parsed = parseImportCode(` ${code(HEADER)}\n`)
  assert.equal(parsed.site, 'https://old.example/')
  assert.equal(parsed.keyId, 'abc123')
  assert.equal(parsed.credential, `abc123.${SECRET}`)
  assert.throws(() => parseImportCode('cmsac.something'), /Not an Edge import code/)
  assert.throws(() => parseImportCode(code({ v: 1, id: 'x' })), /names no site/)
})

test('the code file must exist and be private, and errors never show the secret', async () => {
  const stat = mode => async () => ({ mode })
  await assert.rejects(loadImportCode('~/missing', { statImpl: async () => null }), /No import code at ~\/missing/)
  if (process.platform !== 'win32')
    await assert.rejects(loadImportCode('/x', { statImpl: stat(0o100644), readFileImpl: async () => code(HEADER) }), /chmod 600/)
  const loaded = await loadImportCode('/x', { statImpl: stat(0o100600), readFileImpl: async () => code(HEADER) })
  assert.equal(loaded.keyId, 'abc123')
})

test('endpoint URLs work with and without pretty permalinks', () => {
  assert.equal(endpointUrl('https://a.test/wp-json/edge-export/v1/', 'items', { type: 'page', page: 2, html: true, since: undefined }).href, 'https://a.test/wp-json/edge-export/v1/items?type=page&page=2&html=1')
  assert.equal(endpointUrl('https://a.test/?rest_route=/edge-export/v1/', 'compat').href, 'https://a.test/?rest_route=%2Fedge-export%2Fv1%2Fcompat')
})

test('the client sends the credential header, retries server errors, and reports refusals without the secret', async () => {
  const calls = []
  let failures = 1
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), key: init.headers['X-Edge-Export-Key'] })
    if (String(url).includes('compat') && failures-- > 0) return { ok: false, status: 503, text: async () => '{}' }
    if (String(url).includes('items')) return { ok: false, status: 401, text: async () => JSON.stringify({ code: 'edge_export_expired', message: 'The import code has expired.' }) }
    return { ok: true, status: 200, text: async () => '{"ok":true}' }
  }
  const client = createClient(parseImportCode(code(HEADER)), { fetchImpl, retries: 2 })
  assert.deepEqual(await client.get('compat'), { ok: true })
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.key === `abc123.${SECRET}`))
  const error = await client.get('items', { type: 'page' }).catch(e => e)
  assert.match(error.message, /HTTP 401, edge_export_expired/)
  assert.ok(!error.message.includes(SECRET))
})

test('the snapshot pages through every route and a --since re-sync replaces items by id', async () => {
  const site = { format: 1, plugin: '0.1.0', postTypes: [{ name: 'page', published: 3 }, { name: 'post', published: 0 }] }
  const pages = { 1: [{ id: 1 }, { id: 2 }], 2: [{ id: 3 }] }
  const client = {
    site: 'https://old.example/',
    keyId: 'abc123',
    get: async route => ({ compat: {}, site, templates: { items: [] } })[route],
    getAll: async (route, params) => (route === 'media' ? [{ id: 9 }] : params.since ? [{ id: 2, title: 'new' }] : [...pages[1], ...pages[2]]),
  }
  const out = await mkdtemp(path.join(os.tmpdir(), 'wp-snapshot-'))
  const first = await snapshot({ client, out, log: () => {} })
  assert.deepEqual(first.counts, { page: { total: 3, fetched: 3 } })
  const second = await snapshot({ client, out, since: '2026-11-01T00:00:00Z', log: () => {} })
  assert.deepEqual(second.counts.page, { total: 3, fetched: 1 })
  assert.equal(second.history.length, 1)
  const items = JSON.parse(await readFile(path.join(out, 'items/page.json'), 'utf8'))
  assert.deepEqual(items.map(i => i.title || i.id), [1, 'new', 3])
  assert.deepEqual(typesToFetch(site), ['page'])
  assert.deepEqual(mergeItems([{ id: 2, a: 1 }], [{ id: 1 }]).map(i => i.id), [1, 2])
})

test('kit globals resolve to colors with their token, and responsive settings fold per device', () => {
  const tokens = kitTokens({ system_colors: [{ _id: 'primary', title: 'Primary', color: '#123456' }], system_typography: [{ _id: 'primary', title: 'Primary', typography_font_family: 'Lora' }], viewport_mobile: 600 })
  const [section] = normalizeDocument([{ id: 's1', elType: 'section', settings: { padding: { unit: 'px', top: '80', right: '', bottom: '80', left: '', isLinked: false }, padding_mobile: { unit: 'px', top: '20', bottom: '20' } }, elements: [{ id: 'c1', elType: 'column', settings: { _column_size: 100 }, elements: [
    { id: 'w1', elType: 'widget', widgetType: 'heading', settings: { title: 'Hi', header_size: 'h1', __globals__: { title_color: 'globals/colors?id=primary', typography_typography: 'globals/typography?id=primary' } } },
  ] }] }], { tokens })
  const heading = section.columns[0].items[0]
  assert.deepEqual(heading.style.color, { value: '#123456', token: 'primary' })
  assert.equal(heading.style.typography.fontToken, 'primary')
  assert.deepEqual(Object.keys(section.style.padding), ['desktop', 'mobile'])
  assert.equal(tokens.breakpoints.mobile, 600)
})

test('containers become sections with columns; unknown widgets are kept and flagged; images are collected', () => {
  const refs = []
  const sections = normalizeDocument([
    { id: 'k1', elType: 'container', settings: { flex_direction: 'row' }, elements: [
      { id: 'k2', elType: 'container', settings: { width: { unit: '%', size: 40 } }, elements: [{ id: 'w1', elType: 'widget', widgetType: 'image', settings: { image: { id: 5, url: 'https://old.example/a.jpg', alt: 'A' } } }] },
      { id: 'k3', elType: 'container', settings: {}, elements: [{ id: 'w2', elType: 'widget', widgetType: 'eael-fancy', settings: { photo: { id: 6, url: 'https://old.example/b.png' } } }] },
    ] },
    { id: 'k4', elType: 'e-div-block', settings: {}, elements: [{ id: 'w3', elType: 'widget', widgetType: 'e-heading', settings: { title: { $$type: 'string', value: 'Atomic' }, tag: { $$type: 'string', value: 'h2' } } }] },
  ], { docKey: 'page:1', collect: (ref, where) => refs.push({ url: ref.url, where }) })
  assert.equal(sections[0].columns.length, 2)
  assert.equal(sections[0].columns[0].size, 40)
  const [image, unknown] = [...walkWidgets(sections)]
  assert.equal(image.content.image.wpId, 5)
  assert.equal(unknown.type, 'custom', 'converted later by fallback.mjs')
  assert.equal(unknown.origin, 'eael-fancy')
  assert.deepEqual(refs.map(r => r.url), ['https://old.example/a.jpg', 'https://old.example/b.png'])
  assert.ok(refs[0].where.startsWith('page:1/k1/k2'))
  assert.equal([...walkWidgets([sections[1]])][0].content.text, 'Atomic')
  assert.equal(unwrap({ $$type: 'link', value: { destination: { $$type: 'url', value: '/x' } } }).destination, '/x')
  assert.equal(signature(sections[0]), 'cols2:[image]|[custom]')
})

test('the fixture site analyzes into scope, patterns, media and URLs', async () => {
  const snap = await loadSnapshot(fixture)
  const { tokens, docs, refs } = normalizeAll(snap)
  assert.equal(tokens.colors.primary.color, '#1E3A5F')
  assert.ok(docs.some(d => d.kind === 'template' && d.templateType === 'header'))

  const scope = buildScope(snap, docs)
  assert.equal(scope.status, 'ready', 'nothing stops an import')
  assert.deepEqual(scope.features.map(f => [f.name, Boolean(f.plan)]), [['The Events Calendar', true]])
  assert.ok(scope.convertedViaFallback.some(w => w.origin === 'ha-card'), 'the unknown widget was converted from its settings')
  assert.ok(![...docs.flatMap(d => [...walkWidgets(d.sections)])].some(w => w.type === 'custom' || w.converted === false), 'every widget converted')
  assert.deepEqual(scope.customPostTypes.map(t => t.name), ['team_member'])
  assert.ok(scope.notes.some(n => /comments/.test(n)))

  const patterns = groupPatterns(docs)
  assert.equal(patterns[0].signature, 'cols2:[image]|[heading,richtext]')
  assert.equal(patterns[0].count, 3)
  assert.deepEqual([...new Set(patterns[0].occurrences.map(o => o.title))].sort(), ['About', 'Cleanings', 'Home'])
  assert.ok(patterns.every(p => !p.occurrences.some(o => o.doc.startsWith('template:') && docs.find(d => d.key === o.doc)?.templateType === 'header')))

  const media = collectMedia(snap, refs)
  const hero = media.find(m => m.url.endsWith('hero-office.png'))
  assert.equal(hero.alt, 'Alt text for hero-office')
  assert.ok(hero.usedIn.length >= 2, 'background and carousel')
  assert.ok(media.find(m => m.usedIn.includes('site:logo')))

  const urls = buildUrls(snap)
  assert.ok(urls.find(u => u.path === '/services/cleanings/' && u.type === 'page'))
  assert.ok(urls.find(u => u.type === 'term:category' && u.slug === 'oral-health'))
})

test('rich text loses WordPress markup and its links and images move to the new site', () => {
  const html = '<!-- wp:paragraph --><p class="has-text-color wp-block-x keep">See <a href="https://old.example/about/">about</a>, <a href="https://old.example/gone">gone</a> and <a href="https://other.example/">out</a>.</p><!-- /wp:paragraph -->\n<img class="wp-image-5 size-large" src="https://old.example/wp-content/uploads/a-1024x683.jpg" srcset="x 1x" alt="A"><img src="https://old.example/missing.jpg">'
  const result = rewriteHtml(html, { siteUrl: 'https://old.example/', media: new Map([['https://old.example/wp-content/uploads/a.jpg', 'https://imagedelivery.net/h/a/public']]), links: new Map([['/about/', '/about']]) })
  assert.equal(result.html, '<p class="keep">See <a href="/about">about</a>, <a href="/gone/">gone</a> and <a href="https://other.example/">out</a>.</p>\n<img src="https://imagedelivery.net/h/a/public" alt="A"><img src="https://old.example/missing.jpg">')
  assert.deepEqual(result.missingLinks, ['/gone/'])
  assert.deepEqual(result.missingMedia, ['https://old.example/missing.jpg'])
  assert.equal(originalUploadUrl('https://x/a-300x200.webp?v=1'), 'https://x/a.webp')
  assert.equal(sitePath('https://other.example/a', 'https://old.example/'), null)
  assert.ok(blurb('', `<p>${'word '.repeat(80)}</p>`).length <= 250)
})

test('the ledger maps media aliases and links, and lists redirects only for paths that change', () => {
  const ledger = {
    media: { 'https://old.example/a.jpg': { url: 'https://hub/a' } },
    pages: { 1: { slug: 'about', path: '/about' }, 2: { slug: 'cleanings', path: '/cleanings' } },
    posts: { 3: { slug: 'tip-1' }, 4: { slug: 'ana' } },
    postTypes: { team_member: { slug: 'team' } },
    blocks: {},
    terms: {},
  }
  const urls = [
    { path: '/about/', type: 'page', id: 1 },
    { path: '/services/cleanings/', type: 'page', id: 2 },
    { path: '/tip-1/', type: 'post', id: 3 },
    { path: '/team/ana/', type: 'team_member', id: 4 },
    { path: '/category/news/', type: 'term:category', id: 9 },
  ]
  assert.equal(mediaMap(ledger, [{ url: 'https://old.example/a.jpg', aliases: ['https://old.example/a-300x200.jpg'] }]).get('https://old.example/a-300x200.jpg'), 'https://hub/a')
  assert.equal(linkMap(ledger, urls).get('/tip-1/'), '/blog/tip-1')
  assert.deepEqual(redirects(ledger, urls), [
    { from: '/category/news/', to: '/blog' },
    { from: '/services/cleanings/', to: '/cleanings' },
    { from: '/tip-1/', to: '/blog/tip-1' },
  ])
})
