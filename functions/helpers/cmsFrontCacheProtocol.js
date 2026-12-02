const { createHash, timingSafeEqual } = require('node:crypto')

const stable = value =>
  JSON.stringify(value, (key, item) => {
    return (item && typeof item === 'object' && !Array.isArray(item))
      ? Object.fromEntries(
        Object.keys(item)
          .sort()
          .map(name => [name, item[name]]),
      )
      : item
  })
const digest = value =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : stable(value))
    .digest('hex')
const revision = value => `sha256:${digest(stable(value))}`
const segment = value =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value)
const identity = value =>
  /^sites:[A-Za-z0-9_-]{1,160}:[A-Za-z0-9_-]{1,160}$/.test(value || '')
const recordPath = key => `cms-front-cache-records/${digest(key)}`
const publicationPath = id => `cms-front-cache-publications/${id}`
const sitePath = key => `cms-front-cache-sites/${digest(key)}`
const scopePath = scope => `cms-front-cache-scopes/${digest(scope)}`
const streamPath = (destination, siteKey) =>
  `cms-front-cache-streams/${digest(`${destination}:${siteKey}`)}`
const secretMatches = (provided, expected) => {
  if (
    typeof expected !== 'string'
    || expected.length < 32
    || typeof provided !== 'string'
  )
    return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function readConfiguration(env = process.env) {
  let config
  try {
    config = JSON.parse(env.CMS_FRONT_CACHE_CONFIG || '{}')
  }
  catch {
    throw new Error('Invalid front cache configuration JSON')
  }
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('Invalid front cache configuration')
  const destinations = config.destinations || []
  const authorities = config.authorities || []
  if (
    !Array.isArray(destinations)
    || destinations.length > 50
    || !Array.isArray(authorities)
    || authorities.length > 50
  )
    throw new Error('Invalid front cache registry size')
  const resolvedDestinations = destinations.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('Invalid front cache destination')
    if (entry.endpoint !== undefined && entry.endpointEnv !== undefined)
      throw new Error('Use either endpoint or endpointEnv, not both')
    const endpointEnv = entry.endpointEnv
      ?? (entry.endpoint === undefined ? 'HUB_INVALIDATION_URL' : undefined)
    if (endpointEnv !== undefined && !/^[A-Z][A-Z0-9_]+$/.test(endpointEnv))
      throw new Error('Invalid front cache endpoint environment reference')
    return {
      ...entry,
      endpoint: endpointEnv === undefined ? entry.endpoint : env[endpointEnv],
      secretEnv: entry.secretEnv ?? 'HUB_INVALIDATION_SECRET',
    }
  })
  const names = new Set()
  for (const destination of resolvedDestinations) {
    if (
      !segment(destination.id)
      || names.has(destination.id)
      || !identity(destination.siteKey)
      || !['disabled', 'prelaunch', 'active'].includes(destination.mode)
      || !/^[A-Z][A-Z0-9_]+$/.test(destination.secretEnv || '')
    )
      throw new Error('Invalid front cache destination')
    names.add(destination.id)
    if (
      destination.bootstrapId !== undefined
      && !segment(destination.bootstrapId)
    )
      throw new Error('Invalid front cache bootstrap id')
    let url
    try {
      if (typeof destination.endpoint !== 'string' || !destination.endpoint)
        throw new Error('Missing endpoint')
      url = new URL(destination.endpoint)
    }
    catch {
      throw new Error('Invalid front cache endpoint')
    }
    if (
      url.protocol !== 'https:'
      || url.username
      || url.password
      || url.search
      || url.hash
      || url.pathname !== '/_edge/cache/invalidate'
      || url.port
      || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)
      || /(?:^|\.)(?:localhost|local|internal|invalid|test)$/.test(url.hostname)
    )
      throw new Error('Invalid front cache endpoint')
    for (const [kind, reader] of Object.entries(destination.readers || {})) {
      if (
        !['site', 'page', 'post', 'theme', 'collection'].includes(kind)
        || !segment(reader)
      )
        throw new Error('Invalid front cache reader')
    }
  }
  for (const authority of authorities) {
    if (
      !segment(authority.id)
      || !/^[A-Z][A-Z0-9_]+$/.test(authority.secretEnv || '')
      || !Array.isArray(authority.sites)
      || !authority.sites.length
      || authority.sites.some(key => !identity(key))
    )
      throw new Error('Invalid front cache authority')
  }
  return { destinations: resolvedDestinations, authorities }
}

function describePublication({
  canonicalKey,
  sourceState,
  serialized,
  eventId,
  publicCollection = false,
}) {
  const path = sourceState?.path || ''
  let match = path.match(
    /^organizations\/([^/]+)\/sites\/([^/]+)\/(published|published_posts)\/([^/]+)$/,
  )
  let kind
  let orgId
  let siteId = null
  let docId
  if (match) {
    [, orgId, siteId, kind, docId] = match
    kind = kind === 'published' ? 'page' : 'post'
    if (
      canonicalKey
      !== `${kind === 'page' ? 'pages' : 'posts'}:${orgId}:${siteId}:${docId}`
    )
      return null
  }
  else {
    match = path.match(/^organizations\/([^/]+)\/([^/]+)\/([^/]+)$/)
    if (!match)
      return null
    const [, org, collection, id] = match
    if (
      collection !== 'themes'
      && (!publicCollection
        || /users?|members?|contacts?|leads?|payments?|submissions?|history/i.test(
          collection,
        ))
    )
      return null
    orgId = org
    docId = id
    kind = collection === 'themes' ? 'theme' : 'collection'
    if (canonicalKey !== `${collection}:${orgId}:${docId}`)
      return null
  }
  if (![orgId, docId, ...(siteId ? [siteId] : [])].every(segment))
    return null
  let data = null
  if (sourceState.exists) {
    try {
      data
        = typeof serialized === 'string' ? JSON.parse(serialized) : serialized
    }
    catch {
      return null
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      return null
  }
  const receipt = data ? revision(data) : null
  const id = digest({
    canonicalKey,
    receipt,
    sourceState,
    eventId: String(eventId || ''),
  })
  return {
    id,
    canonicalKey,
    kind,
    orgId,
    siteId,
    docId,
    sourceState,
    receipt,
    version: data ? String(data.version ?? 1) : null,
    // Hash the original public bytes; the additive receipt never hashes itself.
    serialized: data
      ? JSON.stringify({ ...data, publicationRevision: receipt })
      : serialized,
  }
}

function publicDescriptor(publication) {
  if (!publication)
    return null
  const { serialized: _serialized, ...descriptor } = publication
  return descriptor
}

function notificationChecks(publication, destination, site) {
  const readers = {
    site: 'site-revision',
    page: 'page-receipt',
    post: 'post-receipt',
    theme: 'theme-receipt',
    ...destination.readers,
  }
  const checks = [{ reader: readers.site, value: site.revision }]
  if (publication.kind !== 'site') {
    if (!readers[publication.kind])
      throw new Error('Reader mapping required for public collection')
    checks.push({
      reader: readers[publication.kind],
      id: publication.docId,
      value: publication.receipt,
    })
  }
  return checks
}

module.exports = {
  stable,
  digest,
  revision,
  segment,
  identity,
  recordPath,
  publicationPath,
  sitePath,
  scopePath,
  streamPath,
  secretMatches,
  readConfiguration,
  describePublication,
  publicDescriptor,
  notificationChecks,
}
