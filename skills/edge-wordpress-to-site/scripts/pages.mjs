#!/usr/bin/env node
// Saves the full public HTML of every snapshot item (and the front page) into
// <snapshot>/pages/, indexed by item key in pages/index.json. analyze.mjs
// takes the site header and footer from them when there is no Theme Builder
// or block-theme template, and converts items without layout data from them.
//
//   node pages.mjs --snapshot importfiles/<site>/wordpress [--refresh] [--concurrency 3]
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { fetchPage, pool, safeName } from './fetch.mjs'

export async function savePages({ dir, refresh = false, concurrency = 3, fetchImpl, log = console.error }) {
  const site = JSON.parse(await readFile(path.join(dir, 'site.json'), 'utf8'))
  const indexFile = path.join(dir, 'pages', 'index.json')
  await mkdir(path.join(dir, 'pages'), { recursive: true })
  const index = refresh ? {} : JSON.parse(await readFile(indexFile, 'utf8').catch(() => '{}'))
  const targets = []
  for (const file of await readdir(path.join(dir, 'items')).catch(() => [])) {
    const type = file.replace(/\.json$/, '')
    for (const item of JSON.parse(await readFile(path.join(dir, 'items', file), 'utf8')))
      if (item.link && !index[`${type}:${item.id}`]?.file) targets.push({ key: `${type}:${item.id}`, url: item.link })
  }
  if (!site.frontPage && !index.home) targets.unshift({ key: 'home', url: site.url })
  await pool(targets, concurrency, async target => {
    const page = await fetchPage(target.url, { fetchImpl })
    const ok = page.status === 200 && /html/i.test(page.type)
    const file = ok ? `${safeName(target.key)}.html` : null
    if (ok) await writeFile(path.join(dir, 'pages', file), page.body)
    index[target.key] = { url: target.url, finalUrl: page.finalUrl, status: page.status, file, error: page.error || null }
    log(`${page.status || 'failed'} ${target.url}`)
  })
  await writeFile(indexFile, `${JSON.stringify(index, null, 2)}\n`)
  return { fetched: targets.length, saved: Object.values(index).filter(entry => entry.file).length }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : null
  }
  if (!arg('--snapshot')) {
    console.error('Usage: pages.mjs --snapshot <snapshot folder> [--refresh] [--concurrency 3]')
    process.exit(1)
  }
  const result = await savePages({ dir: arg('--snapshot'), refresh: process.argv.includes('--refresh'), concurrency: Number(arg('--concurrency')) || 3 })
  console.log(JSON.stringify(result))
}
