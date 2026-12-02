const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { createRequire } = require('node:module')
const protocol = require('../helpers/cmsFrontCacheProtocol')
const store = require('../helpers/cmsFrontCacheStore')
const authority = require('../helpers/cmsFrontCacheAuthority')
const {
  finishMirror,
  fanoutPublication,
} = require('../kv/frontCachePublication')
const {
  loadPublication,
  normalizeHostname,
  servedHosts,
  reconcileSiteResolution,
} = require('../kv/siteResolution')
const { createFakeDb } = require('./support/fakeFirestore.cjs')
const key = 'sites:org:site'
const settings = 'organizations/org/published-site-settings/site'
const pagePath = 'organizations/org/sites/site/published/home'
const secret = 'a-server-only-secret-with-at-least-32-characters'
const destination = {
  id: 'front',
  siteKey: key,
  endpoint: 'https://front.example.com/_edge/cache/invalidate',
  secretEnv: 'FRONT_SECRET',
  mode: 'prelaunch',
}
const logger = { error() {}, warn() {}, log() {} }
const describe = (changes = {}) =>
  protocol.publicDescriptor(
    protocol.describePublication({
      canonicalKey: 'pages:org:site:home',
      sourceState: { path: pagePath, exists: true, updateTimeMs: 1 },
      serialized: JSON.stringify({ version: 2, title: 'Published' }),
      eventId: 'event-1',
      ...changes,
    }),
  )
const site = {
  siteKey: key,
  orgId: 'org',
  siteId: 'site',
  revision: 'sha256:site',
  version: '1',
  hosts: ['example.com'],
  theme: '',
  menus: {},
  pageReceipts: {},
  settingsReceipt: 'sha256:settings',
}
const env = { FRONT_SECRET: secret }
const ack = payload =>
  Response.json({ ok: true, eventId: payload.eventId, epoch: 1 })

test('only published CMS paths or explicitly public org collections are tracked', () => {
  for (const collection of ['pages', 'posts', 'users', 'contacts']) {
    assert.equal(
      protocol.describePublication({
        canonicalKey: `${collection}:org:site:home`,
        sourceState: {
          path: `organizations/org/sites/site/${collection}/home`,
          exists: true,
        },
        serialized: '{}',
      }),
      null,
    )
  }
  assert.equal(
    protocol.describePublication({
      canonicalKey: 'contacts:org:id',
      sourceState: { path: 'organizations/org/contacts/id', exists: true },
      serialized: '{}',
      publicCollection: true,
    }),
    null,
  )
  assert.ok(
    protocol.describePublication({
      canonicalKey: 'listings:org:id',
      sourceState: { path: 'organizations/org/listings/id', exists: true },
      serialized: '{}',
      publicCollection: true,
    }),
  )
  assert.equal(
    protocol.describePublication({
      canonicalKey: 'listings:org:id',
      sourceState: { path: 'organizations/org/listings/id', exists: true },
      serialized: '{}',
    }),
    null,
  )
})

test('existing public fields and numeric versions survive additive receipt stamping', () => {
  const original = { version: 7, content: [{ title: 'A' }], menus: { x: [] } }
  const described = protocol.describePublication({
    canonicalKey: 'pages:org:site:home',
    sourceState: { path: pagePath, exists: true },
    serialized: JSON.stringify(original),
    eventId: 'x',
  })
  const stamped = JSON.parse(described.serialized)
  assert.equal(stamped.version, 7)
  assert.equal(stamped.publicationRevision, protocol.revision(original))
  delete stamped.publicationRevision
  assert.deepEqual(stamped, original)
  assert.equal(
    protocol.describePublication({
      canonicalKey: 'pages:org:site:home',
      sourceState: { path: pagePath, exists: false },
      eventId: 'delete',
    }).receipt,
    null,
  )
})

