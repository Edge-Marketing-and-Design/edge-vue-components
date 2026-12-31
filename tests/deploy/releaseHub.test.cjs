// The manual release path: one commit, one lock, a record of every stage.
const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const { STAGES, hostingOutput, releaseHub } = require('../../scripts/release-hub.cjs')

const A = 'a'.repeat(40), B = 'b'.repeat(40)
function setup() {
  const s = { ran: [], logs: [], locks: 0, held: null, record: null, git: { headNow: A, upstreamNow: A, dirty: [], newer: 0 }, on: {}, waits: [], built: 'site-1' }
  const cloud = {
    ensureBucket: async () => true, signal: null,
    acquireLock: async () => { if (s.held) throw new Error('Another deployment holds the lock'); s.held = String(++s.locks); return s.held },
    assertLockHeld: async (lock) => { if (s.held !== lock) throw new Error('This deployment no longer holds the lock') },
    releaseLock: async (lock) => { assert.equal(lock, s.held); s.held = null },
    lockRemovalCommand: lock => `remove ${lock}`,
    readRelease: async () => ({ record: structuredClone(s.record), generation: '1' }),
    writeRelease: async (record) => { await s.on.save?.(record); s.record = structuredClone(record); return '1' },
  }
  const act = async (name) => { assert.ok(s.held, `${name} ran without the lock`); s.ran.push(name); await s.on[name]?.() }
  s.release = options => releaseHub({
    root: '/fixture', projectId: 'test-project', cloud, commit: A, log: line => s.logs.push(line), pause: async (ms) => { s.waits.push(ms) }, output: () => s.built,
    git: { head: () => s.git.headNow, upstream: () => s.git.upstreamNow, changed: () => s.git.dirty, waiting: () => s.git.newer },
    runFunctions: async (given) => { assert.equal(given.heldLock, s.held); assert.equal(given.commit, A); s.given = given; await act('functions'); return { selectedNames: ['f0'] } },
    runCommand: async (command, args) => act(command === 'pnpm' ? 'build' : args[args.indexOf('--only') + 1]), ...options,
  })
  return s
}
const statuses = record => STAGES.map(name => record.stages[name].status)

