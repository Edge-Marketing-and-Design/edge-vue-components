const test = require('node:test')
const assert = require('node:assert/strict')
const { drainDestinations } = require('../helpers/cmsFrontCacheDrain')
const { bootstrapDestination } = require('../helpers/cmsFrontCacheStore')
const { streamPath } = require('../helpers/cmsFrontCacheProtocol')
const destinations = Array.from({ length: 12 }, (_, i) => ({ id: `site${i}`, mode: 'active' }))

test('completed bootstrap reads only its stream, even while its delivery is pending', async () => {
  const destination = { id: 'front', siteKey: 'sites:org:site', mode: 'active', bootstrapId: 'initial' }
  let reads = 0
  const db = { doc(path) {
    assert.equal(path, streamPath(destination.id, destination.siteKey))
    return { async get() { reads++; return { data: () => ({ bootstrapId: 'initial', bootstrapThrough: 2, acknowledged: 0 }) } } }
  } }
  assert.equal((await bootstrapDestination(db, destination)).status, 'already-queued')
  assert.equal(reads, 1)
})

test('checks every destination once with at most three in flight and bootstrap before delivery', async () => {
  let active = 0, maximum = 0
  const bootstrapped = new Set(), delivered = new Set()
  const result = await drainDestinations({ destinations, logger: { error() { assert.fail('Unexpected error') } },
    bootstrap: async (_db, d) => {
      active++; maximum = Math.max(maximum, active)
      await new Promise(resolve => setImmediate(resolve))
      bootstrapped.add(d.id)
    },
    deliver: async (_db, d) => {
      assert.ok(bootstrapped.has(d.id)); assert.ok(!delivered.has(d.id))
      delivered.add(d.id); active--; return { status: 'idle' }
    },
  })
  assert.equal(maximum, 3); assert.equal(active, 0)
  assert.equal(result.checked, 12); assert.equal(result.idle, 12)
})

test('a failed destination cannot prevent others from running; disabled sites are skipped', async () => {
  const errors = []
  const result = await drainDestinations({ destinations: [...destinations, { id: 'disabled', mode: 'disabled' }],
    logger: { error: (...args) => errors.push(args) },
    bootstrap: async (_db, d) => { assert.notEqual(d.id, 'disabled'); if (d.id === 'site0') throw Error('bootstrap') },
    deliver: async (_db, d) => { if (d.id === 'site1') throw Error('delivery'); return { status: 'acknowledged' } },
  })
  assert.equal(result.acknowledged, 10); assert.equal(result.errors, 2); assert.equal(errors.length, 2)
})

test('stops starting new destinations when the pass time budget expires', async () => {
  let time = 0
  const result = await drainDestinations({ destinations, now: () => time, logger: { error() {} },
    bootstrap: async () => {}, deliver: async () => { time = 90001; return { status: 'idle' } },
  })
  assert.equal(result.checked, 3)
})
