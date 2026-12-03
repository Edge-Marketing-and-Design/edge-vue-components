const test = require('node:test')
const assert = require('node:assert/strict')
const { publicHostname, desiredRoutes, overlapsHost, createCacheRouteClient, ensureRoutes, removeRoutes } = require('../helpers/cmsCacheRoutes')
const { routingConfiguration, registerRoutingSite, readRoutingDestinations } = require('../helpers/cmsCacheRoutingConfig')
const { enqueueRouting, createRoutingService, loadOwner, publicationAcknowledged, jobPath } = require('../helpers/cmsCacheRouting')
const { sitePath, digest } = require('../helpers/cmsFrontCacheProtocol')
const { completeSitePublication, deliverNext } = require('../helpers/cmsFrontCacheStore')
const { loadPublication } = require('../kv/siteResolution')
const { fanoutPublication } = require('../kv/frontCachePublication')
const { createFakeDb } = require('./support/fakeFirestore.cjs')

const host = 'example.org'
const settings = 'organizations/org/published-site-settings/site'
const siteKey = 'sites:org:site'
const env = {
  CMS_CACHE_ROUTING_ENABLED: 'true',
  CMS_CACHE_WORKER: 'cache-worker',
  CLOUDFLARE_PAGES_PROJECT: 'front',
  HUB_INVALIDATION_URL: 'https://cache.example.org/_edge/cache/invalidate',
  HUB_INVALIDATION_SECRET: 'server-only-test-secret-with-at-least-32-characters',
}

function provider(seed = []) {
  let routes = seed.map(item => ({ ...item }))
  let id = 100
  const calls = []
  const hooks = {}
  const client = {
    async inspect() {
      return hooks.inspect ? hooks.inspect() : { status: 'eligible', zoneId: 'zone' }
    },
    async listRoutes() {
      if (hooks.list)
        await hooks.list()
      return routes.map(item => ({ ...item }))
    },
    async addRoute(zone, rule) {
      calls.push(['add', rule.pattern, rule.script])
      routes.push({ ...rule, id: String(++id) })
      if (hooks.add)
        await hooks.add(rule)
    },
    async removeRoute(zone, routeId) {
      calls.push(['remove', routes.find(item => item.id === routeId)?.pattern])
      routes = routes.filter(item => item.id !== routeId)
      if (hooks.remove)
        await hooks.remove(routeId)
    },
  }
  return {
    client,
    calls,
    hooks,
    get routes() {
      return routes
    },
    set routes(value) {
      routes = value
    },
  }
}

function fixture({ seed = {}, environment = env, routes = [] } = {}) {
  environment = { ...environment }
  const memory = createFakeDb({
    [settings]: { domains: [host] },
    [`domain-registry/${host}`]: { domain: host, orgId: 'org', siteId: 'site', sitePath: settings },
    ...seed,
  })
  const api = provider(routes)
  let time = 1000
  const effects = []
  const hooks = {}
  const service = createRoutingService({
    db: memory.db,
    client: api.client,
    env: environment,
    now: () => time,
    readPages: async () => hooks.pages ? hooks.pages() : { active: true },
    ensurePages: async () => {
      effects.push(['ensurePages'])
      return { active: true }
    },
    refreshSite: async ({ orgId, siteId, touchedHosts }) => {
      effects.push(['refresh', `sites:${orgId}:${siteId}`, touchedHosts])
      if (hooks.refresh)
        return hooks.refresh({ orgId, siteId })
      const publication = await loadPublication(memory.db, orgId, siteId)
      const key = `sites:${orgId}:${siteId}`
      await completeSitePublication(memory.db, {
        siteKey: key,
        orgId,
        siteId,
        revision: publication?.revision || null,
        version: publication ? '1' : null,
        hosts: publication?.hosts || [],
        pageReceipts: {},
        theme: '',
        routingRevision: digest(await loadOwner(memory.db, host)),
      }, time)
      return {}
    },
    removePages: async (name) => {
      effects.push(['removePages', name])
      return { ok: true }
    },
  })
  const enqueue = async (options = {}) => {
    await enqueueRouting({ db: memory.db, hosts: [host], now: () => time, ...options })
    time += 4000
  }
  const acknowledge = async () => {
    const { destinations } = await readRoutingDestinations(memory.db, environment)
    for (const destination of destinations) {
      for (let i = 0; i < 30; i++) {
        const result = await deliverNext(memory.db, destination, {
          env: environment,
          now: time,
          fetchImpl: async (url, init) => {
            const payload = JSON.parse(init.body)
            effects.push(['ack', payload.siteKey, payload.sequence])
            return Response.json({ ok: true, eventId: payload.eventId, epoch: 1 })
          },
        })
        if (result.status === 'idle')
          break
        assert.equal(result.status, 'acknowledged')
      }
    }
  }
  return {
    ...memory,
    api,
    service,
    effects,
    hooks,
    enqueue,
    acknowledge,
    environment,
    advance: (ms = 300000) => {
      time += ms
    },
    now: () => time,
    state: () => memory.docs.get(jobPath(host)),
  }
}

