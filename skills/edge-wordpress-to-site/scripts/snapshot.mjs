#!/usr/bin/env node
// Downloads a WordPress site's export (Edge CMS Export plugin) into a local
// snapshot folder. Read-only on both sides: it never writes to WordPress or
// the Hub.
//
//   node snapshot.mjs --code-file ~/.config/edge-wp-import/<site> --out importfiles/<site>/wordpress
//   node snapshot.mjs ... --since 2026-11-20T00:00:00Z   (re-sync items changed after a date)
//   node snapshot.mjs ... --types page,post --no-html
//
// Writes site.json, compat.json, templates.json, media.json,
// items/<post type>.json and snapshot.json (what was fetched, when, counts).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createClient, loadImportCode } from './wp-client.mjs'

export function parseArgs(argv) {
  const args = { html: true, perPage: 20 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => argv[++i]
    if (arg === '--code-file') args.codeFile = next()
    else if (arg === '--out') args.out = next()
    else if (arg === '--since') args.since = next()
    else if (arg === '--types') args.types = next().split(',').map(s => s.trim()).filter(Boolean)
    else if (arg === '--no-html') args.html = false
    else if (arg === '--per-page') args.perPage = Number(next())
    else throw new Error(`Unknown argument ${arg}`)
  }
  if (!args.codeFile || !args.out) throw new Error('Usage: snapshot.mjs --code-file <file> --out <folder> [--since <ISO date>] [--types a,b] [--no-html]')
  return args
}

const writeJson = (file, data) => writeFile(file, `${JSON.stringify(data, null, 2)}\n`)
const readJson = async file => JSON.parse(await readFile(file, 'utf8'))

// Post types worth fetching: published content of public types.
export function typesToFetch(site, only) {
  const types = (site.postTypes || []).filter(type => type.published > 0).map(type => type.name)
  return only ? types.filter(type => only.includes(type)) : types
}

// Replaces items by id (a --since re-sync), keeping the rest.
export function mergeItems(existing, fresh) {
  const byId = new Map(existing.map(item => [item.id, item]))
  for (const item of fresh) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

export async function snapshot({ client, out, since, types: only, html = true, perPage = 20, log = console.error }) {
  await mkdir(path.join(out, 'items'), { recursive: true })
  log(`Reading ${client.site} (key ${client.keyId})`)
  const compat = await client.get('compat')
  await writeJson(path.join(out, 'compat.json'), compat)
  const site = await client.get('site')
  await writeJson(path.join(out, 'site.json'), site)
  const templates = await client.get('templates')
  await writeJson(path.join(out, 'templates.json'), templates)
  const media = await client.getAll('media', {}, { perPage: 100 })
  await writeJson(path.join(out, 'media.json'), media)
  log(`media: ${media.length}`)

  const counts = {}
  for (const type of typesToFetch(site, only)) {
    const file = path.join(out, 'items', `${type}.json`)
    const fresh = await client.getAll('items', { type, since, html }, { perPage, onPage: page => log(`${type}: page ${page.page}/${page.totalPages || 1}`) })
    const items = since ? mergeItems(await readJson(file).catch(() => []), fresh) : fresh
    await writeJson(file, items)
    counts[type] = { total: items.length, fetched: fresh.length }
  }

  const manifest = {
    site: client.site,
    keyId: client.keyId,
    fetchedAt: new Date().toISOString(),
    since: since || null,
    format: site.format,
    plugin: site.plugin,
    counts,
    media: media.length,
    templates: templates.items.length,
  }
  const previous = await readJson(path.join(out, 'snapshot.json')).catch(() => null)
  if (previous && since) manifest.history = [...(previous.history || []), { fetchedAt: previous.fetchedAt, since: previous.since }]
  await writeJson(path.join(out, 'snapshot.json'), manifest)
  return manifest
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const code = await loadImportCode(args.codeFile)
    const manifest = await snapshot({ client: createClient(code, { log: console.error }), ...args })
    console.log(JSON.stringify(manifest, null, 2))
  }
  catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
