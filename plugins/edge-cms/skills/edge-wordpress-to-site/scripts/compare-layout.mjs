#!/usr/bin/env node
// Compares two layout-probe.js measurements of the same page (the original
// and the rebuild, same viewport) and lists what differs, worst first:
// missing images and text, images at a different size or alignment, text in
// a different font, size, weight, case, color or alignment, section bands of
// a different height or background, and reveal elements left hidden.
//   node compare-layout.mjs --original o.json --rebuilt r.json [--ledger ledger.json] [--out diff.md]
// The ledger's media map (original URL -> Hub URL) matches uploaded images
// back to their originals. Exit code 1 when something is out of tolerance.
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const SIZE_TOLERANCE = 0.12
const PX_TOLERANCE = 8

const readProbe = async file => {
  const text = await readFile(file, 'utf8')
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
}
const norm = text => String(text || '').toLowerCase().replace(/[“”"'’]/g, '').replace(/\s+/g, ' ').trim()
const base = url => String(url || '').split('?')[0].replace(/^https?:\/\/(www\.)?/, '').replace(/-\d+x\d+(?=\.\w+$)/, '')
const off = (a, b) => Math.abs(a - b) > PX_TOLERANCE && Math.abs(a - b) / Math.max(a, b, 1) > SIZE_TOLERANCE

export function compareLayouts(original, rebuilt, { media = {} } = {}) {
  const issues = []
  const add = (severity, kind, message, detail = {}) => issues.push({ severity, kind, message, ...detail })
  if (Math.abs((original.viewport || 0) - (rebuilt.viewport || 0)) > 20)
    add('high', 'viewport', `Measured at different widths: ${original.viewport}px original, ${rebuilt.viewport}px rebuilt; measure the original again at ${rebuilt.viewport}px`)
  // Hub URL -> original URL, so rebuilt images match their originals.
  const back = new Map(Object.entries(media).map(([source, entry]) => [base(entry.url || entry), base(source)]))
  const keyOf = image => back.get(base(image.src)) || base(image.src)

  const used = new Set()
  for (const image of original.images) {
    const key = keyOf(image)
    let match = rebuilt.images.find((candidate, i) => !used.has(i) && keyOf(candidate) === key)
    // Same file not found: the closest image of the same proportions and order.
    if (!match) {
      const ratio = image.width / Math.max(image.height, 1)
      match = rebuilt.images.find((candidate, i) => !used.has(i) && Math.abs(candidate.width / Math.max(candidate.height, 1) - ratio) < 0.15 && Math.abs(candidate.top / rebuilt.pageHeight - image.top / original.pageHeight) < 0.08)
      if (match) add('medium', 'image-source', `Image ${image.file || image.src} looks replaced by ${match.file || match.src}`, { top: image.top })
    }
    if (!match) {
      add('high', 'image-missing', `Image missing: ${image.file || image.src} (${image.width}x${image.height}${image.background ? ', background' : ''})`, { top: image.top })
      continue
    }
    used.add(rebuilt.images.indexOf(match))
    if (off(image.width, match.width) || off(image.height, match.height))
      add('high', 'image-size', `Image ${image.file || image.src}: ${image.width}x${image.height} on the original, ${match.width}x${match.height} rebuilt`, { top: image.top })
    if (image.align !== match.align && image.width < original.viewport * 0.9)
      add('medium', 'image-align', `Image ${image.file || image.src}: ${image.align}-aligned on the original, ${match.align} rebuilt`, { top: image.top })
  }

  // Lines the rebuild splits into separate elements (title and detail spans)
  // count as one text when they sit in the same column, one under the other.
  const joined = rebuilt.texts.map((text, i) => {
    let combined = text.text
    let last = text
    for (const next of rebuilt.texts.slice(i + 1)) {
      if (Math.abs(next.left - text.left) > 6 || next.top - (last.top + last.height) > 12 || next.top < last.top) continue
      combined += ` ${next.text}`
      last = next
    }
    return combined
  })
  const usedText = new Set()
  for (const text of original.texts) {
    const key = norm(text.text).slice(0, 40)
    if (key.length < 3) continue
    const index = rebuilt.texts.findIndex((candidate, i) => !usedText.has(i) && norm(candidate.text).slice(0, 40) === key)
    let loose = index >= 0 ? index : rebuilt.texts.findIndex((candidate, i) => !usedText.has(i) && norm(candidate.text).includes(key.slice(0, 24)))
    if (loose < 0) loose = joined.findIndex((candidate, i) => !usedText.has(i) && norm(candidate).startsWith(key.slice(0, 24)))
    if (loose < 0) {
      add('high', 'text-missing', `Text missing: "${text.text.slice(0, 60)}"`, { top: text.top })
      continue
    }
    usedText.add(loose)
    const match = rebuilt.texts[loose]
    const label = `"${text.text.slice(0, 40)}"`
    if (Math.abs(text.size - match.size) > 1) add('high', 'text-size', `${label}: ${text.size}px on the original, ${match.size}px rebuilt`, { top: text.top })
    if (text.font.toLowerCase() !== match.font.toLowerCase()) add('medium', 'text-font', `${label}: ${text.font} on the original, ${match.font} rebuilt`, { top: text.top })
    if (Math.abs(text.weight - match.weight) >= 200) add('medium', 'text-weight', `${label}: weight ${text.weight} on the original, ${match.weight} rebuilt`, { top: text.top })
    const looksUpper = t => t.case === 'uppercase' || (t.text === t.text.toUpperCase() && /[A-Z]/.test(t.text))
    if (looksUpper(text) !== looksUpper(match)) add('medium', 'text-case', `${label}: ${text.case} on the original, ${match.case} rebuilt`, { top: text.top })
    if (text.color !== match.color) add('low', 'text-color', `${label}: ${text.color} on the original, ${match.color} rebuilt`, { top: text.top })
    if (text.align !== match.align && text.width < original.viewport * 0.6) add('medium', 'text-align', `${label}: ${text.align} on the original, ${match.align} rebuilt`, { top: text.top })
    if (off(text.width, match.width) && text.width < original.viewport * 0.9) add('low', 'text-width', `${label}: ${text.width}px wide on the original, ${match.width}px rebuilt`, { top: text.top })
  }
  for (const [i, text] of rebuilt.texts.entries())
    if (!usedText.has(i) && norm(text.text).length > 3 && !original.texts.some(o => norm(o.text).includes(norm(text.text).slice(0, 20))))
      add('low', 'text-extra', `Text only in the rebuild: "${text.text.slice(0, 60)}"`, { top: text.top })

  const ratio = rebuilt.pageHeight / Math.max(original.pageHeight, 1)
  if (Math.abs(1 - ratio) > 0.1) add('medium', 'page-height', `Page is ${original.pageHeight}px tall on the original, ${rebuilt.pageHeight}px rebuilt`)
  for (const [i, band] of original.bands.entries()) {
    const match = rebuilt.bands[i]
    if (!match) {
      add('medium', 'band-missing', `Section band ${i + 1} (${band.background}, ${band.height}px) has no counterpart`, { top: band.top })
      continue
    }
    if (off(band.height, match.height)) add('medium', 'band-height', `Section band ${i + 1}: ${band.height}px on the original, ${match.height}px rebuilt`, { top: band.top })
    if (band.background !== match.background) add('low', 'band-background', `Section band ${i + 1}: ${band.background} on the original, ${match.background} rebuilt`, { top: band.top })
  }
  for (const carousel of rebuilt.carousels || []) {
    if (!carousel.initialized) add('high', 'carousel-dead', `A carousel never started (${carousel.slides} slides at ${carousel.top}px); check the console for an error that stopped the page's carousels`, { top: carousel.top })
    if (carousel.autoplay && carousel.slides < 2) add('high', 'carousel-autoplay-single', `A one-slide carousel has autoplay on (${carousel.top}px); the public site's carousel setup fails on it and stops the carousels after it`, { top: carousel.top })
  }
  for (const el of rebuilt.stuckHidden || [])
    add('high', 'reveal-stuck', `A reveal element never became visible (${el.tag}, ${el.width}x${el.height}, "${el.className}")`, { top: el.top })

  const order = { high: 0, medium: 1, low: 2 }
  return issues.sort((a, b) => order[a.severity] - order[b.severity] || (a.top ?? 0) - (b.top ?? 0))
}

export function issuesMarkdown(issues, title = 'Layout comparison') {
  if (!issues.length) return `# ${title}\n\nNo differences beyond tolerance.\n`
  return `# ${title}\n\n| Severity | Kind | Where (px from top) | Difference |\n| --- | --- | --- | --- |\n${issues.map(i => `| ${i.severity} | ${i.kind} | ${i.top ?? ''} | ${i.message.replace(/\|/g, '\\|')} |`).join('\n')}\n`
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []))
  if (!args.original || !args.rebuilt) {
    console.error('Usage: compare-layout.mjs --original o.json --rebuilt r.json [--ledger ledger.json] [--out diff.md]')
    process.exit(2)
  }
  const media = args.ledger ? JSON.parse(await readFile(args.ledger, 'utf8')).media || {} : {}
  const issues = compareLayouts(await readProbe(args.original), await readProbe(args.rebuilt), { media })
  const markdown = issuesMarkdown(issues)
  if (args.out) await writeFile(args.out, markdown)
  console.log(markdown)
  process.exitCode = issues.some(i => i.severity !== 'low') ? 1 : 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