test('a release runs every stage in order under one lock and records each', async () => {
  const s = setup()
  s.git.newer = 2
  await s.release()
  assert.deepEqual(s.ran, STAGES)
  assert.equal(s.locks, 1)
  assert.equal(s.held, null)
  assert.deepEqual([s.record.commit, s.record.attempt, s.record.status, s.record.projectId], [A, 1, 'complete', 'test-project'])
  assert.deepEqual(statuses(s.record), STAGES.map(() => 'complete'))
  assert.deepEqual([s.given.all, s.given.allowBroad], [false, false])
  // Newer work is mentioned, never started.
  assert.ok(s.logs.some(line => /2 newer commit/.test(line)))
})
for (const [index, broken] of STAGES.entries()) test(`a failed ${broken} stage stops the later ones and leaves the release incomplete`, async () => {
  const s = setup()
  s.on[broken] = () => { throw new Error(`${broken} is broken`) }
  await assert.rejects(s.release(), new RegExp(`${broken} is broken`))
  assert.deepEqual(s.ran, STAGES.slice(0, index + 1))
  assert.deepEqual(statuses(s.record), STAGES.map((_, i) => i < index ? 'complete' : i === index ? 'failed' : 'pending'))
  assert.equal(s.record.status, 'failed')
  assert.equal(s.held, null)
  delete s.on[broken]
  await s.release()
  assert.deepEqual([s.record.attempt, s.record.status], [2, 'complete'])
})
test('nothing switches source during a release', async () => {
  const start = setup()
  start.git.upstreamNow = B
  await assert.rejects(start.release(), /not the current origin\/main/)
  start.git.headNow = B
  await assert.rejects(start.release(), /moved/)
  assert.equal(start.locks, 0)
  for (const change of [s => { s.git.headNow = B }, s => { s.git.dirty = ['firestore.rules'] }]) {
    const s = setup()
    s.on.functions = () => change(s)
    await assert.rejects(s.release(), /moved|firestore\.rules/)
    assert.deepEqual(s.ran, ['build', 'functions'])
  }
  // A merge on the server alone does not matter.
  const merged = setup()
  merged.on.build = () => { merged.git.upstreamNow = B }
  await merged.release()
  assert.equal(merged.record.commit, A)
  // A second build in the same folder does.
  const rebuilt = setup()
  rebuilt.on.functions = () => { rebuilt.built = 'site-2' }
  await assert.rejects(rebuilt.release(), /changed after this release built it/)
  assert.ok(!rebuilt.ran.includes('hosting'))
})
test('a held or lost lock stops the release', async () => {
  const busy = setup()
  busy.held = 'someone'
  await assert.rejects(busy.release(), /holds the lock/)
  assert.deepEqual([busy.ran, busy.record, busy.held], [[], null, 'someone'])
  const lost = setup()
  lost.on.build = () => { lost.held = 'someone' }
  await assert.rejects(lost.release(), /no longer holds the lock|strictly equal/)
  assert.deepEqual(lost.ran, ['build'])
})
test('temporary failures of a stage are retried; others and sign-in are not', async () => {
  const s = setup()
  let tries = 0
  s.on.hosting = () => { if (++tries < 3) throw Object.assign(new Error('Deploying hosting failed (1)'), { output: 'HTTP Error: 503' }) }
  await s.release()
  assert.equal(tries, 3)
  assert.deepEqual(s.waits, [30000, 120000])
  for (const [output, message] of [['syntax error in rules', /firestore failed/], ['Your credentials are no longer valid', /firebase login --reauth/]]) {
    const once = setup()
    once.on.firestore = () => { throw Object.assign(new Error('Deploying firestore failed (1)'), { output }) }
    await assert.rejects(once.release(), message)
    assert.equal(once.ran.filter(name => name === 'firestore').length, 1)
  }
})
test('an interrupt ends the release, records it and releases the lock', async () => {
  const s = setup()
  s.on.functions = () => { process.emit('SIGTERM') }
  await assert.rejects(s.release(), /interrupted/)
  assert.deepEqual([s.record.status, s.record.stages.functions.status, s.held], ['interrupted', 'interrupted', null])
  assert.deepEqual(s.ran, ['build', 'functions'])
})
test('a record that cannot be saved stops the release and keeps the original error', async () => {
  const s = setup()
  s.on.save = (record) => { if (record.stages.functions.status === 'complete') throw new Error('record write failed') }
  await assert.rejects(s.release(), /record write failed/)
  assert.ok(!s.ran.includes('hosting'))
  const other = setup()
  other.record = { projectId: 'another', commit: A, status: 'complete' }
  await assert.rejects(other.release(), /belongs to another project/)
  assert.equal(other.held, null)
})
test('the Hosting fingerprint covers names and contents, and refuses an empty build', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-output-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'firebase.json'), '{"hosting":{"public":"out"}}')
  assert.throws(() => hostingOutput(root), /did not produce/)
  fs.mkdirSync(path.join(root, 'out'))
  assert.throws(() => hostingOutput(root), /nothing for Hosting/)
  fs.writeFileSync(path.join(root, 'out/a'), '1')
  const first = hostingOutput(root)
  fs.writeFileSync(path.join(root, 'out/a'), '2')
  assert.notEqual(hostingOutput(root), first)
  fs.renameSync(path.join(root, 'out/a'), path.join(root, 'out/b'))
  fs.writeFileSync(path.join(root, 'out/b'), '1')
  assert.notEqual(hostingOutput(root), first)
})

