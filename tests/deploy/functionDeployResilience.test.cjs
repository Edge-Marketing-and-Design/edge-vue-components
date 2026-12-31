const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { DeployCloud } = require('../../scripts/function-deploy-cloud.cjs')
const { deployFunctions, runFirebase } = require('../../scripts/deploy-functions.cjs')
const { createSourceGuard } = require('../../scripts/function-deploy-guard.cjs')
const { classifyFailure, reportedSuccesses } = require('../../scripts/function-deploy-retry.cjs')
const { buildInventory } = require('../../scripts/function-deploy-plan.cjs')

const CPU = 'Could not create or update Cloud Run service f1, Container Healthcheck failed. Quota exceeded for total allowable CPU per project per region.'
const success = name => `\u001b[1m\u001b[32m✔  functions[${name}(us-central1)]\u001b[39m\u001b[22m Successful update operation.`
const failed = output => Object.assign(new Error('Function batch failed (2)'), { output })
const names = args => args[2].split(',').map(name => name.replace('functions:', ''))

// A server where each deployment changes the version of the Functions it names.
function server(count = 12) {
  const inventory = Object.fromEntries(Array.from({ length: count }, (_, i) => [`us-central1/f${i}`, { name: `f${i}`, region: 'us-central1', callable: false, fingerprint: `hash-${i}` }]))
  const versions = Object.fromEntries(Object.keys(inventory).map(key => [key, 1]))
  const saved = { state: null, generation: '0' }
  const events = [], waits = [], logs = []
  const cloud = {
    ensureBucket: async () => true, acquireLock: async () => '7', releaseLock: async () => { events.push('unlock') },
    readState: async () => structuredClone(saved),
    listFunctions: async () => Object.fromEntries(Object.entries(versions).map(([key, version]) => [key, { state: 'ACTIVE', updateTime: `v${version}` }])),
    assertHealthy: async () => {}, ensureInvoker: async () => {}, renewToken: () => events.push('token'),
    writeState: async (state) => { saved.state = structuredClone(state); saved.generation = String(Number(saved.generation) + 1); return saved.generation },
    lockRemovalCommand: generation => `remove-lock ${generation}`,
  }
  const deploy = list => list.forEach((name) => { versions[`us-central1/${name}`]++ })
  const run = options => deployFunctions({ root: '/fixture', projectId: 'test-project', cloud, inventory, log: line => logs.push(line), pause: async (ms) => { waits.push(ms) }, ...options })
  return { cloud, inventory, saved, events, waits, logs, deploy, run }
}

