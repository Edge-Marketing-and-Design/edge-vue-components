// Failures while checking live Functions, and changes made by others meanwhile.
const assert = require('node:assert/strict')
const test = require('node:test')
const { DeployCloud } = require('../../scripts/function-deploy-cloud.cjs')
const { deployFunctions } = require('../../scripts/deploy-functions.cjs')
const { DifferentSourceError } = require('../../scripts/function-deploy-proof.cjs')
const { VERSION } = require('../../scripts/function-deploy-plan.cjs')

const region = 'us-west1', projectId = 'test-project'
const key = name => `${region}/${name}`
// A real cloud client in front of a simulated project. `on` hooks change it.
function project(count = 30, { stale = [] } = {}) {
  const inventory = {}, remote = {}, on = {}, logs = [], waits = []
  const seen = { reads: {}, lists: 0, batches: [], writes: 0, unlocked: 0, tokens: 0 }
  let saved = { version: VERSION, projectId, functions: {} }
  const version = (name, id) => { Object.assign(remote[key(name)], { updateTime: id }); remote[key(name)].serviceConfig.revision = `${name}-${id}` }
  for (let i = 0; i < count; i++) {
    const name = `f${i}`
    inventory[key(name)] = { name, region, platform: 'gcfv2', endpoint: { platform: 'gcfv2', entryPoint: name, timeoutSeconds: 60, availableMemoryMb: 256 }, fingerprint: `now-${name}` }
    remote[key(name)] = { name: `projects/${projectId}/locations/${region}/functions/${name}`, state: 'ACTIVE', buildConfig: { entryPoint: name }, serviceConfig: { service: `projects/${projectId}/locations/${region}/services/${name}`, timeoutSeconds: 60, availableMemory: '256Mi', availableCpu: '1' } }
    version(name, 'v1')
    saved.functions[key(name)] = { fingerprint: stale.includes(name) ? 'old' : `now-${name}`, fingerprintVersion: VERSION, remoteUpdateTime: 'v1' }
  }
  const service = name => ({ terminalCondition: { state: 'CONDITION_SUCCEEDED' }, latestCreatedRevision: remote[key(name)].serviceConfig.revision, latestReadyRevision: remote[key(name)].serviceConfig.revision, generation: '1', observedGeneration: '1', trafficStatuses: [{ revision: remote[key(name)].serviceConfig.revision, percent: 100 }] })
  const cloud = new DeployCloud({ projectId, log: () => {}, sleepImpl: async () => {}, tokenProvider: () => `token-${++seen.tokens}`, fetchImpl: async (url) => {
    const name = url.split('/').pop()
    seen.reads[name] = (seen.reads[name] || 0) + 1
    const answer = await on.read?.(name, seen.reads[name], service(name))
    if (answer instanceof Error) throw answer
    if (typeof answer === 'string') return new Response(answer)
    return typeof answer === 'number' ? new Response('{"secret":"body"}', { status: answer }) : new Response(JSON.stringify(answer || service(name)))
  } })
  Object.assign(cloud, {
    ensureBucket: async () => true, acquireLock: async () => '7', assertLockHeld: async () => {}, releaseLock: async () => { seen.unlocked++ }, ensureInvoker: async () => {},
    readState: async () => ({ state: structuredClone(saved), generation: '1' }), writeState: async (value) => { seen.writes++; saved = structuredClone(value); return '2' },
    listFunctions: async () => { seen.lists++; await on.list?.(seen.lists); return structuredClone(remote) },
  })
  const run = options => deployFunctions({ root: '/offline', projectId, cloud, inventory, log: line => logs.push(line), pause: async (ms) => { waits.push(ms) }, proveSource: async item => on.prove?.(item) || { sha256: 'ours' },
    runBatch: async (args) => { const names = args[2].split(',').map(name => name.slice('functions:'.length)); seen.batches.push(names); names.forEach(name => version(name, `mine-${seen.batches.length}`)); await on.batch?.(names) }, ...options })
  const next = async () => { for (const hook of Object.keys(on)) delete on[hook]; return (await run({ planOnly: true })).selectedNames }
  return { cloud, inventory, remote, on, logs, waits, seen, run, next, version, service, state: () => saved }
}
const reads = p => Object.values(p.seen.reads).reduce((sum, count) => sum + count, 0)

