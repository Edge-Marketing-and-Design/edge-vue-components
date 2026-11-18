// Reads a WordPress site through the Edge CMS Export plugin with an import
// code. The code is read from a protected file and never printed: errors
// and logs name the site and key id only.
//
// Code: edgewp1.<base64url JSON {v, site, rest, id}>.<secret>
import { readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_CODE_DIR = '~/.config/edge-wp-import'

export function expandHome(file, homeDir = os.homedir()) {
  return file.startsWith('~/') ? path.join(homeDir, file.slice(2)) : file
}

export function parseImportCode(code) {
  const trimmed = String(code || '').trim()
  const match = /^edgewp1\.([\w-]+)\.([A-Za-z0-9]{20,})$/.exec(trimmed)
  if (!match)
    throw new Error('Not an Edge import code (expected edgewp1.<site>.<secret>). Copy it again from Tools > Edge CMS Export.')
  let header
  try {
    header = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'))
  }
  catch {
    throw new Error('The import code\'s site part is damaged. Copy it again.')
  }
  if (header.v !== 1 || !header.id || !/^https?:\/\//.test(header.rest || ''))
    throw new Error('The import code names no site. Copy it again.')
  const rest = header.rest.endsWith('/') ? header.rest : `${header.rest}/`
  return { site: header.site, rest, keyId: header.id, credential: `${header.id}.${match[2]}` }
}

// Reads and parses the code file; refuses a file others can read.
export async function loadImportCode(file, { homeDir = os.homedir(), readFileImpl = readFile, statImpl = stat } = {}) {
  const resolved = expandHome(file, homeDir)
  const info = await statImpl(resolved).catch(() => null)
  if (!info)
    throw new Error(`No import code at ${file}. Save it with: mkdir -p ${DEFAULT_CODE_DIR} && pbpaste > ${file} && chmod 600 ${file}`)
  if (process.platform !== 'win32' && (info.mode & 0o077))
    throw new Error(`${file} can be read by other users; run chmod 600 ${file}`)
  return parseImportCode(await readFileImpl(resolved, 'utf8'))
}

// A REST URL that works with pretty permalinks (/wp-json/...) and without
// (?rest_route=/...).
export function endpointUrl(rest, route, params = {}) {
  const url = new URL(rest)
  if (url.searchParams.has('rest_route')) url.searchParams.set('rest_route', `${url.searchParams.get('rest_route').replace(/\/$/, '')}/${route}`)
  else url.pathname = `${url.pathname.replace(/\/$/, '')}/${route}`
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== null && value !== false) url.searchParams.set(key, value === true ? '1' : String(value))
  return url
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function createClient(code, { fetchImpl = fetch, retries = 4, log = () => {} } = {}) {
  async function get(route, params = {}) {
    const url = endpointUrl(code.rest, route, params)
    for (let attempt = 0; ; attempt++) {
      let response
      try {
        response = await fetchImpl(url, { headers: { 'X-Edge-Export-Key': code.credential, Accept: 'application/json' } })
      }
      catch (error) {
        if (attempt >= retries) throw new Error(`${code.site}: ${route} failed: ${error.message}`)
        await sleep(500 * 2 ** attempt)
        continue
      }
      if ((response.status === 429 || response.status >= 500) && attempt < retries) {
        log(`${route}: HTTP ${response.status}, retrying`)
        await sleep(response.status === 429 ? 30000 : 1000 * 2 ** attempt)
        continue
      }
      const body = await response.text()
      let json
      try {
        json = JSON.parse(body)
      }
      catch {
        throw new Error(`${code.site}: ${route} answered HTTP ${response.status} without JSON. Is the Edge CMS Export plugin active and are permalinks working?`)
      }
      if (!response.ok)
        throw new Error(`${code.site}: ${route} refused (HTTP ${response.status}, ${json.code || 'error'}): ${json.message || ''}`)
      return json
    }
  }

  // Every page of a paged route.
  async function getAll(route, params = {}, { perPage = 50, onPage } = {}) {
    const items = []
    for (let page = 1; ; page++) {
      const result = await get(route, { ...params, page, per_page: perPage })
      items.push(...result.items)
      onPage?.(result)
      if (page >= (result.totalPages || 1)) return items
    }
  }

  return { get, getAll, site: code.site, keyId: code.keyId }
}