test('a usage limit saves what deployed, waits, and retries only the rest', async () => {
  const s = server(), runs = []
  await s.run({ runBatch: async (args) => {
    const batch = names(args)
    runs.push(batch)
    if (runs.length === 1) {
      const good = batch.filter(name => !['f1', 'f2'].includes(name))
      s.deploy(good)
      throw failed([...good.map(success), CPU].join('\n'))
    }
    s.deploy(batch)
  } })
  assert.equal(runs.length, 3)
  assert.deepEqual(runs[1], ['f1', 'f2'])
  assert.equal(Object.keys(s.saved.state.functions).length, 12)
  assert.ok(s.waits.includes(60000))
  assert.ok(s.logs.some(line => /2 Function\(s\) not deployed, because of a Google usage limit: f1, f2/.test(line)))
  assert.equal(s.events.filter(event => event === 'token').length, 3)
  assert.equal(s.events.at(-1), 'unlock')
})
test('a persistent usage limit shrinks the groups, then stops with the real error', async () => {
  const s = server(10), sizes = []
  await assert.rejects(s.run({ runBatch: async (args) => { sizes.push(names(args).length); throw failed(CPU) } }), /Function batch failed/)
  assert.deepEqual(sizes, [10, 5, 5, 2, 2, 2, 2, 2, ...Array(10).fill(1)])
  assert.equal(s.saved.state, null)
  assert.equal(s.events.at(-1), 'unlock')
})
test('a code error is not retried, but Functions that did deploy are saved', async () => {
  const s = server(3)
  let runs = 0
  await assert.rejects(s.run({ runBatch: async () => {
    runs++
    s.deploy(['f0'])
    throw failed(`${success('f0')}\nSyntaxError: Unexpected token`)
  } }), /Function batch failed/)
  assert.equal(runs, 1)
  assert.deepEqual(Object.keys(s.saved.state.functions), ['us-central1/f0'])
})
test('a failed batch never saves a Function on one kind of evidence alone', async () => {
  // Version changed without a success line; success line without a new version.
  const s = server(3)
  await assert.rejects(s.run({ runBatch: async () => { s.deploy(['f0']); throw failed(success('f1')) } }), /Function batch failed/)
  assert.equal(s.saved.state, null)
  // Both present, but the new revision never becomes healthy.
  const unhealthy = server(3)
  unhealthy.cloud.assertHealthy = async () => { throw new Error('revision is not ready') }
  await assert.rejects(unhealthy.run({ runBatch: async () => { unhealthy.deploy(['f0']); throw failed(success('f0')) } }), /Function batch failed/)
  assert.equal(unhealthy.saved.state, null)
})
test('source edited while a batch failed prevents saving its Functions', async () => {
  const s = server(3)
  let checks = 0
  await assert.rejects(s.run({ verifySource: () => { if (++checks === 2) throw new Error('source changed') }, runBatch: async () => { s.deploy(['f0']); throw failed(`${success('f0')}\n${CPU}`) } }), /Function batch failed/)
  assert.equal(s.saved.state, null)
})
test('a revision that becomes ready, or a version that settles, late is still saved correctly', async () => {
  const s = server(1)
  let checks = 0
  s.cloud.assertHealthy = async () => { if (++checks === 1) throw new Error('not ready') ; if (checks === 2) s.deploy(['f0']) }
  await s.run({ runBatch: async (args) => { s.deploy(names(args)) } })
  assert.equal(s.saved.state.functions['us-central1/f0'].remoteUpdateTime, 'v3')
})
test('a lock that cannot be released does not hide the original failure', async () => {
  const s = server(1)
  s.cloud.releaseLock = async () => { throw new Error('DELETE failed (HTTP 401)') }
  await assert.rejects(s.run({ runBatch: async () => { throw new Error('the real problem') } }), /the real problem/)
  assert.ok(s.logs.some(line => line.includes('remove-lock 7')))
  await assert.rejects(s.run({ runBatch: async (args) => { s.deploy(names(args)) } }), /lock is still held/)
})
test('failure output is classified by whether waiting can help', () => {
  assert.equal(classifyFailure(CPU), 'quota')
  assert.equal(classifyFailure("had HTTP Error: 429, Quota exceeded for quota metric 'Per project mutation requests'"), 'quota')
  assert.equal(classifyFailure('Build failed with status: EXPIRED'), 'temporary')
  assert.equal(classifyFailure('Build failed with status: FAILURE and message: An unexpected error occurred. Refer to build logs'), 'temporary')
  assert.equal(classifyFailure('Build failed with status: FAILURE and message: npm ci failed'), null)
  assert.equal(classifyFailure('Error: Cannot find module'), null)
  assert.deepEqual([...reportedSuccesses(`${success('cms-one')}\nfunctions[default:two(us-west1)] Successful create operation.\nfunctions[old(us-west1)] Successful delete operation.`)], ['us-central1/cms-one', 'us-west1/two'])
})

function api(answers) {
  const calls = [], waits = []
  const cloud = new DeployCloud({ projectId: 'test-project', tokenProvider: () => 'token', log: () => {}, sleepImpl: async (ms) => { waits.push(ms) }, fetchImpl: async (url, options) => {
    calls.push([options.method, url])
    const next = answers.shift()
    if (next instanceof Error) throw next
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), { status: next.status || 200, headers: next.headers })
  } })
  return { cloud, calls, waits }
}
test('reads wait out rate limits, server errors and dropped connections', async () => {
  const { cloud, waits } = api([{ status: 429, headers: { 'retry-after': '40' } }, { status: 503 }, new TypeError('fetch failed'), { body: { ok: true } }])
  assert.deepEqual(await cloud.request('https://example.googleapis.com/v1/thing'), { ok: true })
  assert.deepEqual(waits, [40000, 5000, 15000])
  const down = api(Array(6).fill({ status: 503 }))
  await assert.rejects(down.cloud.request('https://example.googleapis.com/v1/thing'), /HTTP 503/)
  assert.equal(down.calls.length, 6)
})
test('permission errors are not retried, and writes are not repeated when they may have run', async () => {
  const denied = api([{ status: 403 }])
  await assert.rejects(denied.cloud.request('https://example.googleapis.com/v1/thing'), /HTTP 403/)
  const write = api([{ status: 503 }])
  await assert.rejects(write.cloud.request('https://example.googleapis.com/v1/thing', { method: 'POST', body: {} }), /HTTP 503/)
  const limited = api([{ status: 429 }, { body: { ok: true } }])
  assert.deepEqual(await limited.cloud.request('https://example.googleapis.com/v1/thing', { method: 'POST', body: {} }), { ok: true })
})
test('a state write whose answer was lost is accepted only if the stored state is ours', async () => {
  const state = { version: 9, functions: { a: 1 } }
  const ours = api([new TypeError('fetch failed'), { status: 412 }, { body: { generation: '8' } }, { body: state }])
  assert.equal(await ours.cloud.writeState(state, '7'), '8')
  const other = api([new TypeError('fetch failed'), { status: 412 }, { body: { generation: '8' } }, { body: { version: 9, functions: {} } }])
  await assert.rejects(other.cloud.writeState(state, '7'), /HTTP 412/)
  const conflict = api([{ status: 412 }])
  await assert.rejects(conflict.cloud.writeState(state, '7'), /HTTP 412/)
  assert.equal(conflict.calls.length, 1)
})
test('a lock release whose answer was lost counts as released', async () => {
  await api([new TypeError('fetch failed'), { status: 404 }]).cloud.releaseLock('7')
  await assert.rejects(api([{ status: 412 }]).cloud.releaseLock('7'), /HTTP 412/)
})

