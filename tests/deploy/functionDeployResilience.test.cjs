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
const { CheckError } = require('../../scripts/function-deploy-verification.cjs')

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
  const run = options => deployFunctions({ root: '/fixture', projectId: 'test-project', cloud, inventory, log: line => logs.push(line), allowBroad: true, pause: async (ms) => { waits.push(ms) }, ...options })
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
  s.cloud.assertHealthy = async () => { if (++checks === 1) throw new CheckError('settling', 'not ready') ; if (checks === 2) s.deploy(['f0']) }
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

// Deployed source that differs from ours, or was never replaced.
const { DifferentSourceError, createSourceProof } = require('../../scripts/function-deploy-proof.cjs')
const { checkFirebaseSignIn } = require('../../scripts/deploy-functions.cjs')
test('another writer replacing a revision during verification is never saved as ours', async () => {
  const s = server(3)
  const owner = {}
  const proveSource = async (item) => { if (owner[item.name] === 'other') throw new DifferentSourceError('the server is running different source (cms.js)'); return { sha256: 'ours' } }
  s.cloud.assertHealthy = async (item) => { if (item.name === 'f1' && !owner.f1) { owner.f1 = 'other'; s.deploy(['f1']) } }
  await assert.rejects(s.run({ proveSource, commit: 'abc', runBatch: async (args) => { s.deploy(names(args)) } }), /us-central1\/f1 \(the server is running different source/)
  assert.deepEqual(Object.keys(s.saved.state.functions), ['us-central1/f0', 'us-central1/f2'])
  assert.equal(s.saved.state.functions['us-central1/f0'].source.sha256, 'ours')
  assert.equal(s.saved.state.functions['us-central1/f0'].commit, 'abc')
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, ['f1'])
})
test('an old revision that never changed is not saved after CLI success', async () => {
  const s = server(2)
  await assert.rejects(s.run({ runBatch: async () => { s.deploy(['f0']) } }), /f1 \(its version on the server did not change\)/)
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, ['f1'])
})
test('retries are judged against versions read just before each attempt', async () => {
  const s = server(2)
  let runs = 0
  await assert.rejects(s.run({ runBatch: async (args) => {
    // Someone else changes f1 during the first attempt; our retry then does nothing.
    if (++runs === 1) { s.deploy(names(args)); throw failed(`${success('f0')}\n${CPU}`) }
  } }), /f1 \(its version on the server did not change\)/)
  assert.deepEqual(Object.keys(s.saved.state.functions), ['us-central1/f0'])
})
test('the deployed archive must hold this checkout\'s production source and settings', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-proof-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const local = { 'package.json': '{}', 'index.js': 'one', '.env.prod': 'A=1', '.env': 'B=2', 'guide.md': 'read at runtime', 'notes.md': 'notes', 'tests/a.test.js': 'test', '.env.local': 'LOCAL=1' }
  for (const [file, content] of Object.entries(local)) { fs.mkdirSync(path.dirname(path.join(root, 'functions', file)), { recursive: true }); fs.writeFileSync(path.join(root, 'functions', file), content) }
  const item = { inputSummary: { sources: { 'functions/index.js': 'x', 'functions/guide.md': 'x' } } }
  const check = (changes) => {
    let reads = 0
    const files = Object.entries({ ...local, '.env': 'B=2\nGOOGLE_ADDED=1', '.runtimeconfig.json': '{}', ...changes }).filter(([, content]) => content !== null).map(([file, content]) => ({ path: file, content: Buffer.from(content) }))
    const prove = createSourceProof({ root, cloud: { describeSource: async () => ({ md5Hash: 'm', size: '1', bucket: 'b', object: 'o', generation: '3' }), readSource: async () => { reads++; return { files, sha256: 's' } } } })
    return { prove: () => prove(item, {}), reads: () => reads }
  }
  const same = check({ 'notes.md': 'other notes', 'tests/a.test.js': 'other test', '.env.local': 'LOCAL=2', 'firestore-debug.log': 'noise' })
  assert.deepEqual(await same.prove(), { bucket: 'b', object: 'o', generation: '3', sha256: 's' })
  await same.prove()
  assert.equal(same.reads(), 1)
  for (const changes of [{ 'index.js': 'two' }, { 'index.js': null }, { 'extra.js': 'new' }, { '.env.prod': 'A=2' }, { '.env.prod': null }, { '.env': 'B=3' }, { 'guide.md': 'changed' }])
    await assert.rejects(check(changes).prove(), DifferentSourceError, JSON.stringify(changes))
})
test('an older state is kept before it is upgraded', async () => {
  const s = server(1), order = []
  s.saved.state = { version: 8, projectId: 'test-project', functions: { 'us-central1/f0': { fingerprint: 'v8', remoteUpdateTime: 'v1' } } }
  s.inventory['us-central1/f0'].handlerV8Fingerprint = 'v8'
  s.cloud.backupState = async (state, version) => { order.push([state.version, version]) }
  await s.run({ runBatch: () => { throw new Error('must not deploy') } })
  assert.deepEqual(order, [[8, 9]])
  assert.equal(s.saved.state.version, 9)
  const { cloud, calls } = api([{ status: 412 }])
  await cloud.backupState({ version: 8 }, 9)
  assert.match(calls[0][1], /before-v9\.json&ifGenerationMatch=0/)
})
test('the CLI\'s own retry summary and sign-in failures are recognized', async () => {
  assert.equal(classifyFailure('Exceeded maximum retries while deploying functions. If you are deploying a large number of functions, please deploy your functions in batches'), 'quota')
  assert.equal(classifyFailure('HTTP Error: 409, unable to queue the operation'), 'temporary')
  assert.equal(classifyFailure('Authentication Error: Your credentials are no longer valid. Please run firebase login --reauth'), 'sign-in')
  const s = server(1)
  await assert.rejects(s.run({ runBatch: async () => { throw failed('Your credentials are no longer valid') } }), /firebase login --reauth/)
  assert.throws(() => checkFirebaseSignIn('test-project', '/', () => { throw Object.assign(new Error('x'), { stdout: '{"error":"Failed to authenticate, have you run firebase login?"}' }) }), /firebase login --reauth/)
  checkFirebaseSignIn('test-project', '/', () => { throw new Error('offline') })
})
test('only build scripts and the Functions part of firebase.json affect Functions', (t) => {
  const s = sources(t)
  const base = { scripts: { test: 'node --test', postinstall: 'npm run setup && node tools/link.js', setup: 'echo 1' } }
  const config = { functions: [{ source: 'functions' }], hosting: { ignore: [] } }
  s.write('functions/tools/link.js', 'link()')
  const print = (manifest = base, firebase = config) => {
    s.write('functions/package.json', JSON.stringify(manifest)); s.write('firebase.json', JSON.stringify(firebase))
    return s.trace().inventory['us-central1/alpha-one'].fingerprint
  }
  const before = print()
  assert.equal(print({ scripts: { ...base.scripts, test: 'node --test tests/', extra: 'x' } }), before)
  assert.equal(print(base, { ...config, hosting: { ignore: ['a'] }, emulators: {} }), before)
  assert.notEqual(print({ scripts: { ...base.scripts, setup: 'echo 2' } }), before)
  assert.notEqual(print({ scripts: { ...base.scripts, build: 'tsc' } }), before)
  assert.notEqual(print(base, { ...config, functions: [{ source: 'functions', predeploy: 'x' }] }), before)
  assert.notEqual(print({ ...base, engines: { node: '24' } }), before)
  print()
  s.write('functions/tools/link.js', 'other()')
  assert.notEqual(print(), before)
})
test('stopping during the first state read releases the lock', async () => {
  const program = `
    const { deployFunctions } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/deploy-functions.cjs'))})
    const cloud = { ensureBucket: async () => true, acquireLock: async () => '7', releaseLock: async () => console.log('RELEASED'), listFunctions: async () => ({}),
      readState: async () => { console.log('READING'); await new Promise(resolve => setTimeout(resolve, 1500)); return { state: null, generation: '0' } } }
    deployFunctions({ root: '/', projectId: 'test-project', cloud, runBatch: () => console.log('DEPLOYED'), inventory: { 'us-central1/f0': { name: 'f0', region: 'us-central1', fingerprint: 'x' } } }).catch((error) => { console.log('STOPPED ' + error.message); process.exitCode = 1 })`
  const child = spawn(process.execPath, ['-e', program])
  let output = ''
  child.stdout.on('data', (text) => { output += text; if (/READING/.test(output) && !child.killed) child.kill('SIGTERM') })
  assert.equal(await new Promise(resolve => child.once('close', resolve)), 1)
  assert.match(output, /RELEASED[\s\S]*STOPPED Deployment interrupted/)
  assert.doesNotMatch(output, /DEPLOYED/)
})

