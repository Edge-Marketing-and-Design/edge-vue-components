#!/usr/bin/env node
// Builds a snapshot from a site's public pages, for any site where the Edge
// CMS Export plugin can't be installed (any CMS, or none). The files match
// snapshot.mjs's, so analyze.mjs and the rest of the skill work the same:
// pages and posts come from the HTML (html.mjs), menus from the header and
// footer navigation, media from the images the pages show.
//
//   node crawl.mjs --url https://example.com --out importfiles/<site>/wordpress [--limit 300]
//
// Only for sites the person controls or has permission to copy.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { fetchPage, pool, safeName } from './fetch.mjs'
import { classes, find, findAll, parseHtml, pageMeta, textContent } from './html.mjs'

const ASSET = /\.(png|jpe?g|gif|webp|svg|avif|ico|pdf|zip|docx?|xlsx?|pptx?|mp4|mov|mp3|css|js|xml|json|txt|woff2?|ttf|eot)(\?|$)/i
const SKIP_PATH = /\/(wp-json|wp-admin|wp-login|feed|xmlrpc|cart|checkout|my-account|login|logout|cdn-cgi)(\/|$)|\/(tag|author|category)\/|\/page\/\d+\/?$/i

export function normalizeUrl(href, base) {
  try {
    const url = new URL(href, base)
    url.hash = ''
    if (url.search && !/^\?(p|page_id)=\d+$/.test(url.search)) url.search = ''
    return url.href
  }
  catch {
    return null
  }
}

export const sameSite = (url, home) => {
  try {
    return new URL(url).host.replace(/^www\./, '') === new URL(home).host.replace(/^www\./, '')
  }
  catch {
    return false
  }
}

