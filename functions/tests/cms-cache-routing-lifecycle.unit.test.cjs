const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { parse } = require('acorn')
const { publicHostname } = require('../helpers/cmsCacheRoutes')
const { enqueueRouting, loadOwner, jobPath, siteKeyFromPath } = require('../helpers/cmsCacheRouting')
const { createFakeDb } = require('./support/fakeFirestore.cjs')

const source = fs.readFileSync(require.resolve('../cms.js'), 'utf8')
const ast = parse(source, { ecmaVersion: 'latest' })
const declaration = (name) => {
  const node = ast.body.find(node => node.type === 'VariableDeclaration' && node.declarations.some(item => item.id.name === name))
  assert.ok(node, name)
  return source.slice(node.start, node.end)
}
const exported = (name) => {
  const node = ast.body.find(node => node.type === 'ExpressionStatement' && node.expression.left?.object?.name === 'exports' && node.expression.left?.property?.name === name)
  assert.ok(node, name)
  return source.slice(node.start, node.end)
}
const settings = 'organizations/org/published-site-settings/site'
const domain = 'example.org'

function context(seed = {}, enabled = true) {
  const memory = createFakeDb(seed)
  const calls = []
  const scope = {
    ...memory,
    exports: {},
    onDocumentWritten: (_options, handler) => handler,
    normalizeDomain: value => String(value || '').toLowerCase(),
    getCloudflareApexDomain: value => value.replace(/^www\./, ''),
    getCloudflarePagesDomain: value => `www.${value.replace(/^www\./, '')}`,
    publicHostname,
    enqueueRouting,
    loadOwner,
    jobPath,
    siteKeyFromPath,
    routingEmulator: () => false,
    routingEnabled: () => enabled,
    CF_ACCOUNT_ID: 'account',
    CLOUDFLARE_PAGES_API_TOKEN: 'secret',
    CLOUDFLARE_PAGES_PROJECT: 'front',
    DOMAIN_REGISTRY_COLLECTION: 'domain-registry',
    axios: {
      delete: async () => {
        calls.push('pages-delete')
        return { data: { success: true } }
      },
    },
    logger: { info() {}, log() {}, warn() {}, error() {} },
  }
  vm.createContext(scope)
  vm.runInContext(`${declaration('requestCacheRouting')}\n${declaration('removeCloudflarePagesDomain')}\nthis.remove = removeCloudflarePagesDomain`, scope)
  return { scope, ...memory, calls }
}

test('real Pages removal queues durable cleanup instead of disconnecting ahead of purge', async () => {
  const f = context()
  const result = await f.scope.remove(domain, { orgId: 'org', siteId: 'site' })
  assert.equal(result.ok, false)
  assert.equal(f.calls.length, 0)
  for (const host of [domain, `www.${domain}`]) {
    const queued = f.docs.get(jobPath(host))
    assert.equal(queued.removePagesFor, 'sites:org:site')
    assert.deepEqual(queued.formerSiteKeys, ['sites:org:site'])
  }
})

test('late Pages removal cannot disconnect a new published owner', async () => {
  const f = context({ [`domain-registry/${domain}`]: { sitePath: settings }, [settings]: { domains: [domain] } })
  assert.equal((await f.scope.remove(domain, { orgId: 'old', siteId: 'old' })).retained, true)
  assert.equal(f.calls.length, 0)
  assert.equal(f.docs.has(jobPath(domain)), false)
})

test('completed durable Pages cleanup allows the old domain reconciliation to converge', async () => {
  const f = context({ [jobPath(domain)]: { host: domain, rules: [], pagesRemovedFor: 'sites:org:site' } })
  assert.equal((await f.scope.remove(domain, { orgId: 'org', siteId: 'site' })).alreadyRemoved, true)
  assert.equal(f.calls.length, 0)
})

test('disabled deployment with no managed jobs preserves the existing Pages removal path', async () => {
  const f = context({}, false)
  assert.equal((await f.scope.remove(domain, { orgId: 'org', siteId: 'site' })).ok, true)
  assert.deepEqual(f.calls, ['pages-delete'])
})

test('registry trigger ignores routing/Pages telemetry but queues ownership changes', async () => {
  const f = context()
  vm.runInContext(exported('syncCacheRoutingFromDomainRegistry'), f.scope)
  const owned = { sitePath: settings, orgId: 'org', siteId: 'site', domain }
  const event = after => ({ params: { domain }, data: { before: { data: () => owned }, after: { data: () => after } } })
  await f.scope.exports.syncCacheRoutingFromDomainRegistry(event({ ...owned, cacheRouting: { status: 'active' }, connectionStatus: 'active' }))
  assert.equal(f.docs.size, 0)
  await f.scope.exports.syncCacheRoutingFromDomainRegistry(event({ ...owned, sitePath: 'organizations/org/published-site-settings/next', siteId: 'next' }))
  assert.deepEqual(f.docs.get(jobPath(domain)).formerSiteKeys, ['sites:org:site'])
})

test('real unpublish branch queues routing cleanup without releasing Pages or hostname reservation', async () => {
  const f = context({ 'organizations/org/sites/site': { name: 'Draft' }, [`domain-registry/${domain}`]: { domain, sitePath: settings } })
  f.scope.Firestore = { FieldValue: { serverTimestamp: () => 'server-time' } }
  vm.runInContext(exported('ensurePublishedSiteDomains'), f.scope)
  await f.scope.exports.ensurePublishedSiteDomains({
    params: { orgId: 'org', siteId: 'site' },
    data: { before: { data: () => ({ domains: [domain] }) }, after: { data: () => undefined } },
  })
  assert.deepEqual(f.docs.get(jobPath(domain)).formerSiteKeys, ['sites:org:site'])
  assert.equal(f.docs.get(`domain-registry/${domain}`).authEnabled, false)
  assert.equal(f.calls.length, 0)
})

test('deployable and shared cache-routing implementation files are identical', () => {
  for (const file of ['cms.js', 'cmsFrontCache.js', 'kv/frontCachePublication.js', 'helpers/cmsCacheRoutes.js',
    'helpers/cmsCacheRouting.js', 'helpers/cmsCacheRoutingConfig.js', 'tests/cms-cache-routing.unit.test.cjs',
    'tests/cms-cache-routing-lifecycle.unit.test.cjs']) {
    const deployed = fs.readFileSync(path.resolve(__dirname, '..', file))
    const shared = fs.readFileSync(path.resolve(__dirname, '../../edge/functions', file))
    assert.ok(deployed.equals(shared), file)
  }
})