// Verification of what is live, after the second deployment review.
const { compareSettings } = require('../../scripts/function-deploy-settings.cjs')
const service = 'projects/test-project/locations/us-central1/services/f0'
const liveFunction = config => ({ name: 'projects/test-project/locations/us-central1/functions/f0', state: 'ACTIVE', buildConfig: { entryPoint: 'f0' }, serviceConfig: { service, revision: 'f0-2', timeoutSeconds: 60, availableMemory: '256Mi', availableCpu: '1', maxInstanceRequestConcurrency: 80, ingressSettings: 'ALLOW_ALL', ...config } })
const declared = { platform: 'gcfv2', entryPoint: 'f0', timeoutSeconds: 60, availableMemoryMb: null, concurrency: null, minInstances: null, maxInstances: null, ingressSettings: null, vpc: null, serviceAccountEmail: null }
test('a ready revision that does not receive all requests is not healthy', async () => {
  const check = (changes, function_ = liveFunction()) => api([{ body: { terminalCondition: { state: 'CONDITION_SUCCEEDED' }, latestCreatedRevision: `${service}/revisions/f0-2`, latestReadyRevision: `${service}/revisions/f0-2`,
    generation: '4', observedGeneration: '4', trafficStatuses: [{ revision: 'f0-2', percent: 100 }], ...changes } }]).cloud.assertHealthy({ name: 'f0', region: 'us-central1', platform: 'gcfv2', endpoint: declared }, function_)
  await check()
  await assert.rejects(check({ trafficStatuses: [{ revision: 'f0-1', percent: 100 }] }), /sends 0% of its requests/)
  await assert.rejects(check({ trafficStatuses: [{ revision: 'f0-1', percent: 10 }, { revision: 'f0-2', percent: 90 }] }), /90%/)
  await assert.rejects(check({ trafficStatuses: undefined }), error => error.kind === 'settling' && /does not report where/.test(error.message))
  await assert.rejects(check({ observedGeneration: '3' }), /still being updated/)
  await assert.rejects(check({}, liveFunction({ timeoutSeconds: 5 })), /timeout is 5 instead of 60/)
})
test('live settings are compared the way the CLI applies them', () => {
  const problems = (endpoint, config, extra) => compareSettings({ ...declared, ...endpoint }, { ...liveFunction(config), ...extra }).problems
  assert.deepEqual(problems(), [])
  assert.deepEqual(problems({ timeoutSeconds: undefined }, { timeoutSeconds: 540 }), [])
  assert.deepEqual(problems({ availableMemoryMb: 2048 }, { availableMemory: '2Gi' }), [])
  assert.deepEqual(problems({ availableMemoryMb: 1024 }, { availableMemory: '1024Mi' }), [])
  for (const [endpoint, config] of [[{ availableMemoryMb: 2048 }, {}], [{ timeoutSeconds: null }, { timeoutSeconds: 540 }], [{ cpu: 2 }, {}], [{ concurrency: 1 }, {}], [{ maxInstances: 1 }, {}], [{ minInstances: 1 }, {}],
    [{}, { minInstanceCount: 2 }], [{}, { ingressSettings: 'ALLOW_INTERNAL_ONLY' }], [{}, { vpcConnector: 'x/other' }], [{ secretEnvironmentVariables: [{ key: 'A' }] }, {}], [{ entryPoint: 'other' }, {}]])
    assert.equal(problems(endpoint, config).length, 1, JSON.stringify([endpoint, config]))
  const eventTrigger = { eventType: 'written', retry: true, eventFilters: { topic: 'jobs' }, eventFilterPathPatterns: { document: 'a/{id}' } }
  const live = { eventType: 'written', retryPolicy: 'RETRY_POLICY_RETRY', pubsubTopic: 'projects/p/topics/jobs', eventFilters: [{ attribute: 'database', value: '(default)' }, { attribute: 'document', value: 'a/{id}', operator: 'match-path-pattern' }] }
  assert.deepEqual(problems({ eventTrigger }, {}, { eventTrigger: live }), [])
  for (const change of [{ retryPolicy: 'RETRY_POLICY_DO_NOT_RETRY' }, { pubsubTopic: 'projects/p/topics/other' }, { eventFilters: [] }]) assert.equal(problems({ eventTrigger }, {}, { eventTrigger: { ...live, ...change } }).length, 1)
  assert.equal(problems({ eventTrigger }).length, 1)
})
test('a Function replaced after its batch fails the release and stays pending', async () => {
  const s = server(11)
  let theirs = false
  let runs = 0
  await assert.rejects(s.run({ proveSource: async (item) => { if (item.name === 'f0' && theirs) throw new DifferentSourceError('the server is running different source (cms.js)'); return { sha256: 'ours' } },
    runBatch: async (args) => { s.deploy(names(args)); if (++runs === 2) { theirs = true; s.deploy(['f0']) } } }), /not complete\. 1 Function\(s\).*us-central1\/f0 \(the server is running different source/)
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, ['f0'])
  assert.equal(Object.keys(s.saved.state.functions).length, 11)
})
test('a skipped Function changing during the run also fails the release', async () => {
  const s = server(3)
  await s.run({ runBatch: async (args) => { s.deploy(names(args)) } })
  s.inventory['us-central1/f1'].fingerprint = 'edited'
  await assert.rejects(s.run({ runBatch: async (args) => { assert.deepEqual(names(args), ['f1']); s.deploy(['f1', 'f2']) } }), /us-central1\/f2 \(another deployment changed it during this run\)/)
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, ['f2'])
})
test('traffic moved without a new version is selected again next time', async () => {
  const s = server(2)
  let runs = 0
  await assert.rejects(s.run({ runBatch: async (args) => { runs++; s.deploy(names(args)); let checks = 0; s.cloud.assertHealthy = async (item) => { if (item.name === 'f1' && ++checks > 1) throw new CheckError('mismatch', 'f1 sends 0% of its requests') } } }), /sends 0%/)
  s.cloud.assertHealthy = async () => {}
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, ['f1'])
  await s.run({ runBatch: async (args) => { s.deploy(names(args)) } })
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, [])
})
test('our own version that settles late is recorded instead of failing', async () => {
  const s = server(11)
  let runs = 0
  await s.run({ proveSource: async () => ({ sha256: 'ours' }), runBatch: async (args) => { s.deploy(names(args)); if (++runs === 2) s.deploy(['f0']) } })
  assert.deepEqual((await s.run({ planOnly: true })).selectedNames, [])
})
test('a broad plan stops before any write unless it is allowed', async () => {
  const s = server(30)
  let runs = 0
  const runBatch = async (args) => { runs++; s.deploy(names(args)) }
  await assert.rejects(s.run({ allowBroad: false, runBatch }), /30 of 30 Functions.*--allow-broad/)
  assert.equal(runs, 0)
  assert.equal(s.saved.state, null)
  assert.ok(s.logs.some(line => line.includes('30 Functions: no successful checkpoint')))
  await s.run({ allowBroad: true, runBatch })
  s.inventory['us-central1/f0'].fingerprint = 'edited'
  await s.run({ allowBroad: false, runBatch })
  assert.equal(runs, 4)
})
for (const [when, expected] of [['listing', /^LISTING\n[\s\S]*RELEASED\n[\s\S]*STOPPED Deployment interrupted/], ['releasing', /RELEASING\n[\s\S]*RELEASED\n[\s\S]*STOPPED/]]) test(`stopping while ${when} starts nothing and still releases the lock`, async () => {
  const program = `
    const { deployFunctions } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/deploy-functions.cjs'))})
    const later = ms => new Promise(resolve => setTimeout(resolve, ms))
    let lists = 0, version = 1
    const when = ${JSON.stringify(when)}
    const cloud = { ensureBucket: async () => true, acquireLock: async () => '7', readState: async () => ({ state: null, generation: '0' }), writeState: async () => '1', assertHealthy: async () => {}, ensureInvoker: async () => {},
      releaseLock: async () => { if (when === 'releasing') { console.log('RELEASING'); await later(1200) } console.log('RELEASED') },
      listFunctions: async () => { if (++lists === 2 && when === 'listing') { console.log('LISTING'); await later(1200) } return { 'us-central1/f0': { state: 'ACTIVE', updateTime: 'v' + version } } } }
    deployFunctions({ root: '/', projectId: 'test-project', cloud, pause: async () => {}, runBatch: async () => { version++; console.log('DEPLOYED') }, log: () => {}, inventory: { 'us-central1/f0': { name: 'f0', region: 'us-central1', fingerprint: 'x' } } })
      .then(() => console.log('SUCCEEDED')).catch((error) => { console.log('STOPPED ' + error.message); process.exitCode = 1 })`
  const child = spawn(process.execPath, ['-e', program])
  let output = '', errors = ''
  child.stderr.on('data', (text) => { errors += text })
  child.stdout.on('data', (text) => { output += text; if (/LISTING|RELEASING/.test(output) && !child.killed) { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGINT'), 200) } })
  assert.equal(await new Promise(resolve => child.once('close', resolve)), 1, output + errors)
  assert.match(output, expected)
  if (when === 'listing') assert.doesNotMatch(output, /DEPLOYED/)
  assert.doesNotMatch(output, /SUCCEEDED/)
})