test('configuration is server-owned, HTTPS-only, unique and disabled/prelaunch/active are explicit', () => {
  assert.deepEqual(protocol.readConfiguration({}), {
    destinations: [],
    authorities: [],
  })
  assert.equal(
    protocol.readConfiguration({
      CMS_FRONT_CACHE_CONFIG: JSON.stringify({ destinations: [destination] }),
    }).destinations.length,
    1,
  )
  for (const changes of [
    { endpoint: 'http://front.example.com/_edge/cache/invalidate' },
    { endpoint: 'https://localhost/_edge/cache/invalidate' },
    {
      endpoint: 'https://user:secret@front.example.com/_edge/cache/invalidate',
    },
    { mode: 'enabled' },
    { siteKey: 'sites:other' },
    { secretEnv: 'plaintext-secret' },
  ])
    assert.throws(() =>
      protocol.readConfiguration({
        CMS_FRONT_CACHE_CONFIG: JSON.stringify({
          destinations: [{ ...destination, ...changes }],
        }),
      }),
    )
  assert.throws(() =>
    protocol.readConfiguration({
      CMS_FRONT_CACHE_CONFIG: JSON.stringify({
        destinations: [destination, destination],
      }),
    }),
  )
  assert.equal(protocol.secretMatches(secret, secret), true)
  assert.equal(protocol.secretMatches('wrong', secret), false)
  assert.equal(protocol.secretMatches('', ''), false)
})

test('destination endpoints and secret references resolve per Hub without activating delivery', async () => {
  const { endpoint: _endpoint, secretEnv: _secretEnv, ...entry } = destination
  const config = { destinations: [{ ...entry, mode: 'disabled' }] }
  const env = {
    CMS_FRONT_CACHE_CONFIG: JSON.stringify(config),
    HUB_INVALIDATION_URL: 'https://one.example.com/_edge/cache/invalidate',
    HUB_INVALIDATION_SECRET: secret,
  }
  const first = protocol.readConfiguration(env).destinations[0]
  const second = protocol.readConfiguration({ ...env, HUB_INVALIDATION_URL: 'https://two.example.com/_edge/cache/invalidate' }).destinations[0]
  assert.notEqual(first.endpoint, second.endpoint)
  assert.equal(first.secretEnv, 'HUB_INVALIDATION_SECRET')
  assert.equal(first.mode, 'disabled')
  assert.equal(JSON.stringify(first).includes(secret), false)
  assert.equal(config.destinations[0].endpoint, undefined)
  assert.deepEqual(protocol.readConfiguration({ HUB_INVALIDATION_URL: env.HUB_INVALIDATION_URL, HUB_INVALIDATION_SECRET: secret }).destinations, [])
  const f = createFakeDb()
  assert.equal((await store.deliverNext(f.db, first, { env, fetchImpl: () => assert.fail('Disabled destinations must not send') })).status, 'disabled')
  assert.equal(f.writes.length, 0)
  const enabled = { ...first, mode: 'prelaunch' }
  const ready = createFakeDb({ [protocol.sitePath(key)]: site })
  await store.queueDelivery(ready.db, describe(), enabled, 1)
  const outcome = await store.deliverNext(ready.db, enabled, {
    env,
    now: 2,
    fetchImpl: async (url, request) => {
      assert.equal(url, env.HUB_INVALIDATION_URL)
      assert.equal(request.headers.Authorization, `Bearer ${env.HUB_INVALIDATION_SECRET}`)
      return ack(JSON.parse(request.body))
    },
  })
  assert.equal(outcome.status, 'acknowledged')
})

test('explicit endpoint environment references are validated and legacy literal URLs still work', () => {
  const { endpoint: _endpoint, ...entry } = destination
  const env = {
    CMS_FRONT_CACHE_CONFIG: JSON.stringify({ destinations: [{ ...entry, endpointEnv: 'OTHER_FRONT_URL' }] }),
    OTHER_FRONT_URL: destination.endpoint,
  }
  assert.equal(protocol.readConfiguration(env).destinations[0].endpoint, destination.endpoint)
  assert.equal(protocol.readConfiguration({ CMS_FRONT_CACHE_CONFIG: JSON.stringify({ destinations: [destination] }) }).destinations[0].endpoint, destination.endpoint)
  for (const endpoint of [undefined, '', 'http://front.example.com/_edge/cache/invalidate', 'https://user:credential@front.example.com/_edge/cache/invalidate', 'https://localhost/_edge/cache/invalidate', 'https://front.example.com/wrong']) {
    assert.throws(() => protocol.readConfiguration({ ...env, OTHER_FRONT_URL: endpoint }), /^Error: Invalid front cache endpoint$/)
  }
  for (const changes of [{ endpointEnv: 'invalid-ref' }, { endpointEnv: 'OTHER_FRONT_URL', endpoint: destination.endpoint }]) {
    assert.throws(() => protocol.readConfiguration({ ...env, CMS_FRONT_CACHE_CONFIG: JSON.stringify({ destinations: [{ ...entry, ...changes }] }) }))
  }
})