test('configuration is opt-in and project/Worker are server-owned, not site fields', () => {
  assert.equal(routingConfiguration({}).enabled, false)
  assert.throws(() => routingConfiguration({ CMS_CACHE_ROUTING_ENABLED: 'true' }))
  assert.equal(routingConfiguration(env).worker, 'cache-worker')
  for (const invalid of ['localhost', '1.2.3.4', '[::1]', 'x.pages.dev', 'x.workers.dev', 'x.test', 'x.invalid', 'x.local'])
    assert.equal(publicHostname(invalid), '')
  assert.equal(publicHostname('HTTPS://BÜCHER.org.'), 'xn--bcher-kva.org')
  assert.ok(overlapsHost('*.example.org/*', 'www.example.org'))
  assert.ok(overlapsHost('*example.org/*', host))
  assert.equal(overlapsHost('other.org/*', host), false)
})

test('provider uses longest active account zone and requires proxied Pages CNAME', async () => {
  const calls = []
  let proxied = true
  const client = createCacheRouteClient({
    accountId: 'account',
    token: 'private-token',
    axios: {
      request: async (request) => {
        calls.push(request)
        let result
        if (request.url.endsWith('/zones'))
          result = [{ name: request.params.name, id: request.params.name, status: 'active', account: { id: 'account' } }]
        else result = [{ type: 'CNAME', content: 'front.pages.dev', proxied }]
        return { data: { success: true, result } }
      },
    },
  })
  assert.equal((await client.inspect('sub.example.org', 'front')).zoneId, 'sub.example.org')
  assert.equal(calls[0].params.name, 'sub.example.org')
  assert.ok(calls.every(call => call.timeout === 8000))
  proxied = false
  assert.equal((await client.inspect(host, 'front')).reason, 'dns-not-proxied-to-pages')
})

test('exclusions precede HTML route; omitted script is used for no-Worker rules', async () => {
  const payloads = []
  const client = createCacheRouteClient({
    accountId: 'a',
    token: 'secret',
    axios: {
      request: async (request) => {
        payloads.push(request.data)
        return { data: { success: true, result: {} } }
      },
    },
  })
  for (const rule of desiredRoutes(host, 'cache-worker')) await client.addRoute('zone', rule)
  assert.equal(payloads.length, 7)
  assert.ok(payloads.slice(0, -1).every(item => !Object.hasOwn(item, 'script')))
  assert.equal(payloads.at(-1).pattern, `${host}/*`)
  assert.equal(payloads.at(-1).script, 'cache-worker')
})