function sources(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-guard-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file, content) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), content) }
  write('functions/package.json', '{}')
  write('functions/index.js', "exports.alpha = require('./alpha')")
  write('functions/alpha.js', "const shared = require('../shared/value'); exports.one = onCall(() => shared)")
  write('shared/value.js', 'module.exports = 1')
  let traces = 0
  const endpoints = { 'alpha-one': { entryPoint: 'alpha.one', region: ['us-central1'], platform: 'gcfv2', callableTrigger: {} } }
  const trace = () => { traces++; return buildInventory(root, endpoints, {}) }
  return { root, write, trace, traces: () => traces }
}
test('unchanged files are not traced again; harmless edits are traced once and accepted', (t) => {
  const s = sources(t)
  const guard = createSourceGuard(s)
  for (let i = 0; i < 5; i++) guard.verifySource()
  s.write('functions/firebase-debug.log', 'noise')
  guard.verifySource()
  assert.equal(s.traces(), 1)
  s.write('functions/tests/alpha.test.js', 'test()')
  guard.verifySource()
  guard.verifySource()
  assert.equal(s.traces(), 2)
})
for (const [label, file] of [['handler', 'functions/alpha.js'], ['configuration', 'firebase.json'], ['production settings', 'functions/.env.prod'], ['shared file outside functions', 'shared/value.js']]) test(`a changed ${label} stops the deployment`, (t) => {
  const s = sources(t)
  const guard = createSourceGuard(s)
  s.write(file, file.endsWith('.json') ? '{"a":1}' : file.endsWith('.prod') ? 'KEY=value' : 'module.exports = 2; exports.one = onCall(() => 3)')
  assert.throws(() => guard.verifySource(), /changed while deploying/)
})
test('an edit made during planning is caught by the first check', (t) => {
  const s = sources(t)
  const guard = createSourceGuard({ root: s.root, trace: () => { const result = s.trace(); if (s.traces() === 1) s.write('functions/alpha.js', 'exports.one = onCall(() => 9)'); return result } })
  assert.throws(() => guard.verifySource(), /changed while deploying/)
})

// A stand-in `firebase` command, first on PATH.
function fakeFirebase(t, script) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-firebase-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  fs.writeFileSync(path.join(directory, 'firebase'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  return { directory, PATH: `${directory}${path.delimiter}${process.env.PATH}` }
}
test('the CLI output is kept with a failed batch', async (t) => {
  const { PATH } = fakeFirebase(t, 'echo "functions[f0(us-central1)] Successful update operation."; echo "Quota exceeded for total allowable CPU" >&2; exit 2')
  const old = process.env.PATH
  process.env.PATH = PATH
  t.after(() => { process.env.PATH = old })
  await assert.rejects(runFirebase([], os.tmpdir()), (error) => {
    assert.match(error.message, /failed \(2\)/)
    assert.equal(classifyFailure(error.output), 'quota')
    assert.deepEqual([...reportedSuccesses(error.output)], ['us-central1/f0'])
    return true
  })
})
for (const [when, script] of [['a batch', 'echo READY; exec sleep 30'], ['a usage-limit wait', 'echo "Quota exceeded for total allowable CPU"; exit 2']]) test(`stopping during ${when} releases the lock`, async (t) => {
  const { PATH } = fakeFirebase(t, script)
  const program = `
    const { deployFunctions } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/deploy-functions.cjs'))})
    const cloud = { ensureBucket: async () => true, acquireLock: async () => '7', releaseLock: async () => console.log('RELEASED'), readState: async () => ({ state: null, generation: '0' }), listFunctions: async () => ({}) }
    deployFunctions({ root: ${JSON.stringify(os.tmpdir())}, projectId: 'test-project', cloud, inventory: { 'us-central1/f0': { name: 'f0', region: 'us-central1', fingerprint: 'x' } } }).catch((error) => { console.log('STOPPED ' + error.message); process.exitCode = 1 })`
  const child = spawn(process.execPath, ['-e', program], { env: { ...process.env, PATH } })
  let output = ''
  child.stdout.on('data', (text) => {
    output += text
    if (/READY|leave it running/.test(output) && !child.killed) child.kill('SIGTERM')
  })
  const code = await new Promise(resolve => child.once('close', resolve))
  assert.equal(code, 1)
  assert.match(output, /RELEASED[\s\S]*STOPPED Deployment interrupted/)
})