test('pending preparation never creates deliverable work; success atomically checkpoints ready work', async () => {
  const f = createFakeDb()
  const publication = describe()
  await store.preparePublication(f.db, publication, 1)
  assert.equal(
    f.docs.get(protocol.publicationPath(publication.id)).status,
    'pending',
  )
  assert.equal(
    f.docs.get(protocol.publicationPath(publication.id)).fanout,
    true,
  )
  assert.equal(
    f.docs.has(protocol.recordPath(publication.canonicalKey)),
    false,
  )
  const marker = {
    opts: {
      metadata: {
        scope: 'pages:org:site',
        shard: 4,
        generation: 'exact-written-generation',
      },
    },
  }
  await store.completePublication(f.db, publication, marker, 2)
  assert.equal(
    f.docs.get(protocol.recordPath(publication.canonicalKey)).receipt,
    publication.receipt,
  )
  assert.equal(
    f.docs.get(`${protocol.scopePath('pages:org:site')}/shards/004`).generation,
    'exact-written-generation',
  )
  await store.completePublication(
    f.db,
    publication,
    {
      opts: {
        metadata: {
          scope: 'pages:org:site',
          shard: 4,
          generation: 'different',
        },
      },
    },
    3,
  )
  assert.equal(
    f.docs.get(`${protocol.scopePath('pages:org:site')}/shards/004`).generation,
    'exact-written-generation',
  )
})

test('late older completions do not roll back the canonical public receipt', async () => {
  const f = createFakeDb()
  const old = describe()
  const newer = describe({
    sourceState: { path: pagePath, exists: true, updateTimeMs: 2 },
    eventId: 'new',
    serialized: '{"version":3}',
  })
  await store.completePublication(f.db, newer)
  await store.completePublication(f.db, old)
  assert.equal(
    f.docs.get(protocol.recordPath(old.canonicalKey)).receipt,
    newer.receipt,
  )
  assert.equal(
    f.docs.get(protocol.publicationPath(old.id)).status,
    'superseded',
  )
})

test('bookkeeping failure cannot fail a successful mirror and queues a metadata-only completion retry', async () => {
  const f = createFakeDb({ [pagePath]: { version: 2 } })
  const publication = describe({
    sourceState: { path: pagePath, exists: true, updateTimeMs: null },
  })
  const queued = []
  f.db.runTransaction = async () => {
    throw new Error('Firestore temporarily unavailable')
  }
  await finishMirror({
    db: f.db,
    logger,
    publication,
    marker: null,
    enqueue: async job => queued.push(job),
  })
  assert.equal(queued[0].op, 'completeFrontCachePublication')
  assert.equal(JSON.stringify(queued).includes('Published'), false)
  await finishMirror({
    db: f.db,
    logger,
    publication,
    marker: null,
    enqueue: async () => {
      throw new Error('also unavailable')
    },
  })
})

test('no destination is a safe no-op; fanout waits for a completed site checkpoint', async () => {
  const f = createFakeDb()
  const publication = describe()
  await store.completePublication(f.db, publication)
  await fanoutPublication(
    f.db,
    f.docs.get(protocol.publicationPath(publication.id)),
    {},
  )
  assert.equal(
    f.docs.get(protocol.publicationPath(publication.id)).fanout,
    true,
  )
  assert.equal(
    (await store.queueDelivery(f.db, publication, destination)).status,
    'waiting-for-site-checkpoint',
  )
  assert.equal(
    [...f.docs.keys()].some(path =>
      path.startsWith('cms-front-cache-deliveries/'),
    ),
    false,
  )
})

test('jobs are idempotent, full-site scoped, sequential, and never contain secrets or content', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  const first = describe()
  assert.equal(
    (await store.queueDelivery(f.db, first, destination, 1)).status,
    'queued',
  )
  assert.equal(
    (await store.queueDelivery(f.db, first, destination, 2)).status,
    'already-queued',
  )
  const second = describe({ eventId: 'second', serialized: '{"version":3}' })
  await store.queueDelivery(f.db, second, destination, 3)
  const stream = f.docs.get(protocol.streamPath('front', key))
  assert.equal(stream.sequence, 2)
  const jobs = [...f.docs.values()].filter(
    doc => doc.payload?.source === 'hub',
  )
  assert.deepEqual(
    jobs.map(job => job.payload.sequence),
    [1, 2],
  )
  assert.equal(jobs[0].payload.checks[0].reader, 'site-revision')
  assert.equal(JSON.stringify(jobs).includes(secret), false)
  assert.equal(JSON.stringify(jobs).includes('Published'), false)
})

