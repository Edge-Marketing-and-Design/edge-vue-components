#!/usr/bin/env node
// The import ledger (<import folder>/ledger.json): what each WordPress thing
// became in the Hub. The skill writes it after every successful run, so a
// stopped import resumes where it left off and a --since re-sync updates the
// same pages, posts and images instead of creating new ones.
//
//   {
//     "site": "https://old.example/", "orgId": "...", "siteId": "...",
//     "media":  { "<old url>": { "wpId": 12, "fileId": "...", "url": "<Hub url>" } },
//     "blocks": { "p01": { "blockId": "...", "name": "rb-image-text" } },
//     "pages":  { "<wp id>": { "pageId": "...", "slug": "about", "path": "/about" } },
//     "posts":  { "<wp id>": { "postId": "...", "slug": "...", "type": "post" } },
//     "postTypes": { "<wp post type>": { "pageId": "...", "slug": "team" } },
//     "terms": { "<taxonomy>:<slug>": "<CMS tag>" }
//   }
//
//   node ledger.mjs --ledger <file> --urls <analysis/urls.json> --redirects <out.csv>
//     writes the old path -> new path list for launch (only paths that change)
//   node ledger.mjs --ledger <file> --status
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const EMPTY_LEDGER = Object.freeze({ media: {}, blocks: {}, pages: {}, posts: {}, postTypes: {}, terms: {} })

export async function loadLedger(file) {
  const data = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'))
  return { ...structuredClone(EMPTY_LEDGER), ...data }
}

export async function saveLedger(file, ledger) {
  await writeFile(file, `${JSON.stringify(ledger, null, 2)}\n`)
}

// Map(old image URL -> Hub URL), including resized-copy aliases recorded
// in analysis/media.json.
export function mediaMap(ledger, media = []) {
  const map = new Map()
  for (const [url, entry] of Object.entries(ledger.media)) if (entry?.url) map.set(url, entry.url)
  for (const item of media) {
    const hub = map.get(item.url)
    if (hub) for (const alias of item.aliases || []) map.set(alias, hub)
  }
  return map
}

const normalize = path => {
  if (!path) return '/'
  const clean = path.replace(/[?#].*$/, '')
  return clean === '/' ? '/' : `/${clean.replace(/^\/+|\/+$/g, '')}`
}

// Map(old path -> new path) for every imported page, post and entry.
// postPath(slug, type, entry) gives a post's new path; the default is the
// site's post route, /<posts page slug>/<slug> for posts and
// /<type page slug>/<slug> for custom post type entries.
export function linkMap(ledger, urls, { postsBase = 'blog' } = {}) {
  const map = new Map()
  for (const url of urls) {
    let target = null
    if (url.type === 'page' && ledger.pages[url.id]) target = ledger.pages[url.id].path || `/${ledger.pages[url.id].slug}`
    else if (ledger.posts[url.id]) {
      const post = ledger.posts[url.id]
      const base = url.type === 'post' ? postsBase : ledger.postTypes[url.type]?.slug
      target = post.path || (base ? `/${base}/${post.slug}` : null)
    }
    else if (url.type.startsWith('term:') && postsBase) target = `/${postsBase}`
    if (target) map.set(url.path, normalize(target))
  }
  return map
}

// Old paths whose new path differs: what a person adds as 301 redirects.
export function redirects(ledger, urls, options) {
  const out = []
  for (const [from, to] of linkMap(ledger, urls, options)) if (normalize(from) !== to) out.push({ from, to })
  return out.sort((a, b) => a.from.localeCompare(b.from))
}

export function status(ledger, { patterns = [], media = [], urls = [] } = {}) {
  const items = urls.filter(url => !url.type.startsWith('term:'))
  return {
    media: `${Object.keys(ledger.media).length}/${media.length}`,
    blocks: `${Object.keys(ledger.blocks).length}/${patterns.length}`,
    pages: `${Object.keys(ledger.pages).length}/${items.filter(u => u.type === 'page').length}`,
    posts: `${Object.keys(ledger.posts).length}/${items.filter(u => u.type !== 'page').length}`,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const index = process.argv.indexOf(name)
    return index >= 0 ? process.argv[index + 1] : null
  }
  try {
    const ledger = await loadLedger(arg('--ledger'))
    const urls = arg('--urls') ? JSON.parse(await readFile(arg('--urls'), 'utf8')) : []
    if (arg('--redirects')) {
      const list = redirects(ledger, urls, { postsBase: arg('--posts-base') || 'blog' })
      await writeFile(arg('--redirects'), `from,to\n${list.map(r => `${r.from},${r.to}`).join('\n')}\n`)
      console.log(`${list.length} redirects written to ${arg('--redirects')}`)
    }
    else {
      console.log(JSON.stringify(status(ledger, { urls }), null, 2))
    }
  }
  catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