test('ensure is idempotent and adopts exact rollout rules without duplicate POSTs', async () => {
  const api = provider()
  const owned = []
  const save = async (rule) => {
    const index = owned.findIndex(item => item.pattern === rule.pattern)
    if (index === -1)
      owned.push(rule)
    else
      owned[index] = rule
  }
  const options = { client: api.client, host, worker: 'cache-worker', zoneId: 'zone', owned, check: async () => {}, save }
  assert.equal((await ensureRoutes(options)).status, 'active')
  assert.equal(api.calls.at(-1)[1], `${host}/*`)
  assert.equal(api.calls.length, 7)
  assert.equal((await ensureRoutes({ ...options, owned: [] })).status, 'active')
  assert.equal(api.calls.length, 7)
  assert.ok(owned.every(rule => rule.id))
})

test('uncertain POST is resolved by readback, retaining intent on an unverified outcome', async () => {
  const api = provider()
  api.hooks.add = async () => {
    throw new Error('lost response')
  }
  const saved = []
  assert.equal((await ensureRoutes({ client: api.client, host, worker: 'cache-worker', zoneId: 'zone', check: async () => {}, save: async rule => saved.push(rule) })).status, 'active')
  assert.equal(api.calls.length, 7)
  assert.equal(saved[0].id, '')
  assert.ok(saved.at(-1).id)
  const failed = provider()
  failed.client.addRoute = async () => {
    throw new Error('network')
  }
  const intent = []
  await assert.rejects(ensureRoutes({ client: failed.client, host, worker: 'cache-worker', zoneId: 'zone', check: async () => {}, save: async rule => intent.push(rule) }))
  assert.equal(intent.length, 1)
  assert.equal(intent[0].id, '')
})

test('other Workers, wildcard overlaps, custom paths and unowned bypasses are conflicts', async () => {
  for (const route of [{ pattern: `${host}/*`, script: 'other' }, { pattern: '*example.org/*', script: 'cache-worker' },
    { pattern: `${host}/special/*`, script: 'other' }, { pattern: `${host}/api/*` }]) {
    const api = provider([{ id: 'foreign', ...route }])
    const outcome = await ensureRoutes({ client: api.client, host, worker: 'cache-worker', zoneId: 'zone', check: async () => {}, save: async () => assert.fail('Conflict cannot be adopted') })
    assert.equal(outcome.status, 'conflict')
    assert.equal(api.calls.length, 0)
  }
})

test('cleanup deletes HTML first, verifies IDs and preserves unrelated/changed rules', async () => {
  const routes = desiredRoutes(host, 'cache-worker').map((rule, i) => ({ ...rule, id: String(i) }))
  const owned = routes.map(rule => ({ ...rule, zoneId: 'zone' }))
  const api = provider([...routes, { id: 'foreign', pattern: 'other.org/*', script: 'other' }])
  assert.equal((await removeRoutes({ client: api.client, owned, check: async () => {}, forget: async () => {} })).status, 'removed')
  assert.equal(api.calls[0][1], `${host}/*`)
  assert.equal(api.routes.length, 1)
  const changed = provider([{ id: '6', pattern: `${host}/*`, script: 'other' }])
  assert.equal((await removeRoutes({ client: changed.client, owned: [owned[6]], check: async () => {}, forget: async () => {} })).status, 'conflict')
  assert.equal(changed.calls.length, 0)
})

test('new sites register automatically and wait for real bootstrap/ACK before attachment', async () => {
  const f = fixture()
  await f.enqueue()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-publication-acknowledgement')
  assert.equal(f.api.calls.length, 0)
  const config = await readRoutingDestinations(f.db, env)
  assert.equal(config.destinations.length, 1)
  assert.equal(config.destinations[0].siteKey, siteKey)
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'active')
  assert.equal(f.api.routes.length, 7)
  assert.equal(f.state().rules.length, 7)
  assert.equal(f.docs.get(`domain-registry/${host}`).cacheRouting[host].status, 'active')
  assert.equal(f.docs.get(`domain-registry/${host}`).connectionStatus, undefined)
  await f.enqueue()
  f.advance()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-publication-acknowledgement')
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'active')
  assert.equal(f.api.calls.length, 7)
})