test('bootstrap requires every known page receipt and splits complete receipts into bounded ordered jobs', async () => {
  const receipts = {}
  const seed = {}
  for (let i = 0; i < 110; i++) {
    const docId = `p${i}`
    const receipt = protocol.revision({ i })
    receipts[docId] = receipt.slice(7)
    const canonicalKey = `pages:org:site:${docId}`
    seed[protocol.recordPath(canonicalKey)] = {
      orgId: 'org',
      siteId: 'site',
      kind: 'page',
      docId,
      canonicalKey,
      receipt,
      status: 'complete',
    }
  }
  const f = createFakeDb({
    ...seed,
    [protocol.sitePath(key)]: { ...site, pageReceipts: receipts },
  })
  const absent = protocol.recordPath('pages:org:site:p0')
  const saved = f.docs.get(absent)
  f.docs.delete(absent)
  assert.equal(
    (await store.queueDelivery(f.db, describe(), destination)).status,
    'waiting-for-bootstrap',
  )
  f.docs.set(absent, saved)
  const result = await store.queueDelivery(f.db, describe(), destination)
  assert.equal(result.ids.length, 2)
  const stream = f.docs.get(protocol.streamPath('front', key))
  assert.equal(stream.bootstrapThrough, 2)
  assert.ok(
    result.ids.every(
      id =>
        f.docs.get(`cms-front-cache-deliveries/${id}`).payload.checks.length
        <= 100,
    ),
  )
})

test('prelaunch 404 is observable and harmless, preserves exact payload and never skips the first sequence', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  const publication = describe()
  await store.queueDelivery(f.db, publication, destination, 1)
  await store.queueDelivery(
    f.db,
    describe({ eventId: 'second' }),
    destination,
    1,
  )
  const requests = []
  const options = {
    env,
    now: 2,
    fetchImpl: async (_url, init) => {
      requests.push(init.body)
      return new Response('', { status: 404 })
    },
  }
  assert.equal(
    (await store.deliverNext(f.db, destination, options)).status,
    'awaiting-frontend',
  )
  assert.equal(f.docs.get(protocol.streamPath('front', key)).acknowledged, 0)
  assert.equal(
    (await store.deliverNext(f.db, destination, { ...options, now: 3 })).status,
    'idle',
  )
  await store.deliverNext(f.db, destination, {
    ...options,
    now: 1000000,
    fetchImpl: async (_url, init) => {
      requests.push(init.body)
      return ack(JSON.parse(init.body))
    },
  })
  assert.equal(requests[0], requests[1])
  assert.equal(f.docs.get(protocol.streamPath('front', key)).acknowledged, 1)
})

for (const status of [400, 401, 403, 404, 409, 413])
  test(`active ${status} blocks delivery without discarding or advancing work`, async () => {
    const f = createFakeDb({ [protocol.sitePath(key)]: site })
    await store.queueDelivery(f.db, describe(), destination, 1)
    const result = await store.deliverNext(
      f.db,
      { ...destination, mode: 'active' },
      { env, now: 2, fetchImpl: async () => new Response('', { status }) },
    )
    assert.equal(result.status, 'blocked')
    assert.equal(f.docs.get(protocol.streamPath('front', key)).acknowledged, 0)
  })

test('5xx, network errors and failed ACKs cannot acknowledge a purge', async () => {
  for (const respond of [
    async () => new Response('', { status: 503 }),
    async () => {
      throw new Error('network')
    },
    async () => Response.json({ ok: true, eventId: 'wrong', epoch: 1 }),
  ]) {
    const f = createFakeDb({ [protocol.sitePath(key)]: site })
    await store.queueDelivery(f.db, describe(), destination, 1)
    await store.deliverNext(f.db, destination, {
      env,
      now: 2,
      fetchImpl: respond,
    })
    assert.equal(f.docs.get(protocol.streamPath('front', key)).acknowledged, 0)
  }
})