export function sitemapLocations(xml) {
  return [...String(xml || '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => m[1].replace(/&amp;/g, '&'))
}

async function discover(home, { limit, fetchImpl, log }) {
  const found = new Set()
  const robots = await fetchPage(new URL('/robots.txt', home).href, { fetchImpl })
  const sitemaps = [...String(robots.body || '').matchAll(/^sitemap:\s*(\S+)/gim)].map(m => m[1])
  sitemaps.push(...['/wp-sitemap.xml', '/sitemap_index.xml', '/sitemap.xml', '/page-sitemap.xml', '/post-sitemap.xml'].map(p => new URL(p, home).href))
  const seenMaps = new Set()
  for (let i = 0; i < sitemaps.length && seenMaps.size < 30 && found.size < limit; i++) {
    const url = sitemaps[i]
    if (seenMaps.has(url)) continue
    seenMaps.add(url)
    const map = await fetchPage(url, { fetchImpl })
    if (map.status !== 200 || !/<(urlset|sitemapindex)/i.test(map.body)) continue
    for (const loc of sitemapLocations(map.body)) {
      if (/\.xml(\?|$)/i.test(loc)) sitemaps.push(loc)
      else if (sameSite(loc, home) && !ASSET.test(loc) && !SKIP_PATH.test(new URL(loc).pathname)) found.add(normalizeUrl(loc, home))
    }
  }
  log(`sitemaps: ${found.size} pages`)
  return [...found].slice(0, limit)
}

function linksOf(html, base, home) {
  return findAll(parseHtml(html), n => n.tag === 'a' && n.attrs.href).map(a => normalizeUrl(a.attrs.href, base)).filter(url => url && sameSite(url, home) && !ASSET.test(url) && !SKIP_PATH.test(new URL(url).pathname) && /^https?:/.test(url))
}

const BUILDER_MARKERS = [['elementor', /elementor-element|elementor-section/], ['divi', /et_pb_section|et_pb_module/], ['wpbakery', /vc_row|wpb_wrapper/], ['beaver', /fl-builder-content|fl-row/], ['oxygen', /ct-section|oxy-/], ['bricks', /brxe-/], ['gutenberg', /wp-block-/], ['avada', /fusion-builder/], ['squarespace', /sqs-block|squarespace/], ['wix', /wix-|_wixCssImports/], ['webflow', /w-container|webflow/]]

function navLinks(root, test, home) {
  const nav = find(root, test)
  if (!nav) return []
  const links = []
  const visit = (node, parent) => {
    for (const child of node.children || []) {
      if (child.tag === 'li') {
        const a = (child.children || []).find(c => c.tag === 'a') || find(child, n => n.tag === 'a')
        if (!a) continue
        const item = { id: links.length + 1, parent, order: links.length, title: textContent(a).replace(/\s+/g, ' ').trim(), url: normalizeUrl(a.attrs.href, home) || a.attrs.href, kind: sameSite(normalizeUrl(a.attrs.href, home) || '', home) ? 'page' : 'custom', object: null, objectId: 0, target: a.attrs.target || '', classes: [] }
        links.push(item)
        for (const sub of child.children.filter(c => c.tag === 'ul' || c.tag === 'ol')) visit(sub, item.id)
      }
      else if (child.tag !== '#text') visit(child, parent)
    }
  }
  visit(nav, 0)
  if (!links.length) for (const a of findAll(nav, n => n.tag === 'a' && n.attrs.href)) links.push({ id: links.length + 1, parent: 0, order: links.length, title: textContent(a).replace(/\s+/g, ' ').trim(), url: normalizeUrl(a.attrs.href, home) || a.attrs.href, kind: 'custom', object: null, objectId: 0, target: '', classes: [] })
  return links.filter(link => link.title)
}

export async function crawl({ url, out, limit = 300, concurrency = 3, fetchImpl, log = console.error }) {
  const homeResponse = await fetchPage(url, { fetchImpl })
  if (homeResponse.status !== 200) throw new Error(`${url} answered HTTP ${homeResponse.status || homeResponse.error}`)
  const home = homeResponse.finalUrl
  let urls = await discover(home, { limit, fetchImpl, log })
  if (!urls.includes(normalizeUrl(home, home))) urls.unshift(normalizeUrl(home, home))
  const pages = new Map()
  if (urls.length < 2) {
    // No sitemap: follow links from the home page, breadth first.
    const queue = [normalizeUrl(home, home)]
    const seen = new Set(queue)
    pages.set(queue[0], homeResponse)
    while (queue.length && pages.size < limit) {
      const batch = queue.splice(0, concurrency)
      await pool(batch, concurrency, async target => {
        const page = pages.get(target) || await fetchPage(target, { fetchImpl })
        pages.set(target, page)
        if (page.status === 200 && /html/i.test(page.type))
          for (const link of linksOf(page.body, page.finalUrl, home)) if (!seen.has(link) && seen.size < limit) {
            seen.add(link)
            queue.push(link)
          }
      })
    }
    urls = [...pages.keys()]
  }
  await pool(urls.filter(u => !pages.has(u)), concurrency, async target => {
    pages.set(target, await fetchPage(target, { fetchImpl }))
    log(`${pages.get(target).status} ${target}`)
  })

  await mkdir(path.join(out, 'items'), { recursive: true })
  await mkdir(path.join(out, 'pages'), { recursive: true })
  const items = { page: [], post: [] }
  const index = {}
  const builders = {}
  let id = 0
  const homeMeta = pageMeta(homeResponse.body)
  const seenFinal = new Set()
  for (const target of urls) {
    const page = pages.get(target)
    if (!page || page.status !== 200 || !/html/i.test(page.type)) continue
    const final = normalizeUrl(page.finalUrl, home)
    if (seenFinal.has(final)) continue
    seenFinal.add(final)
    const meta = pageMeta(page.body)
    const pathName = new URL(page.finalUrl).pathname
    const isPost = meta.ogType === 'article' || /\/\d{4}\/\d{2}\//.test(pathName) || Boolean(meta.published && pathName.split('/').filter(Boolean).length > 1)
    const type = pathName === new URL(home).pathname || pathName === '/' ? 'page' : isPost ? 'post' : 'page'
    id++
    const key = `${type}:${id}`
    const file = `${safeName(key)}.html`
    await writeFile(path.join(out, 'pages', file), page.body)
    index[key] = { url: target, finalUrl: page.finalUrl, status: page.status, file }
    for (const [name, marker] of BUILDER_MARKERS) if (marker.test(page.body)) {
      builders[name] = (builders[name] || 0) + 1
      break
    }
    const siteName = meta.siteName || homeMeta.siteName || ''
    const isHome = pathName === '/' || pathName === new URL(home).pathname
    const title = isHome ? 'Home' : meta.h1 || (meta.title || '').replace(new RegExp(`\\s*[|–—-]\\s*${siteName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`), '').trim() || pathName
    const slug = pathName.split('/').filter(Boolean).at(-1) || 'home'
    items[type].push({ id, type, slug, title, link: page.finalUrl, path: pathName, parent: null, menuOrder: 0, date: meta.published, modified: meta.modified, author: null, excerpt: meta.description || '', pageTemplate: null, featuredImage: meta.ogImage ? { id: null, url: new URL(meta.ogImage, page.finalUrl).href, alt: '' } : null, terms: {}, contentRaw: '', meta: null, acf: null, seo: { plugin: null, title: meta.title, description: meta.description, canonical: meta.canonical, noindex: meta.noindex, ogImage: meta.ogImage }, elementor: null, divi: null, blocks: null, builder: 'html', language: meta.language, restricted: false, product: null })
  }
  // Parents from paths: /services/cleanings/ under /services/.
  for (const item of items.page) {
    const parentPath = item.path.replace(/[^/]+\/?$/, '')
    const parent = items.page.find(other => other !== item && other.path === parentPath && parentPath !== '/')
    if (parent) item.parent = parent.id
  }
  const root = parseHtml(homeResponse.body)
  const header = n => n.tag === 'header' || n.attrs?.role === 'banner' || /site-header|main-header|masthead/.test(n.attrs?.id || '') || classes(n).some(c => /^(site-header|header)$/.test(c))
  const footer = n => n.tag === 'footer' || n.attrs?.role === 'contentinfo'
  const homeItem = items.page.find(item => item.path === new URL(home).pathname || item.path === '/')
  const site = {
    format: 'crawl',
    plugin: null,
    exportedAt: new Date().toISOString(),
    name: homeMeta.siteName || (homeMeta.title || '').split(/\s[|–—-]\s/).at(-1) || new URL(home).host,
    description: homeMeta.description || '',
    url: new URL('/', home).href,
    language: homeMeta.language,
    wordpress: /wordpress/i.test(homeMeta.generator || '') ? homeMeta.generator : null,
    theme: null,
    frontPage: homeItem?.id || null,
    postsPage: null,
    logo: null,
    siteIcon: homeMeta.icon ? { id: null, url: new URL(homeMeta.icon, home).href, alt: '' } : null,
    postTypes: [{ name: 'page', label: 'Pages', singular: 'Page', builtin: true, hierarchical: true, published: items.page.length }, { name: 'post', label: 'Posts', singular: 'Post', builtin: true, hierarchical: false, published: items.post.length }],
    taxonomies: [],
    acfFieldGroups: null,
    menus: [{ id: 1, name: 'Header', slug: 'header', locations: ['primary'], items: navLinks(root, n => header(n) && find(n, m => m.tag === 'a'), home) }, { id: 2, name: 'Footer', slug: 'footer', locations: ['footer'], items: navLinks(root, footer, home) }].filter(menu => menu.items.length),
    elementor: null,
    divi: null,
    seoPlugin: null,
    permalinkStructure: null,
  }
  const compat = { source: 'crawl', builders, widgets: {}, diviModules: {}, shortcodes: {}, features: [], addonPacks: [], formPlugins: [], acf: null, customPostTypes: [], comments: { approved: 0, open: false }, counts: { page: items.page.length, post: items.post.length }, media: 0, activePlugins: [] }
  const write = (file, data) => writeFile(path.join(out, file), `${JSON.stringify(data, null, 2)}\n`)
  await write('site.json', site)
  await write('compat.json', compat)
  await write('templates.json', { items: [] })
  await write('media.json', [])
  for (const [type, list] of Object.entries(items)) await write(path.join('items', `${type}.json`), list)
  await write(path.join('pages', 'index.json'), index)
  const manifest = { site: site.url, source: 'crawl', keyId: null, fetchedAt: new Date().toISOString(), since: null, format: 'crawl', plugin: null, counts: { page: { total: items.page.length, fetched: items.page.length }, post: { total: items.post.length, fetched: items.post.length } }, media: 0, templates: 0, builders }
  await write('snapshot.json', manifest)
  return manifest
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : null
  }
  if (!arg('--url') || !arg('--out')) {
    console.error('Usage: crawl.mjs --url <https://site> --out <snapshot folder> [--limit 300] [--concurrency 3]')
    process.exit(1)
  }
  try {
    console.log(JSON.stringify(await crawl({ url: arg('--url'), out: arg('--out'), limit: Number(arg('--limit')) || 300, concurrency: Number(arg('--concurrency')) || 3 }), null, 2))
  }
  catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