test('automatic streams keep receiving ordinary page publication fanout', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  const publication = { id: 'page-event', orgId: 'org', siteId: 'site', kind: 'page', docId: 'home', status: 'complete', receipt: 'sha256:new', canonicalKey: 'pages:org:site:home' }
  const { recordPath } = require('../helpers/cmsFrontCacheProtocol')
  f.docs.set(recordPath(publication.canonicalKey), publication)
  await fanoutPublication(f.db, publication, env)
  assert.ok([...f.docs.values()].some(doc => doc.payload?.checks.some(check => check.reader === 'page-receipt' && check.value === 'sha256:new')))
})

test('explicit disabled destinations win; a feature flag cannot silently override operator policy', async () => {
  const configured = {
    ...env,
    CMS_FRONT_CACHE_CONFIG: JSON.stringify({
      destinations: [{
        id: 'operator',
        siteKey,
        endpoint: env.HUB_INVALIDATION_URL,
        mode: 'disabled',
        secretEnv: 'HUB_INVALIDATION_SECRET',
      }],
    }),
  }
  const f = fixture({ environment: configured })
  await registerRoutingSite(f.db, siteKey, configured)
  assert.equal((await readRoutingDestinations(f.db, configured)).destinations[0].id, 'operator')
  await f.enqueue()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-publication-acknowledgement')
  assert.equal(f.api.calls.length, 0)
})

test('Pages activation, external DNS and permissions cannot trigger route writes', async () => {
  for (const mode of ['pages', 'dns', 'permission']) {
    const f = fixture()
    await f.enqueue()
    await f.service.reconcile(host)
    await f.acknowledge()
    f.advance()
    if (mode === 'pages')
      f.hooks.pages = async () => ({ active: false })
    if (mode === 'dns')
      f.api.hooks.inspect = async () => ({ status: 'unavailable', reason: 'dns-not-proxied-to-pages' })
    if (mode === 'permission')
      f.api.hooks.inspect = async () => {
        throw Object.assign(new Error('denied'), { response: { status: 403, data: { secret: 'must-not-be-stored' } } })
      }
    const result = await f.service.reconcile(host)
    assert.equal(result.status, 'unavailable')
    assert.equal(f.api.calls.length, 0)
    assert.ok(!JSON.stringify(f.state()).includes('must-not-be-stored'))
  }
})

test('unpublish purges former identity before removing routes, while retaining Pages', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  f.docs.delete(settings)
  await f.enqueue({ formerSiteKeys: [siteKey] })
  f.advance()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-former-site-purge')
  assert.equal(f.api.routes.length, 7)
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'removed')
  assert.equal(f.api.routes.length, 0)
  assert.equal(f.effects.some(item => item[0] === 'removePages'), false)
})

test('deletion cleanup survives deleted registry/source docs; Pages is removed after routes', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  f.docs.delete(settings)
  f.docs.delete(`domain-registry/${host}`)
  await f.enqueue({ formerSiteKeys: [siteKey], removePagesFor: siteKey })
  f.advance()
  await f.service.reconcile(host)
  assert.equal(f.effects.some(item => item[0] === 'removePages'), false)
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'removed')
  assert.equal(f.state().pagesRemovedFor, siteKey)
  assert.equal(f.api.routes.length, 0)
  assert.ok(f.effects.some(item => item[0] === 'removePages'))
})

test('reassignment purges old site, preserves new Pages ownership, and attaches only after new ACK', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  const nextPath = 'organizations/org/published-site-settings/next'
  f.docs.set(nextPath, { domains: [host] })
  f.docs.set(`domain-registry/${host}`, { domain: host, sitePath: nextPath })
  await f.enqueue({ formerSiteKeys: [siteKey], removePagesFor: siteKey })
  f.advance()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-former-site-purge')
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-publication-acknowledgement')
  assert.equal(f.api.routes.length, 0)
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'active')
  assert.equal(f.state().routedSiteKey, 'sites:org:next')
  assert.equal(f.effects.some(item => item[0] === 'removePages'), false)
})