test('concurrent delivery attempts are leased and a changed destination cannot receive an old job', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  await store.queueDelivery(f.db, describe(), destination, 1)
  let release, entered
  const waiting = new Promise((resolve) => {
    release = resolve
  })
  const started = new Promise((resolve) => {
    entered = resolve
  })
  const first = store.deliverNext(f.db, destination, {
    env,
    now: 2,
    fetchImpl: async (_url, init) => {
      entered()
      await waiting
      return ack(JSON.parse(init.body))
    },
  })
  await started
  assert.equal(
    (await store.deliverNext(f.db, destination, { env, now: 3 })).status,
    'idle',
  )
  release()
  await first
  await store.queueDelivery(
    f.db,
    describe({ eventId: 'next' }),
    destination,
    4,
  )
  let called = false
  const changed = await store.deliverNext(
    f.db,
    {
      ...destination,
      endpoint: 'https://other.example.com/_edge/cache/invalidate',
    },
    {
      env,
      now: 5,
      fetchImpl: async () => {
        called = true
      },
    },
  )
  assert.equal(changed.status, 'blocked')
  assert.equal(called, false)
})

test('re-enabling a destination bootstraps current receipts without resetting sequence history', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  await store.bootstrapDestination(f.db, destination)
  await store.deliverNext(f.db, destination, {
    env,
    fetchImpl: async (_url, init) => ack(JSON.parse(init.body)),
  })
  const state = f.docs.get(protocol.streamPath('front', key))
  assert.equal(state.acknowledged, 1)
  await store.bootstrapDestination(f.db, {
    ...destination,
    bootstrapId: 'after-prelaunch',
  })
  assert.equal(f.docs.get(protocol.streamPath('front', key)).sequence, 2)
  assert.equal(
    f.docs.get(protocol.streamPath('front', key)).bootstrapThrough,
    2,
  )
})

test('unrelated sites without checkpoints cannot stall another site fanout', async () => {
  const f = createFakeDb()
  assert.equal(
    (
      await store.queueDelivery(f.db, describe(), {
        ...destination,
        siteKey: 'sites:another:org',
      })
    ).status,
    'unrelated',
  )
})

test('superseded fanout cannot send an older receipt after the newer one', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  const old = describe()
  const current = describe({
    eventId: 'new',
    serialized: '{"version":9}',
    sourceState: { path: pagePath, exists: true, updateTimeMs: 3 },
  })
  await store.completePublication(f.db, old)
  await store.completePublication(f.db, current)
  await fanoutPublication(f.db, f.docs.get(protocol.publicationPath(old.id)), {
    CMS_FRONT_CACHE_CONFIG: JSON.stringify({ destinations: [destination] }),
  })
  assert.equal(f.docs.get(protocol.publicationPath(old.id)).fanout, true)
  assert.equal(f.docs.has(protocol.streamPath('front', key)), false)
})

test('fanout rechecks the current receipt inside its sequence transaction', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  const old = describe()
  await store.completePublication(f.db, old)
  const oldJob = f.docs.get(protocol.publicationPath(old.id))
  f.hooks.beforeTransactionGet = (path) => {
    if (path === protocol.recordPath(old.canonicalKey))
      f.docs.set(path, { ...oldJob, id: 'newer-publication', receipt: 'sha256:newer' })
  }
  assert.equal((await store.queueDelivery(f.db, oldJob, destination)).status, 'superseded')
  assert.equal(f.docs.has(protocol.streamPath('front', key)), false)
})

test('a changed site checkpoint cannot allocate an event from an obsolete bootstrap snapshot', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  f.hooks.beforeTransactionGet = (path) => {
    if (path === protocol.sitePath(key))
      f.docs.set(path, { ...site, revision: 'sha256:newer' })
  }
  assert.equal((await store.queueDelivery(f.db, describe(), destination)).status, 'waiting-for-site-checkpoint')
  assert.equal(f.docs.has(protocol.streamPath('front', key)), false)
})

test('late site bookkeeping retries cannot restore an obsolete routing checkpoint', async () => {
  const f = createFakeDb({
    [protocol.sitePath(key)]: { ...site, routingRevision: 'current' },
    'cms-site-resolution/checkpoint': { frontCacheCompletionId: 'new', pendingHosts: [] },
  })
  await store.completeSitePublication(f.db, {
    ...site, routingRevision: 'obsolete', completionId: 'old', checkpointPath: 'cms-site-resolution/checkpoint',
  })
  assert.equal(f.docs.get(protocol.sitePath(key)).routingRevision, 'current')
})