// The real launcher, flags, Git checks, planner and runner. Only the network,
// the build and the Firebase CLI are replaced; cloud state is a local file.
function launcher(t, { count = 30, code = "require('./value')" } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub-launcher-')))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'hub'), bin = path.join(base, 'bin'), world = path.join(base, 'world.json'), log = path.join(base, 'commands.log')
  const write = (file, content, mode) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), content, { mode }) }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const names = Array.from({ length: count }, (_, i) => `group-f${i}`)
  const endpoints = Object.fromEntries(names.map(name => [name, { entryPoint: name.replace('-', '.'), platform: 'gcfv2', region: ['us-west1'], httpsTrigger: {} }]))
  fs.mkdirSync(path.join(root, 'edge/scripts'), { recursive: true })
  const shared = path.resolve(__dirname, '../..')
  fs.copyFileSync(path.join(shared, 'deploy.sh'), path.join(root, 'edge/deploy.sh'))
  for (const file of fs.readdirSync(path.join(shared, 'scripts'))) if (file.endsWith('.cjs')) fs.copyFileSync(path.join(shared, 'scripts', file), path.join(root, 'edge/scripts', file))
  write('package.json', '{}')
  write('.gitignore', 'node_modules\nout\n')
  write('firebase.json', '{"functions":[{"source":"functions"}],"hosting":{"public":"out"}}')
  write('functions/package.json', '{}')
  write('functions/.env.prod', `CMS_PREVIEW_TOKEN_SECRET=${'s'.repeat(40)}\nCMS_PREVIEW_RENDER_BASE_URL=https://hub.example\n`)
  write('functions/index.js', "exports.group = require('./group')")
  write('functions/value.js', 'module.exports = 1')
  const group = (changed = 0) => write('functions/group.js', `const file = './value'\n${names.map((name, i) => `exports.f${i} = () => ${code}${i < changed ? ' + 1' : ''}`).join('\n')}`)
  group()
  write('functions/node_modules/firebase-functions/package.json', '{"main":"index.js"}')
  write('functions/node_modules/firebase-functions/index.js', '')
  write('functions/node_modules/firebase-functions/lib/runtime/loader.js', `exports.loadStack = async () => (${JSON.stringify({ endpoints })})`)
  // Shared by the launcher's processes: the fake cloud, and the fake CLI.
  fs.writeFileSync(path.join(base, 'cloud.cjs'), `
    const fs = require('fs'), path = require('path')
    const world = () => JSON.parse(fs.readFileSync(${JSON.stringify(world)})), save = value => fs.writeFileSync(${JSON.stringify(world)}, JSON.stringify(value))
    if (/edge\\/scripts\\/(deploy-functions|release-hub)/.test(process.argv[1] || '')) {
      global.fetch = async () => { throw new Error('Network forbidden') }
      const { DeployCloud } = require(${JSON.stringify(path.join(root, 'edge/scripts/function-deploy-cloud.cjs'))})
      const proof = require(${JSON.stringify(path.join(root, 'edge/scripts/function-deploy-proof.cjs'))})
      proof.createSourceProof = () => async () => ({ sha256: 'fixture' })
      const put = (name, value, generation) => { const w = world(); if (String(w.objects[name]?.generation || 0) !== String(generation)) throw Object.assign(new Error('HTTP 412'), { status: 412 }); w.objects[name] = { value, generation: ++w.count }; save(w); return { generation: String(w.count) } }
      Object.assign(DeployCloud.prototype, {
        ensureBucket: async () => true, request: async () => { throw new Error('Cloud access forbidden') }, ensureInvoker: async () => {}, assertHealthy: async () => { if (world().unreadable) throw new Error('GET failed (HTTP 503)') },
        upload: async (name, value, generation) => put(name, value, generation),
        readState: async () => { const o = world().objects['functions/state-v1.json']; return { state: o?.value || null, generation: String(o?.generation || 0) } },
        readRelease: async () => { const o = world().objects['functions/release-v1.json']; return { record: o?.value || null, generation: String(o?.generation || 0) } },
        assertNoDeploymentLock: async () => { if (world().objects['functions/deploy-lock.json']) throw new Error('Another deployment holds the lock') },
        assertLockHeld: async lock => { if (String(world().objects['functions/deploy-lock.json']?.generation) !== lock) throw new Error('lock lost') },
        releaseLock: async lock => { const w = world(); delete w.objects['functions/deploy-lock.json']; save(w) },
        listFunctions: async () => Object.fromEntries(Object.entries(world().functions).map(([name, version]) => ['us-west1/' + name, { state: 'ACTIVE', updateTime: 'v' + version }])),
      })
      const timer = global.setTimeout; global.setTimeout = (run, ms, ...rest) => timer(run, ms >= 5000 ? 1 : ms, ...rest)
    }`)
  fs.mkdirSync(bin)
  const tool = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\nconst fs = require('fs'), args = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name)} + ' ' + args.join(' ') + '\\n'); const file = ${JSON.stringify(world)}, w = JSON.parse(fs.readFileSync(file));\n${body}`, { mode: 0o755 })
  tool('pnpm', "fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/index.html', 'built')")
  tool('firebase', `const only = args[args.indexOf('--only') + 1] || ''
    if (args[0] !== 'deploy') process.exit(0)
    if (w.broken && only.startsWith(w.broken)) { console.error('Error: ' + w.broken + ' is broken'); process.exit(1) }
    if (only.startsWith('functions:')) for (const name of only.split(',')) { const key = name.slice(10); w.functions[key] = (w.functions[key] || 0) + 1 }
    if (w.merge && only.startsWith('functions:')) require('child_process').execFileSync('git', ['commit', '--allow-empty', '-m', 'later'], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } })
    fs.writeFileSync(file, JSON.stringify(w))`)
  fs.writeFileSync(world, JSON.stringify({ count: 0, objects: {}, functions: {} }))
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', path.join(base, 'origin.git')])
  git('init', '--quiet', '-b', 'main')
  git('add', '.'); git('commit', '--quiet', '-m', 'first')
  for (const remote of ['origin', 'edge-vue-components']) git('remote', 'add', remote, path.join(base, 'origin.git'))
  git('push', '--quiet', '-u', 'origin', 'main')
  const read = () => JSON.parse(fs.readFileSync(world, 'utf8'))
  const environment = { HOME: base, PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), PROJECT_ID: 'test-project', FIREBASE_STORE_REGION: 'us-west1', NODE_OPTIONS: `--require ${path.join(base, 'cloud.cjs')}`,
    NODE_PATH: shared.split(path.sep).map((_, i, parts) => path.join(parts.slice(0, parts.length - i).join(path.sep) || '/', 'node_modules')).join(path.delimiter) }
  const deploy = (...flags) => {
    fs.writeFileSync(log, '')
    const result = spawnSync('/bin/sh', [path.join(root, 'edge/deploy.sh'), ...flags], { cwd: base, encoding: 'utf8', timeout: 60000, env: environment })
    return { status: result.status, output: result.stdout + result.stderr, commands: fs.readFileSync(log, 'utf8').split('\n').filter(line => /generate|firebase deploy/.test(line)) }
  }
  return { root, deploy, read, group, change: values => fs.writeFileSync(world, JSON.stringify({ ...read(), ...values })), commit: () => { git('add', '.'); git('commit', '--quiet', '-m', 'edit'); git('push', '--quiet') }, git }
}
const locked = hub => !!hub.read().objects['functions/deploy-lock.json']
const record = hub => hub.read().objects['functions/release-v1.json'].value
const batches = result => result.commands.filter(line => line.includes('functions:'))

test('the launcher refuses broad plans before building, then releases, resumes and settles at zero', (t) => {
  const hub = launcher(t)
  const refused = hub.deploy()
  assert.equal(refused.status, 1, refused.output)
  assert.match(refused.output, /30 of 30 Functions[\s\S]*--allow-broad/)
  assert.deepEqual([refused.commands, hub.read().objects], [[], {}])
  // An approved release whose Hosting stage fails.
  hub.change({ broken: 'hosting' })
  const partial = hub.deploy('--allow-broad')
  assert.equal(partial.status, 1, partial.output)
  assert.equal(batches(partial).length, 3)
  assert.ok(!partial.commands.some(line => /firestore|storage/.test(line)))
  assert.deepEqual([record(hub).status, record(hub).stages.functions.status, record(hub).stages.hosting.status, locked(hub)], ['failed', 'complete', 'failed', false])
  // Same commit again: no Functions repeated, and no approval needed.
  hub.change({ broken: null })
  const resumed = hub.deploy()
  assert.equal(resumed.status, 0, resumed.output)
  assert.equal(batches(resumed).length, 0)
  assert.deepEqual(resumed.commands.map(line => line.replace(/ --project.*/, '')), ['pnpm run generate', 'firebase deploy --only hosting', 'firebase deploy --only firestore', 'firebase deploy --only storage'])
  assert.deepEqual([record(hub).status, record(hub).attempt, record(hub).commit, locked(hub)], ['complete', 2, hub.git('rev-parse', 'HEAD'), false])
  // A small edit needs no approval and selects only itself.
  hub.group(1)
  hub.commit()
  const small = hub.deploy()
  assert.equal(small.status, 0, small.output)
  assert.deepEqual(batches(small).map(line => line.match(/--only (\S+)/)[1]), ['functions:group-f0'])
  assert.match(hub.deploy('--plan-functions').output, /Functions: 0 selected/)
})
test('failed checks or a moved checkout stop the launcher before Hosting', (t) => {
  const hub = launcher(t, { count: 5 })
  assert.equal(hub.deploy().status, 0)
  hub.change({ unreadable: true })
  const unread = hub.deploy()
  assert.equal(unread.status, 1, unread.output)
  assert.match(unread.output, /not a reason to deploy them again/)
  assert.deepEqual(unread.commands, ['pnpm run generate'])
  hub.change({ unreadable: false })
  assert.match(hub.deploy('--plan-functions').output, /Functions: 0 selected/)
  hub.group(1)
  hub.commit()
  const released = hub.git('rev-parse', 'HEAD')
  hub.change({ merge: true })
  const moved = hub.deploy()
  assert.equal(moved.status, 1, moved.output)
  assert.match(moved.output, /The checkout moved/)
  assert.ok(!moved.commands.some(line => /hosting/.test(line)))
  assert.deepEqual([record(hub).commit, record(hub).status, locked(hub)], [released, 'failed', false])
})
test('untraceable source needs the same approval, and Functions cannot be deployed outside a release', (t) => {
  const hub = launcher(t, { code: 'require(file)' })
  const refused = hub.deploy()
  assert.equal(refused.status, 1)
  assert.match(refused.output, /cannot be traced \(Dynamic require: functions\/group\.js\)[\s\S]*--allow-broad/)
  assert.deepEqual(refused.commands, [])
  assert.equal(hub.deploy('--plan-functions').status, 0)
  const direct = spawnSync(process.execPath, [path.resolve(__dirname, '../../scripts/deploy-functions.cjs'), '--project', 'test-project', '--all-functions'], { encoding: 'utf8' })
  assert.equal(direct.status, 1)
  assert.match(direct.stderr, /sh edge\/deploy\.sh/)
})