test('ownership change during POST stops old work; durable intent cleans up uncertain old routes', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  let changed = false
  f.api.hooks.add = async () => {
    if (changed)
      return
    changed = true
    f.docs.delete(settings)
    f.docs.delete(`domain-registry/${host}`)
    await f.enqueue({ formerSiteKeys: [siteKey] })
  }
  assert.equal((await f.service.reconcile(host)).reason, 'ownership-changed')
  assert.equal(f.api.routes.length, 1)
  assert.equal(f.state().rules[0].id, '')
  const ready = f.state().readyAt
  assert.ok(ready < 1000000, 'old worker must not overwrite the newer request delay')
  f.advance()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'removed')
  assert.equal(f.api.routes.length, 0)
})

test('lease prevents an overlapping old/new worker and expires for crash recovery', async () => {
  const f = fixture()
  await f.enqueue()
  f.docs.set(jobPath(host), { ...f.state(), lease: 'other', leaseUntil: 99999999 })
  assert.equal((await f.service.reconcile(host)).status, 'deferred')
  assert.equal(f.effects.length, 0)
  f.advance(100000000)
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-publication-acknowledgement')
})

test('routing disabled stops attachment, but existing streams deliver final cleanup purges', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  const disabled = { ...env, CMS_CACHE_ROUTING_ENABLED: 'false' }
  const service = createRoutingService({
    db: f.db,
    client: f.api.client,
    env: disabled,
    now: f.now,
    readPages: async () => assert.fail('No attachment while disabled'),
    refreshSite: async () => ({}),
    removePages: async () => ({ ok: true }),
  })
  await f.enqueue()
  f.advance()
  assert.equal((await service.reconcile(host)).reason, 'awaiting-former-site-purge')
  assert.equal((await readRoutingDestinations(f.db, disabled)).destinations.length, 1)
  await f.acknowledge()
  f.advance()
  assert.equal((await service.reconcile(host)).status, 'disabled')
  assert.equal(f.api.routes.length, 0)
})

test('wrong-site or stale source checkpoints are never accepted as route readiness', async () => {
  const f = fixture()
  const result = await publicationAcknowledged({ db: f.db, siteKey, host, generation: 'g', destinations: [] })
  assert.equal(result, false)
  f.docs.set(sitePath(siteKey), { revision: 'obsolete', publicationSequence: 1 })
  assert.equal(await publicationAcknowledged({ db: f.db, siteKey, host, generation: 'g', destinations: [] }), false)
  assert.equal(f.api.calls.length, 0)
})

test('emulator cannot attach or clean up production routes even if production flags are loaded', async () => {
  const environment = { ...env, FUNCTIONS_EMULATOR: 'true' }
  assert.equal(routingConfiguration(environment).enabled, false)
  const service = createRoutingService({
    env: environment,
    db: {
      doc() {
        assert.fail('No emulator routing work')
      },
    },
  })
  assert.equal((await service.reconcile(host)).reason, 'emulator')
  assert.deepEqual(await service.drain(), [])
})

test('unpublishing can adopt and remove manually installed rollout routes after final purge', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.api.routes = desiredRoutes(host, 'cache-worker').map((rule, index) => ({ ...rule, id: `manual-${index}` }))
  f.docs.delete(settings)
  await f.enqueue({ formerSiteKeys: [siteKey] })
  f.advance()
  assert.equal((await f.service.reconcile(host)).reason, 'awaiting-former-site-purge')
  assert.equal(f.state().rules.length, 7)
  await f.acknowledge()
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'removed')
  assert.equal(f.api.routes.length, 0)
})

test('cleanup retains the exact remaining ledger when a DELETE fails and retries safely', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  f.docs.delete(settings)
  await f.enqueue({ formerSiteKeys: [siteKey] })
  f.advance()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  const remove = f.api.client.removeRoute
  let count = 0
  f.api.client.removeRoute = async (...args) => {
    if (++count === 2)
      throw new Error('provider unavailable')
    return remove(...args)
  }
  assert.equal((await f.service.reconcile(host)).reason, 'provider-retry')
  assert.equal(f.api.calls.at(-1)[1], `${host}/*`)
  assert.equal(f.state().rules.length, 6)
  assert.equal(f.api.routes.length, 6)
  f.advance()
  assert.equal((await f.service.reconcile(host)).status, 'removed')
  assert.equal(f.api.routes.length, 0)
})