test('authority transport rejects anonymous, malformed and cross-site requests before any reads', async () => {
  const env = {
    AUTHORITY_SECRET: secret,
    CMS_FRONT_CACHE_CONFIG: JSON.stringify({
      authorities: [
        { id: 'front', secretEnv: 'AUTHORITY_SECRET', sites: [key] },
      ],
    }),
  }
  const exported = {}
  const module = { exports: exported }
  vm.runInNewContext(
    fs.readFileSync(path.resolve(__dirname, '../cmsFrontCache.js'), 'utf8'),
    {
      module,
      exports: exported,
      process: { env },
      Buffer,
      Date,
      require: (name) => {
        if (name === './config.js')
          return {
            logger,
            db: {},
            onRequest: (_options, handler) => handler,
            onSchedule: () => null,
            onDocumentWritten: () => null,
          }
        if (name === './helpers/cmsFrontCacheProtocol')
          return {
            ...protocol,
            readConfiguration: () => protocol.readConfiguration(env),
          }
        if (name === './helpers/cmsFrontCacheAuthority')
          return authority
        return {}
      },
    },
  )
  const run = async (overrides) => {
    const headers = {}
    const result = { code: 0, value: null }
    const response = {
      set: value => Object.assign(headers, value),
      status: (code) => {
        result.code = code
        return response
      },
      json: (value) => {
        result.value = value
        return response
      },
    }
    const request = {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}` },
      body: {
        schemaVersion: 1,
        siteKey: key,
        host: 'example.com',
        path: '/',
        scopes: ['site'],
      },
      ...overrides,
    }
    await exported.publishedVersions(request, response)
    assert.equal(headers['Cache-Control'], 'private, no-store')
    assert.equal(headers['Cloudflare-CDN-Cache-Control'], 'no-store')
    assert.equal(JSON.stringify(result).includes(secret), false)
    return result.code
  }
  assert.equal(await run({ headers: {} }), 401)
  assert.equal(await run({ method: 'GET' }), 405)
  assert.equal(await run({ body: {} }), 400)
  assert.equal(
    await run({
      body: {
        schemaVersion: 1,
        siteKey: 'sites:other:site',
        host: 'example.com',
        path: '/',
        scopes: ['site'],
      },
    }),
    403,
  )
})

test('collection authority fails closed until bootstrap and projection are explicitly verified', async () => {
  const f = createFakeDb()
  assert.equal(await authority.collectionFingerprint(f.db, []), '0')
  assert.equal(
    await authority.collectionFingerprint(f.db, ['posts:org:site']),
    null,
  )
  f.docs.set(protocol.scopePath('posts:org:site'), {
    coverage: 'verified',
    projectionReady: true,
  })
  f.docs.set(`${protocol.scopePath('posts:org:site')}/shards/002`, {
    generation: 'existing-marker-value',
  })
  const vector = [
    {
      scope: 'posts:org:site',
      generations: ['shard:002=existing-marker-value'],
    },
  ]
  assert.equal(
    await authority.collectionFingerprint(f.db, ['posts:org:site']),
    protocol.digest(protocol.stable(vector)),
  )
})

test('source coverage recognizes active sources and refuses unknown, API, or token-escaping scopes', () => {
  const page = {
    templateVersion: 2,
    template: '{{#for p in source("items")}}{{ p.title }}{{/for}}',
    dataSources: {
      items: { collection: { path: 'posts', uniqueKey: '{orgId}:{siteId}' } },
      unused: { api: 'https://unused.example' },
    },
  }
  assert.deepEqual(authority.collectionDependencies(page, 'org', 'site'), {
    scopes: ['posts:org:site'],
    unsupported: false,
  })
  assert.equal(
    authority.collectionDependencies(
      { ...page, dataSources: { items: { api: 'https://api.example' } } },
      'org',
      'site',
    ).unsupported,
    true,
  )
  assert.equal(
    authority.collectionDependencies(
      {
        ...page,
        dataSources: {
          items: { collection: { path: 'posts', uniqueKey: 'other:site' } },
        },
      },
      'org',
      'site',
    ).unsupported,
    true,
  )
})

async function authorityFixture() {
  const f = createFakeDb({
    [settings]: {
      version: 1,
      domains: ['example.com'],
      menus: { 'Site Root': [{ item: 'home', name: 'home' }] },
    },
    [pagePath]: { version: 2, content: [] },
    'domain-registry/example.com': {
      domain: 'example.com',
      sitePath: settings,
      orgId: 'org',
      siteId: 'site',
    },
  })
  const kv = {
    get: async () => null,
    put: async () => {},
    del: async () => {},
  }
  await reconcileSiteResolution({ db: f.db, kv, orgId: 'org', siteId: 'site' })
  const publication = describe({
    serialized: JSON.stringify(f.docs.get(pagePath)),
  })
  await store.completePublication(f.db, publication)
  const { pageRoutePath } = await import('../helpers/cmsOperations.mjs')
  const input = {
    schemaVersion: 1,
    host: 'www.example.com',
    siteKey: key,
    path: '/',
    scopes: ['site', 'page', 'dynamic', 'collections', 'source:site-revision'],
  }
  const read = changes =>
    authority.readPublishedVersions({
      db: f.db,
      input: { ...input, ...changes },
      loadPublication,
      normalizeHostname,
      servedHosts,
      pageRoutePath,
    })
  return { ...f, read, input }
}

test('authority reads committed Firestore state, validates routing/ownership and never reads KV', async () => {
  const f = await authorityFixture()
  const result = await f.read()
  assert.equal(result.complete, true)
  assert.equal(result.versions.page, '2')
  assert.equal(result.versions.collections, '0')
  f.docs.set('domain-registry/www.example.com', {
    sitePath: 'organizations/other/published-site-settings/site',
    domain: 'www.example.com',
  })
  assert.equal((await f.read()).complete, false)
})

test('authority never labels new/unmirrored page bytes, missing receipts or external versions current', async () => {
  const f = await authorityFixture()
  assert.equal(
    (await f.read({ scopes: ['site', 'source:external-generation'] })).complete,
    false,
  )
  assert.equal((await f.read({ path: '/not-a-page/' })).complete, false)
  f.docs.get(pagePath).title = 'Saved publicly but KV not finished'
  assert.equal((await f.read()).complete, false)
  assert.throws(() =>
    authority.validateVersionRequest({
      ...f.input,
      path: '//elsewhere.example/',
    }),
  )
  assert.throws(() =>
    authority.validateVersionRequest({
      ...f.input,
      siteKey: 'sites:org:../other',
    }),
  )
})

function loadKvModule(file, db, kv) {
  const filename = path.resolve(__dirname, `../kv/${file}.js`)
  const localRequire = createRequire(filename)
  const module = { exports: {} }
  vm.runInNewContext(
    fs.readFileSync(filename, 'utf8'),
    {
      module,
      exports: module.exports,
      process: { env: {} },
      console,
      Buffer,
      require: name =>
        name === '../config.js'
          ? {
              db,
              logger,
              onDocumentWritten: (_options, callback) => callback,
              onMessagePublished: (_options, callback) => callback,
              Firestore: { FieldValue: { serverTimestamp: () => 1 } },
            }
          : name === './kvClient'
            ? kv
            : localRequire(name),
    },
  )
  return module.exports
}

test('real mirror hook stamps only public records, then checkpoints after canonical and generation writes', async () => {
  const f = createFakeDb({ [pagePath]: { version: 2, title: 'Public' } })
  const written = []
  const kv = {
    put: async (key, value) => {
      written.push({ key, value })
      if (key.startsWith('kv-version:'))
        assert.equal(f.docs.has(protocol.recordPath('pages:org:site:home')), false)
    },
  }
  const handler = loadKvModule('kvMirror', f.db, kv).createKvMirrorHandler({
    document: pagePath,
    makeCanonicalKey: () => 'pages:org:site:home',
  })
  const snapshot = await f.db.doc(pagePath).get()
  await handler({ id: 'event', params: {}, data: { after: snapshot } })
  assert.equal(JSON.parse(written[0].value).version, 2)
  assert.match(JSON.parse(written[0].value).publicationRevision, /^sha256:/)
  assert.equal(
    f.docs.get(protocol.recordPath('pages:org:site:home')).status,
    'complete',
  )
  assert.equal([...f.docs.keys()].some(key => key.startsWith('topic-queue/')), false)
})

test('failed canonical writes stay pending; the existing finalization retry completes receipt tracking', async () => {
  const f = createFakeDb({ [pagePath]: { version: 2, title: 'Public' } })
  let unavailable = true
  const written = []
  const kv = {
    put: async (key, value) => {
      if (unavailable)
        throw new Error('KV unavailable')
      written.push({ key, value })
    },
  }
  const handler = loadKvModule('kvMirror', f.db, kv).createKvMirrorHandler({
    document: pagePath,
    makeCanonicalKey: () => 'pages:org:site:home',
  })
  await handler({ id: 'event', params: {}, data: { after: await f.db.doc(pagePath).get() } })
  const pending = [...f.docs.entries()].find(([key]) => key.startsWith('cms-front-cache-publications/'))[1]
  assert.equal(pending.status, 'pending')
  assert.equal(f.docs.has(protocol.recordPath('pages:org:site:home')), false)
  const payload = [...f.docs.entries()].find(([key]) => key.startsWith('topic-queue/'))[1].payload
  assert.equal(payload.op, 'finalizeMirror')
  assert.equal(payload.versionOperation.publication.id, pending.id)
  unavailable = false
  await loadKvModule('kvRetryWorker', f.db, kv).kvMirrorRetryWorker({ data: { message: { json: payload } } })
  assert.equal(f.docs.get(protocol.recordPath('pages:org:site:home')).status, 'complete')
  assert.match(JSON.parse(written[0].value).publicationRevision, /^sha256:/)
  assert.ok(written.some(item => item.key.startsWith('kv-version:')))
})

test('ordinary private mirrors retain their bytes and create no publication work', async () => {
  const source = 'organizations/org/users/person'
  const data = { name: 'Private', version: 2 }
  const f = createFakeDb({ [source]: data })
  const written = []
  const handler = loadKvModule('kvMirror', f.db, {
    put: async (key, value) => written.push({ key, value }),
  }).createKvMirrorHandler({ document: source, makeCanonicalKey: () => 'users:org:person' })
  await handler({ id: 'private-event', params: {}, data: { after: await f.db.doc(source).get() } })
  assert.deepEqual(JSON.parse(written[0].value), data)
  assert.equal([...f.docs.keys()].some(key => key.startsWith('cms-front-cache-')), false)
})

test('superseded public source events retire pending tracking without writing to KV', async () => {
  const f = createFakeDb({ [pagePath]: { version: 2 } })
  const snapshot = await f.db.doc(pagePath).get()
  snapshot.updateTime = { toMillis: () => 1 }
  const handler = loadKvModule('kvMirror', f.db, {
    put: async () => assert.fail('Superseded event must not write KV'),
  }).createKvMirrorHandler({ document: pagePath, makeCanonicalKey: () => 'pages:org:site:home' })
  await handler({ id: 'stale-event', params: {}, data: { after: snapshot } })
  const job = [...f.docs.entries()].find(([key]) => key.startsWith('cms-front-cache-publications/'))[1]
  assert.equal(job.status, 'superseded')
})

test('confirmed deletions send a null changed-record receipt while retaining the site receipt', async () => {
  const f = createFakeDb({ [protocol.sitePath(key)]: site })
  const publication = describe({ sourceState: { path: pagePath, exists: false, updateTimeMs: null }, serialized: null })
  const result = await store.queueDelivery(f.db, publication, destination)
  const job = f.docs.get(`cms-front-cache-deliveries/${result.ids[0]}`)
  assert.equal(job.payload.checks[0].value, site.revision)
  assert.equal(job.payload.checks[1].value, null)
})

test('registry-only changes create invalidation work without changing the site revision', async () => {
  const f = await authorityFixture()
  const original = f.docs.get(protocol.sitePath(key))
  const count = () => [...f.docs.values()].filter(doc => doc.kind === 'site' && doc.status === 'complete').length
  assert.equal(count(), 1)
  f.docs.delete('domain-registry/example.com')
  await reconcileSiteResolution({
    db: f.db,
    kv: { get: async () => null, put: async () => {}, del: async () => {} },
    orgId: 'org',
    siteId: 'site',
  })
  assert.equal(f.docs.get(protocol.sitePath(key)).revision, original.revision)
  assert.equal(count(), 2)
  assert.equal((await f.read()).complete, false)
  f.docs.set('domain-registry/example.com', { domain: 'example.com', sitePath: settings, orgId: 'org', siteId: 'site' })
  const reconcile = () => reconcileSiteResolution({
    db: f.db,
    kv: { get: async () => null, put: async () => {}, del: async () => {} },
    orgId: 'org',
    siteId: 'site',
  })
  await reconcile()
  assert.equal(count(), 3)
  await reconcile()
  assert.equal(count(), 3)
})

test('apex requests also reject a conflicting www registry owner', async () => {
  const f = await authorityFixture()
  f.docs.set('domain-registry/www.example.com', { domain: 'www.example.com', sitePath: 'organizations/other/published-site-settings/site' })
  assert.equal((await f.read({ host: 'example.com' })).complete, false)
})
