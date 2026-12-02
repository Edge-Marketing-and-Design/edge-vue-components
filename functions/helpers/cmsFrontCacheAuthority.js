const {
  revision,
  digest,
  stable,
  identity,
  segment,
  sitePath,
  recordPath,
  scopePath,
} = require('./cmsFrontCacheProtocol')

const BASE_SCOPES = new Set([
  'site',
  'page',
  'dynamic',
  'collections',
  'source:site-revision',
  'source:page-receipt',
  'source:theme-receipt',
])
const missing = (input, reason, versions = {}) => ({
  schemaVersion: 1,
  host: input.host,
  siteKey: input.siteKey,
  path: input.path,
  complete: false,
  versions,
  unavailable: reason,
})

function validateVersionRequest(input) {
  if (
    !input
    || input.schemaVersion !== 1
    || !identity(input.siteKey)
    || typeof input.host !== 'string'
    || input.host.length > 253
    || !/^[a-z0-9.-]+$/.test(input.host)
    || typeof input.path !== 'string'
    || !input.path.startsWith('/')
    || input.path.startsWith('//')
    || input.path.length > 2000
    || /[\\\r\n#]/.test(input.path)
    || !Array.isArray(input.scopes)
    || !input.scopes.length
    || input.scopes.length > 64
    || input.scopes.some(
      scope => typeof scope !== 'string' || !/^[\w:-]{1,120}$/.test(scope),
    )
  )
    throw new Error('Invalid published version request')
  return input
}

function collectionDependencies(page, orgId, siteId) {
  const scopes = new Set()
  let unsupported = false
  const tokens = value =>
    String(value).replaceAll('{orgId}', orgId).replaceAll('{siteId}', siteId)
  const add = (source) => {
    if (!source || typeof source !== 'object')
      return
    if (source.api || source.type === 'api') {
      unsupported = true
      return
    }
    const collection = source.collection || source
    const path = String(collection.path || source.path || '')
    if (!path) {
      unsupported = true
      return
    }
    let key = tokens(
      source.uniqueKey ?? collection.uniqueKey ?? `${orgId}:${siteId}`,
    )
    if (source.orgLevel === true || collection.orgLevel === true)
      key = key.split(':')[0]
    if (!segment(path) || key.split(':')[0] !== orgId || /[{}\/]/.test(key)) {
      unsupported = true
      return
    }
    scopes.add(`${path}:${key}`)
  }
  const visit = (value) => {
    if (!value || typeof value !== 'object')
      return
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (value.isOverrideBlock === true)
      unsupported = true
    const template = String(value.template || value.content || '')
    // Computed source names and legacy inline JSON need a renderer-specific adapter.
    if (
      /\{\{\{#array(?:(?!\}\}\})[\s\S])*"(?:collection|api)"\s*:/.test(template)
    )
      unsupported = true
    if (value.dataSources) {
      for (const [name, source] of Object.entries(value.dataSources)) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        if (
          new RegExp(
            `source\\(\\s*['"]${escaped}['"]|"source"\\s*:\\s*"${escaped}"`,
          ).test(template)
        ) {
          const meta = value.meta?.[name]?.collection
          add(meta ? { ...source, collection: meta } : source)
        }
      }
      if (/source\(\s*[^'"\s]/.test(template))
        unsupported = true
    }
    if (Number(value.templateVersion) !== 2 && value.meta) {
      for (const entry of Object.values(value.meta)) {
        if (entry?.collection)
          add(entry.collection)
        if (entry?.api)
          unsupported = true
      }
    }
    for (const [key, child] of Object.entries(value))
      if (!['dataSources', 'meta', 'schema'].includes(key))
        visit(child)
  }
  if (page.post)
    add({ path: 'posts' })
  visit(page)
  return { scopes: [...scopes].sort(), unsupported }
}

async function collectionFingerprint(db, scopes) {
  if (!scopes.length)
    return '0'
  const vectors = []
  for (const scope of scopes) {
    const ref = db.doc(scopePath(scope))
    const state = (await ref.get()).data()
    // An empty/new ledger is NOT proof that older shard generations don't exist.
    // This gate is set only by a separately verified bootstrap/checkpoint.
    if (state?.coverage !== 'verified' || state.projectionReady !== true)
      return null
    const shards = await ref.collection('shards').get()
    if (!shards.size)
      return null
    vectors.push({
      scope,
      generations: shards.docs
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(doc => `shard:${doc.id}=${doc.data().generation}`),
    })
  }
  return digest(stable(vectors))
}

async function readPublishedVersions({
  db,
  input,
  loadPublication,
  pageRoutePath,
  normalizeHostname,
  servedHosts,
}) {
  validateVersionRequest(input)
  if (input.scopes.some(scope => !BASE_SCOPES.has(scope)))
    return missing(input, 'external-or-unknown-source')
  const [, orgId, siteId] = input.siteKey.split(':')
  const site = (await db.doc(sitePath(input.siteKey)).get()).data()
  if (!site?.revision)
    return missing(input, 'site-not-checkpointed')
  const current = await loadPublication(db, orgId, siteId)
  if (
    !current
    || current.revision !== site.revision
    || current.settingsReceipt !== site.settingsReceipt
  )
    return missing(input, 'publication-in-progress')
  if (!(current.data.domains || []).flatMap(servedHosts).includes(input.host))
    return missing(input, 'host-not-published')
  const owners = await Promise.all(
    [...new Set(servedHosts(input.host))].map(host =>
      db.doc(`domain-registry/${host}`).get(),
    ),
  )
  const mappings = owners.filter(doc => doc.exists).map(doc => doc.data())
  if (
    !mappings.length
    || mappings.some(
      owner =>
        owner.sitePath
          !== `organizations/${orgId}/published-site-settings/${siteId}`
        || (owner.orgId && owner.orgId !== orgId)
        || (owner.siteId && owner.siteId !== siteId)
        || !servedHosts(normalizeHostname(owner.domain || input.host)).includes(
          input.host,
        ),
    )
  )
    return missing(input, 'host-owner-unverified')
  const pathname
    = new URL(input.path, 'https://version.invalid').pathname.replace(
      /\/$/,
      '',
    ) || '/'
  let pageId = null
  for (const id of Object.keys(current.pageReceipts)) {
    const route = pageRoutePath(current.data.menus, id)
    if (
      (route?.replace(/\/$/, '') || (route === '/' ? '/' : null)) === pathname
    ) {
      pageId = id
      break
    }
  }
  if (!pageId)
    return missing(input, 'route-not-covered')
  const pageSnap = await db
    .doc(`organizations/${orgId}/sites/${siteId}/published/${pageId}`)
    .get()
  const page = pageSnap.data()
  const pageRecord = (
    await db.doc(recordPath(`pages:${orgId}:${siteId}:${pageId}`)).get()
  ).data()
  if (
    !page
    || !pageRecord?.receipt
    || pageRecord.receipt !== revision(page)
    || current.pageReceipts[pageId] !== pageRecord.receipt.slice(7)
  )
    return missing(input, 'page-not-checkpointed')
  let themeReceipt = null
  if (current.data.theme) {
    const themeSnap = await db
      .doc(`organizations/${orgId}/themes/${current.data.theme}`)
      .get()
    const theme = themeSnap.data()
    const themeRecord = (
      await db.doc(recordPath(`themes:${orgId}:${current.data.theme}`)).get()
    ).data()
    try {
      const projected = {
        theme: JSON.parse(theme.theme),
        headJSON: JSON.parse(theme.headJSON),
        extraCSS: theme.extraCSS,
      }
      if (themeRecord?.receipt !== revision(projected))
        return missing(input, 'theme-not-checkpointed')
      themeReceipt = themeRecord.receipt
    }
    catch {
      return missing(input, 'theme-not-checkpointed')
    }
  }
  const dependencies = collectionDependencies(page, orgId, siteId)
  if (dependencies.unsupported)
    return missing(input, 'source-coverage-incomplete')
  const collections = await collectionFingerprint(db, dependencies.scopes)
  if (collections === null)
    return missing(input, 'collection-bootstrap-or-projection-required')
  const versions = {
    'site': site.version,
    'page': pageRecord.version,
    'dynamic': '0',
    collections,
    'source:site-revision': site.revision,
    'source:page-receipt': pageRecord.receipt,
  }
  if (themeReceipt)
    versions['source:theme-receipt'] = themeReceipt
  const selected = {}
  for (const scope of input.scopes) {
    if (typeof versions[scope] !== 'string' || !versions[scope])
      return missing(input, 'version-not-covered')
    selected[scope] = versions[scope]
  }
  return {
    schemaVersion: 1,
    host: input.host,
    siteKey: input.siteKey,
    path: input.path,
    complete: true,
    versions: selected,
  }
}

module.exports = {
  validateVersionRequest,
  collectionDependencies,
  collectionFingerprint,
  readPublishedVersions,
}