test('changing destination endpoint blocks migration rather than purging only the new receiver', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  f.docs.delete(settings)
  f.environment.HUB_INVALIDATION_URL = 'https://new.example.org/_edge/cache/invalidate'
  await f.enqueue({ formerSiteKeys: [siteKey] })
  f.advance()
  assert.equal((await f.service.reconcile(host)).reason, 'former-destination-changed')
  assert.equal(f.api.routes.length, 7)
  f.environment.HUB_INVALIDATION_URL = env.HUB_INVALIDATION_URL
})

test('recreated IDs and duplicate equivalent routes cannot be silently deleted', async () => {
  for (const routes of [[{ id: 'replacement', pattern: `${host}/*`, script: 'cache-worker' }],
    [{ id: 'old', pattern: `${host}/*`, script: 'cache-worker' }, { id: 'duplicate', pattern: `${host}/*`, script: 'cache-worker' }]]) {
    const api = provider(routes)
    const result = await removeRoutes({
      client: api.client,
      owned: [{ id: 'old', zoneId: 'zone', pattern: `${host}/*`, script: 'cache-worker' }],
      check: async () => {},
      forget: async () => assert.fail('Do not forget unresolved ownership'),
    })
    assert.equal(result.status, 'conflict')
    assert.equal(api.calls.length, 0)
  }
})

test('missing permissions get separate routing telemetry without changing active Pages status', async () => {
  const f = fixture({ seed: { [`domain-registry/${host}`]: { domain: host, sitePath: settings, connectionStatus: 'active' } } })
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  f.api.hooks.inspect = async () => {
    throw Object.assign(new Error('token-secret'), { response: { status: 403 } })
  }
  assert.equal((await f.service.reconcile(host)).reason, 'provider-permission-unavailable')
  const registry = f.docs.get(`domain-registry/${host}`)
  assert.equal(registry.connectionStatus, 'active')
  assert.equal(registry.cacheRouting[host].reason, 'provider-permission-unavailable')
  assert.ok(!JSON.stringify(registry).includes('token-secret'))
})

test('a current owner recovers a Pages binding lost to an old uncertain provider delete', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  f.hooks.pages = async () => ({ status: 'missing', active: false })
  assert.equal((await f.service.reconcile(host)).status, 'active')
  assert.ok(f.effects.some(effect => effect[0] === 'ensurePages'))
  assert.equal(f.api.routes.length, 7)
})

test('a more specific active zone cleans up the previous-zone ledger before new attachment', async () => {
  const f = fixture()
  await f.enqueue()
  await f.service.reconcile(host)
  await f.acknowledge()
  f.advance()
  await f.service.reconcile(host)
  f.advance(3600001)
  f.api.hooks.inspect = async () => ({ status: 'eligible', zoneId: 'more-specific' })
  assert.equal((await f.service.reconcile(host)).status, 'active')
  assert.equal(f.state().rules.length, 7)
  assert.ok(f.state().rules.every(rule => rule.zoneId === 'more-specific'))
  assert.equal(f.api.calls[7][0], 'remove')
  assert.equal(f.api.calls[7][1], `${host}/*`)
})

test('cleanup intent retains its originating Pages project and survives ordinary requeues', async () => {
  const f = fixture()
  await f.enqueue({ removePagesFor: siteKey, formerSiteKeys: [siteKey], pagesProject: 'original-project' })
  assert.equal(f.state().removePagesProject, 'original-project')
  await f.enqueue()
  assert.equal(f.state().removePagesProject, 'original-project')
  assert.equal(f.state().removePagesFor, siteKey)
})