test('refused access stops further reads and changes nothing', async () => {
  for (const status of [401, 403]) {
    const p = project(60)
    const before = structuredClone(p.state())
    p.on.read = () => status
    await assert.rejects(p.run(), error => /could not be checked, which is not a reason to deploy/.test(error.message) && /gcloud auth login/.test(error.message) && !/secret|token-/.test(error.message))
    assert.ok(reads(p) <= 24, `${reads(p)} reads`)
    assert.deepEqual(p.state(), before)
    assert.deepEqual(await p.next(), [])
  }
})
test('an outage is not multiplied by every Function and every round', async () => {
  const p = project(200)
  p.on.read = () => 503
  await assert.rejects(p.run(), /200 could not be checked/)
  assert.ok(reads(p) <= 16 * 6, `${reads(p)} reads`)
  assert.equal(p.seen.writes, 0)
})
test('malformed, missing and unfinished answers prove nothing', async () => {
  for (const answer of ['<html>secret</html>', {}, new TypeError('fetch failed'), 500]) {
    const p = project(3)
    p.on.read = name => name === 'f1' ? answer : null
    await assert.rejects(p.run(), error => /us-west1\/f1/.test(error.message) && !/secret/.test(error.message))
    assert.deepEqual(await p.next(), [])
  }
  const settling = project(3)
  settling.on.read = (name, count, live) => name === 'f1' ? { ...live, reconciling: true } : null
  await assert.rejects(settling.run(), /still being updated/)
  assert.deepEqual(await settling.next(), [])
})
test('a rejected token is replaced once and the release succeeds', async () => {
  const p = project(12)
  let rejected = 0
  p.on.read = () => rejected < 8 && ++rejected ? 401 : null
  await p.run()
  assert.ok(p.seen.tokens <= 3, `${p.seen.tokens} tokens`)
})
test('wrong traffic or settings must be seen twice before asking for a deploy', async () => {
  const once = project(3)
  once.on.read = (name, count, live) => name === 'f0' && count === 1 ? { ...live, trafficStatuses: [{ revision: 'f0-old', percent: 100 }] } : null
  await once.run()
  assert.equal(once.seen.writes, 0)
  const settings = project(3)
  settings.on.list = (count) => { if (count === 2) settings.remote[key('f2')].serviceConfig.timeoutSeconds = 5 }
  await assert.rejects(settings.run(), /f2.*timeout is 5 instead of 60/)
  settings.remote[key('f2')].serviceConfig.timeoutSeconds = 60
  assert.deepEqual(await settings.next(), ['f2'])
  // Seen wrong once, then unreadable: not enough evidence.
  const lost = project(3)
  lost.on.read = (name, count, live) => name === 'f0' ? (count === 1 ? { ...live, trafficStatuses: [{ revision: 'f0-old', percent: 100 }] } : 403) : null
  await assert.rejects(lost.run(), /not complete/)
  assert.deepEqual(await lost.next(), [])
})
test('drift, a failed read and a later overwrite in one release leave only the proven ones pending', async () => {
  const p = project(30, { stale: ['f3', 'f20'] })
  const reconciling = () => p.seen.batches.length === 1 && p.state().functions[key('f20')].fingerprint === 'now-f20'
  let listed = 0
  p.on.read = (name, count, live) => !reconciling() ? null : name === 'f0' ? { ...live, trafficStatuses: [{ revision: 'f0-old', percent: 100 }] } : name === 'f9' ? 503 : null
  p.on.list = () => { if (reconciling() && ++listed === 2) p.version('f12', 'theirs') }
  await assert.rejects(p.run(), /2 no longer match.*1 could not be checked/s)
  assert.deepEqual(p.seen.batches, [['f20', 'f3']])
  assert.equal(p.state().functions[key('f3')].fingerprint, 'now-f3')
  assert.deepEqual(await p.next(), ['f0', 'f12'])
  // The next attempt deploys only those and then holds.
  await p.run()
  assert.deepEqual(p.seen.batches[1], ['f0', 'f12'])
  assert.deepEqual(await p.next(), [])
})
test('an earlier explicit request survives a failed release', async () => {
  const p = project(3, { stale: ['f0'] })
  p.state().functions[key('f1')].redeployRequested = true
  p.on.batch = () => { throw Object.assign(new Error('Function batch failed (1)'), { output: 'SyntaxError' }) }
  await assert.rejects(p.run(), /batch failed/)
  assert.deepEqual(await p.next(), ['f0', 'f1'])
})
test('a new deployment that cannot be checked is not saved', async () => {
  const p = project(3, { stale: ['f0', 'f1'] })
  p.on.read = name => name === 'f1' ? 403 : null
  await assert.rejects(p.run(), /could not be verified and stay pending.*f1/)
  assert.notEqual(p.state().functions[key('f1')].fingerprint, 'now-f1')
  assert.ok((await p.next()).includes('f1'))
})
test('a version changed after it passed is caught, whoever deployed it', async () => {
  // Overwritten while the last health reads were in flight.
  const skipped = project(30)
  skipped.on.read = (name) => { if (name === 'f29') skipped.version('f0', 'theirs') }
  await assert.rejects(skipped.run(), /f0 \(another deployment changed it/)
  assert.deepEqual(await skipped.next(), ['f0'])
  // Freshly deployed by this run, then replaced with other source.
  const fresh = project(5, { stale: ['f0'] })
  let theirs = false
  fresh.on.read = (name) => { if (name === 'f4' && !theirs) { theirs = true; fresh.version('f0', 'theirs') } }
  fresh.on.prove = (item) => { if (theirs && item.name === 'f0') throw new DifferentSourceError('the server is running different source (cms.js)') }
  await assert.rejects(fresh.run(), /f0 \(the server is running different source/)
  assert.deepEqual(await fresh.next(), ['f0'])
  // Deleted.
  const deleted = project(5)
  deleted.on.list = (count) => { if (count === 3) delete deleted.remote[key('f2')] }
  await assert.rejects(deleted.run(), /f2 \(it is missing on the server/)
  assert.deepEqual(await deleted.next(), ['f2'])
})
test('our own version that settles late is accepted, and only it is read again', async () => {
  const p = project(200, { stale: ['f0'] })
  let moved = false
  p.on.read = (name) => { if (name === 'f150' && !moved) { moved = true; p.version('f0', 'mine-late') } }
  await p.run()
  assert.equal(p.state().functions[key('f0')].remoteUpdateTime, 'mine-late')
  assert.equal(p.seen.reads.f1, 1)
  assert.deepEqual(await p.next(), [])
})
test('constant changes end the release after a few rounds', async () => {
  const p = project(5, { stale: ['f0'] })
  let id = 0
  p.on.read = (name) => { if (name === 'f0' && p.state().functions[key('f0')].fingerprint === 'now-f0') p.version('f0', `churn-${++id}`) }
  await assert.rejects(p.run(), /not complete/)
  assert.ok(id < 12, `${id} rounds`)
})
test('a failed inventory read is not a mass deletion', async () => {
  const p = project(5)
  p.on.list = (count) => { if (count >= 3) throw new Error('GET /v2/functions failed (HTTP 503)') }
  await assert.rejects(p.run(), /HTTP 503/)
  assert.equal(p.seen.writes, 0)
  assert.deepEqual(await p.next(), [])
  assert.equal(p.seen.unlocked, 1)
})
test('stopping during the final check changes nothing and releases the lock', async () => {
  const p = project(30)
  p.on.read = (name) => { if (name === 'f10') process.emit('SIGTERM') }
  await assert.rejects(p.run(), /interrupted/)
  assert.ok(reads(p) < 30)
  assert.equal(p.seen.writes, 0)
  assert.equal(p.seen.unlocked, 1)
})
test('only a person\'s flag approves a broad deployment, also once the lock is held', async () => {
  const stale = count => Array.from({ length: count }, (_, i) => `f${i}`)
  await project(30, { stale: stale(15) }).run()
  for (const options of [{}, { uncertainty: ['Dynamic require: functions/a.js'] }]) {
    const p = project(30, { stale: options.uncertainty ? [] : stale(16) })
    const before = structuredClone(p.state())
    await assert.rejects(p.run(options), error => /--allow-broad/.test(error.message) && (!options.uncertainty || /Dynamic require: functions\/a\.js/.test(error.message)))
    assert.deepEqual([p.seen.batches.length, p.seen.writes, p.seen.unlocked], [0, 0, 1])
    assert.deepEqual(p.state(), before)
  }
  const allowed = project(30, { stale: stale(16) })
  await allowed.run({ allowBroad: true })
  assert.equal(allowed.seen.batches.flat().length, 16)
  const all = project(30)
  await all.run({ all: true })
  assert.equal(all.seen.batches.flat().length, 30)
})
test('a plan that grew after the preflight stops before a migration', async () => {
  const p = project(30, { stale: ['f0'] })
  assert.equal((await p.run({ planOnly: true, stopIfBroad: true })).selectedNames.length, 1)
  p.state().version = VERSION - 1
  for (const entry of Object.values(p.state().functions)) Object.assign(entry, { fingerprint: 'old', fingerprintVersion: VERSION - 1 })
  await assert.rejects(p.run(), /30 of 30/)
  assert.deepEqual([p.seen.batches.length, p.seen.writes, p.seen.unlocked], [0, 0, 1])
})
