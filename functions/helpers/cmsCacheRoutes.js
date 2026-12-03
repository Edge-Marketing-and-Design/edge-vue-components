const { isIP } = require('node:net')
const { normalizeHostname } = require('../kv/siteResolution')

const EXCLUSIONS = ['/_nuxt/*', '/_edge-fonts/*', '/_files/*', '/api/*', '/cdn-cgi/*', '/_edge/*']

function publicHostname(value) {
  const host = normalizeHostname(value)
  if (!host || isIP(host) || host.startsWith('[') || !host.includes('.')
    || /(?:^|\.)(?:localhost|local|internal|invalid|test|example|pages\.dev|workers\.dev)$/.test(host))
    return ''
  return host
}

const desiredRoutes = (host, worker) => [
  ...EXCLUSIONS.map(path => ({ pattern: `${host}${path}`, script: null })),
  { pattern: `${host}/*`, script: worker },
]
const matches = (route, expected) => route.pattern === expected.pattern && (route.script || null) === expected.script

function overlapsHost(pattern, hostname) {
  const hostPattern = String(pattern || '').replace(/^https?:\/\//, '').split('/')[0]
  const escaped = hostPattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${escaped}$`, 'i').test(hostname)
}

function createCacheRouteClient({ axios, accountId, token }) {
  async function request(method, path, options = {}) {
    const response = await axios.request({
      method,
      url: `https://api.cloudflare.com/client/v4${path}`,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 8000,
      ...options,
    })
    if (!response?.data?.success)
      throw new Error('Cache routing provider rejected the request.')
    return response.data
  }
  async function list(path, params = {}) {
    const values = []
    for (let page = 1; page <= 20; page++) {
      const response = await request('GET', path, { params: { ...params, page, per_page: 1000 } })
      if (!Array.isArray(response.result))
        throw new Error('Invalid cache routing provider response.')
      values.push(...response.result)
      if (page >= (response.result_info?.total_pages || 1))
        return values
    }
    throw new Error('Cache routing provider result exceeds the safe reconciliation limit.')
  }
  async function inspect(host, project) {
    if (!accountId || !token || !project)
      return { status: 'unavailable', reason: 'missing-configuration' }
    const labels = host.split('.')
    let zone
    for (let index = 0; index < labels.length - 1; index++) {
      const candidate = labels.slice(index).join('.')
      const zones = await list('/zones', { 'name': candidate, 'account.id': accountId })
      zone = zones.find(item => item.name === candidate && item.status === 'active' && item.account?.id === accountId)
      if (zone)
        break
    }
    if (!zone)
      return { status: 'unavailable', reason: 'external-or-inactive-zone' }
    const records = await list(`/zones/${zone.id}/dns_records`, { name: host })
    const relevant = records.filter(record => ['A', 'AAAA', 'CNAME'].includes(record.type))
    if (!relevant.length || relevant.some(record => record.type !== 'CNAME' || record.proxied !== true
      || normalizeHostname(record.content) !== `${project}.pages.dev`))
      return { status: 'unavailable', reason: 'dns-not-proxied-to-pages' }
    return { status: 'eligible', zoneId: zone.id }
  }
  const listRoutes = zone => list(`/zones/${encodeURIComponent(zone)}/workers/routes`)
  const addRoute = (zone, route) => request('POST', `/zones/${encodeURIComponent(zone)}/workers/routes`, {
    data: { pattern: route.pattern, ...(route.script ? { script: route.script } : {}) },
  })
  const removeRoute = async (zone, id) => {
    try {
      await request('DELETE', `/zones/${encodeURIComponent(zone)}/workers/routes/${encodeURIComponent(id)}`)
    }
    catch (error) {
      if (Number(error?.response?.status) !== 404)
        throw error
    }
  }
  return { inspect, listRoutes, addRoute, removeRoute }
}

async function ensureRoutes({ client, host, worker, zoneId, owned = [], check, save }) {
  const desired = desiredRoutes(host, worker)
  let routes = await client.listRoutes(zoneId)
  const catchAll = desired[desired.length - 1]
  const adopt = routes.some(route => matches(route, catchAll))
  for (const route of routes.filter(route => overlapsHost(route.pattern, host))) {
    const expected = desired.find(item => matches(route, item))
    if (!expected || (!route.script && !adopt && !owned.some(item => item.zoneId === zoneId && matches(route, item))))
      return { status: 'conflict', reason: 'existing-worker-route' }
  }
  for (const expected of desired) {
    const existing = routes.filter(route => matches(route, expected))
    if (existing.length > 1)
      return { status: 'conflict', reason: 'duplicate-worker-routes' }
    // Persist intent before POST: an uncertain response must survive deletion
    // of the site and can later be resolved by GET using this exact rule.
    await check()
    await save({ ...expected, zoneId, id: existing[0]?.id || '' })
    if (!existing.length) {
      await check()
      try {
        await client.addRoute(zoneId, expected)
      }
      catch { /* A timeout may have succeeded. Only readback establishes success. */ }
      routes = await client.listRoutes(zoneId)
    }
    const confirmed = routes.filter(route => matches(route, expected))
    if (confirmed.length !== 1 || !confirmed[0].id)
      throw new Error('Cache route creation could not be verified.')
    await check()
    await save({ ...expected, zoneId, id: confirmed[0].id })
  }
  await check()
  return { status: 'active', reason: '' }
}

async function removeRoutes({ client, owned, check, forget }) {
  // Remove the HTML entry point first; only then remove its bypass rules.
  const ordered = [...owned].sort((a, b) => Number(Boolean(b.script)) - Number(Boolean(a.script)))
  for (const expected of ordered) {
    await check()
    const routes = await client.listRoutes(expected.zoneId)
    const equivalent = routes.filter(item => matches(item, expected))
    if (equivalent.length > 1 || (expected.id && !routes.some(item => item.id === expected.id) && equivalent.length))
      return { status: 'conflict', reason: 'owned-route-id-changed' }
    const route = expected.id ? routes.find(item => item.id === expected.id) : routes.find(item => matches(item, expected))
    if (route && !matches(route, expected))
      return { status: 'conflict', reason: 'owned-route-was-changed' }
    if (route) {
      await check()
      try {
        await client.removeRoute(expected.zoneId, route.id)
      }
      catch { /* Resolve an uncertain DELETE before changing the ownership ledger. */ }
      if ((await client.listRoutes(expected.zoneId)).some(item => item.id === route.id))
        throw new Error('Cache route removal could not be verified.')
    }
    await check()
    await forget(expected)
  }
  return { status: 'removed', reason: '' }
}

module.exports = { publicHostname, desiredRoutes, overlapsHost, createCacheRouteClient, ensureRoutes, removeRoutes }
