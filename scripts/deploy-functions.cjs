const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { execFileSync, spawn } = require('node:child_process')
const { createRequire } = require('node:module')
const { VERSION, buildInventory, makePlan } = require('./function-deploy-plan.cjs')
const { DeployCloud } = require('./function-deploy-cloud.cjs')
const { recoverBaselines } = require('./function-deploy-baseline.cjs')
const { DifferentSourceError, createSourceProof } = require('./function-deploy-proof.cjs')
const { createSourceGuard, snapshotInputs } = require('./function-deploy-guard.cjs')
const { classifyFailure, duration, reportedSuccesses, retrySteps, sleep } = require('./function-deploy-retry.cjs')

// Firebase CLI batches take about a minute. This floor keeps small retries well
// under Google's limit of 60 Function changes a minute.
const MIN_BATCH_INTERVAL = 30 * 1000
const SETTLE_DELAYS = [5, 10, 20, 30, 60].map(value => value * 1000)
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

function discoverEndpoints(root, projectId) {
  const functionsDir = path.join(root, 'functions')
  const localRequire = createRequire(path.join(functionsDir, 'package.json'))
  let sdkRoot = path.dirname(localRequire.resolve('firebase-functions'))
  while (!fs.existsSync(path.join(sdkRoot, 'package.json'))) {
    const parent = path.dirname(sdkRoot)
    if (parent === sdkRoot) throw new Error('Unable to locate Firebase SDK discovery')
    sdkRoot = parent
  }
  const loader = path.join(sdkRoot, 'lib/runtime/loader.js')
  const marker = '__HUB_DEPLOY_ENDPOINTS__'
  const script = `require(${JSON.stringify(loader)}).loadStack(${JSON.stringify(functionsDir)}).then(stack => { process.stdout.write(${JSON.stringify(marker)} + JSON.stringify(stack.endpoints), () => process.exit(0)) }).catch(() => process.exit(1))`
  let output
  try { output = execFileSync(process.execPath, ['-e', script], {
    cwd: functionsDir, timeout: 60000, maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, NODE_ENV: 'production', GCLOUD_PROJECT: projectId, GOOGLE_CLOUD_PROJECT: projectId },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString() } catch { throw new Error('Local Firebase endpoint discovery failed; check installed Functions dependencies and production configuration') }
  const offset = output.lastIndexOf(marker)
  if (offset < 0) throw new Error('Firebase discovery did not return endpoints')
  try { return JSON.parse(output.slice(offset + marker.length)) } catch { throw new Error('Invalid Firebase discovery metadata') }
}

// Shows the CLI's output as it arrives and keeps a copy, so a failed batch can
// be explained: which Functions deployed, and whether waiting would help.
function runFirebase(args, root) {
  return new Promise((resolve, reject) => {
    const child = spawn('firebase', args, { cwd: root, env: { ...process.env, NODE_ENV: 'production' }, stdio: ['inherit', 'pipe', 'pipe'] })
    let output = ''
    for (const stream of ['stdout', 'stderr']) {
      child[stream].setEncoding('utf8')
      child[stream].on('data', (text) => { process[stream].write(text); output = (output + text).slice(-4 * 1024 * 1024) })
    }
    const interrupt = () => child.kill('SIGTERM')
    STOP_SIGNALS.forEach(signal => process.once(signal, interrupt))
    const cleanup = () => STOP_SIGNALS.forEach(signal => process.removeListener(signal, interrupt))
    child.once('error', error => { cleanup(); reject(error) })
    child.once('close', (code, signal) => {
      cleanup()
      if (code === 0) resolve()
      else reject(Object.assign(new Error(`Function batch failed (${signal || code}); it remains pending for the next deploy`), { output }))
    })
  })
}

function firebaseBatchArgs({ batch, inventory, remote, projectId }) {
  const args = ['deploy', '--only', batch.map(name => `functions:${name}`).join(','), '--project', projectId, '--non-interactive']
  const needsRetryConfirmation = Object.entries(inventory).some(([key, item]) => batch.includes(item.name)
    && item.eventTrigger?.retry === true
    && remote[key]?.eventTrigger?.retryPolicy !== 'RETRY_POLICY_RETRY')
  if (!needsRetryConfirmation) return args

  // Firebase's --force accepts retry policies, but also skips deletion and
  // unsafe-migration prompts. Its name selectors also match hyphenated children.
  // Verify every matched remote endpoint before enabling it for this batch.
  const matchesSelector = name => batch.some(selected => name === selected || name.startsWith(`${selected}-`))
  for (const item of Object.values(inventory)) {
    if (matchesSelector(item.name) && !batch.includes(item.name))
      throw new Error(`Cannot accept retry policy: Firebase's selector also matches ${item.name}, which is outside this batch`)
  }
  for (const [key, deployed] of Object.entries(remote)) {
    const name = key.slice(key.indexOf('/') + 1)
    if (!matchesSelector(name)) continue
    const local = inventory[key]
    if (!local || !batch.includes(local.name))
      throw new Error(`Cannot accept retry policy: Firebase's selector also matches ${key}, which is outside this batch or removed locally`)
    const environment = local.platform === 'gcfv2' ? 'GEN_2' : 'GEN_1'
    if (deployed.environment !== environment
      || (deployed.eventTrigger?.eventType || null) !== (local.eventTrigger?.eventType || null))
      throw new Error(`Cannot accept retry policy while changing the generation or trigger type of ${key}; deploy that migration explicitly`)
  }
  args.push('--force')
  return args
}

async function deployFunctions({ root, projectId, cloud, inventory, all = false, planOnly = false, runBatch = runFirebase, verifySource = () => {}, recoverBaseline = null, pause = sleep, proveSource = async () => null, commit = '', log = console.log }) {
  const bucketExists = await cloud.ensureBucket({ create: !planOnly })
  let lock = null
  let failure = null
  const stopping = new AbortController()
  const stop = () => stopping.abort()
  const checkStopped = () => { if (stopping.signal.aborted) throw new Error('Deployment interrupted') }
  // From before the lock exists until it is released, an interrupt ends the
  // current step and still releases the lock.
  if (!planOnly) STOP_SIGNALS.forEach(signal => process.on(signal, stop))
  try {
    if (!planOnly) {
      lock = await cloud.acquireLock(`${os.hostname()}:${process.pid}:${randomUUID()}`)
      // Not during acquisition: a lock whose answer was lost must be resolved.
      cloud.signal = stopping.signal
      checkStopped()
    }
    const saved = bucketExists ? await cloud.readState() : { state: null, generation: '0' }
    const remote = await cloud.listFunctions()
    checkStopped()
    // Validate existing state before attempting any historical recovery.
    makePlan({ projectId, inventory, state: saved.state, remote, all })
    const requireSourceProof = !!recoverBaseline && !all
    const mismatched = new Set()
    const baselines = requireSourceProof ? await recoverBaseline({ state: saved.state, remote, mismatched, log }) : {}
    const plan = makePlan({ projectId, inventory, state: saved.state, remote, all, baselines, mismatched, requireSourceProof })
    log(`Functions: ${plan.selectedNames.length} selected, ${Object.keys(inventory).length} regional endpoints inventoried; ${plan.batches.length} batch(es).`)
    if (!saved.state) log('No shared baseline: the first deployment selects all Functions.')
    const reasonCounts = {}
    for (const reasons of Object.values(plan.selectionReasons))
      for (const reason of reasons) reasonCounts[reason] = (reasonCounts[reason] || 0) + 1
    for (const [reason, count] of Object.entries(reasonCounts)) log(`  Selection reason: ${reason} (${count} regional endpoint(s))`)
    for (const batch of plan.batches) log(`  ${batch.join(', ')}`)
    for (const [key, reasons] of Object.entries(plan.selectionReasons)) {
      log(`    ${key}: ${reasons.join('; ')}`)
      for (const change of plan.inputChanges?.[key] || []) log(`      ${change}`)
    }
    if (plan.baselineUpgrades.length) log(`  ${plan.baselineUpgrades.length} matching legacy checkpoint(s) can upgrade without deploying.`)
    if (planOnly) return plan
    // Let a waiting interrupt arrive after the synchronous source analysis.
    await new Promise(resolve => setImmediate(resolve))
    checkStopped()
    if (!all && Object.values(plan.selectionReasons).some(reasons => reasons.includes('unverified legacy deployed source')))
      throw new Error('Legacy deployed source could not be verified. Resolve source-read permissions/configuration or explicitly request --all-functions; no checkpoints were promoted.')

    const state = saved.state ? {
      ...saved.state, version: VERSION,
      functions: Object.fromEntries(Object.entries(saved.state.functions).map(([key, entry]) => [key, {
        ...entry, fingerprintVersion: entry.fingerprintVersion || saved.state.version,
      }])),
    } : { version: VERSION, projectId, functions: {} }
    let generation = saved.generation
    if (saved.state && (saved.state.version !== VERSION || plan.baselineUpgrades.length || Object.keys(plan.baselineConversions).length)) {
      await verifySource()
      const latest = await cloud.listFunctions()
      for (const key of new Set([...plan.baselineUpgrades, ...Object.keys(plan.baselineConversions)])) {
        if (latest[key]?.state !== 'ACTIVE' || latest[key]?.updateTime !== saved.state.functions[key].remoteUpdateTime)
          throw new Error('Server Function changed during baseline recovery; no checkpoints were promoted. Rerun the plan.')
      }
      for (const [key, candidate] of Object.entries(plan.baselineConversions)) {
        state.functions[key] = { ...state.functions[key], fingerprint: candidate.fingerprint, fingerprintVersion: VERSION, inputSummary: candidate.inputSummary,
          reconciliation: { method: 'exact-deployed-source-fingerprint', sourceArchive: candidate.sourceArchive, previousFingerprintVersion: candidate.legacyVersion } }
      }
      for (const key of plan.baselineUpgrades) {
        state.functions[key] = { ...state.functions[key], fingerprint: inventory[key].fingerprint, fingerprintVersion: VERSION, inputSummary: inventory[key].inputSummary }
      }
      checkStopped()
      if (saved.state.version !== VERSION) await cloud.backupState?.(saved.state, VERSION)
      generation = await cloud.writeState(state, generation)
    }
    let known = remote
    let lastStart = 0
    const wait = milliseconds => pause(milliseconds, stopping.signal)

    // Google can report a Function deployed moments before its new revision is
    // ready. Accept it once its version is new and settled, it is healthy, and
    // its source is ours. Anything else is rejected with the reason.
    async function settle(entries) {
      const accepted = [], rejected = []
      let remaining = entries
      for (let attempt = 0; remaining.length; attempt++) {
        const problems = new Map(), candidates = []
        const first = await cloud.listFunctions()
        for (const [key, item] of remaining) {
          try {
            if (!first[key]?.updateTime || first[key].updateTime === known[key]?.updateTime) throw new Error('its version on the server did not change')
            await cloud.assertHealthy(item, first[key])
            candidates.push([key, item])
          } catch (error) { problems.set(key, error.message) }
        }
        if (candidates.length) {
          await wait(SETTLE_DELAYS[0])
          const latest = await cloud.listFunctions()
          for (const [key, item] of candidates) {
            if (latest[key]?.updateTime !== first[key].updateTime) { problems.set(key, 'it is still changing on the server'); continue }
            try { accepted.push([key, item, latest[key], await proveSource(item, latest[key])]) } catch (error) {
              if (error instanceof DifferentSourceError) rejected.push([key, item, error.message])
              else problems.set(key, error.message)
            }
          }
        }
        checkStopped()
        remaining = remaining.filter(([key]) => problems.has(key))
        if (attempt >= SETTLE_DELAYS.length) {
          rejected.push(...remaining.map(([key, item]) => [key, item, problems.get(key)]))
          break
        }
        if (remaining.length) await wait(SETTLE_DELAYS[attempt])
      }
      return { accepted, rejected }
    }
    // Saves every Function that can be proven, and returns the others.
    async function checkpoint(entries) {
      const { accepted, rejected } = await settle(entries)
      const saved = []
      for (const [key, item, deployed, source] of accepted) {
        try {
          for (let attempt = 0; item.callable; attempt++) {
            try { await cloud.ensureInvoker(item, deployed, log); break } catch (error) {
              checkStopped()
              if (attempt >= 2) throw error
              await wait(SETTLE_DELAYS[attempt + 1])
            }
          }
          saved.push([key, item, deployed, source])
        } catch (error) {
          checkStopped()
          rejected.push([key, item, error.message])
        }
      }
      for (const [key, item, deployed, source] of saved) {
        state.functions[key] = { fingerprint: item.fingerprint, fingerprintVersion: VERSION, inputSummary: item.inputSummary, remoteUpdateTime: deployed.updateTime, deployedAt: new Date().toISOString(),
          ...(source ? { source } : {}), ...(deployed.serviceConfig?.revision ? { revision: deployed.serviceConfig.revision } : {}), ...(commit ? { commit } : {}) }
      }
      if (saved.length) generation = await cloud.writeState(state, generation)
      return { saved: new Set(saved.map(([key]) => key)), rejected }
    }
    // Deploys these names. Returns null, or the names still pending and why.
    async function deployNames(names, label) {
      const early = lastStart + MIN_BATCH_INTERVAL - Date.now()
      if (early > 0) await wait(early)
      checkStopped()
      cloud.renewToken?.()
      await verifySource()
      // Versions just before this deployment, to recognize the ones it creates.
      known = await cloud.listFunctions()
      const args = firebaseBatchArgs({ batch: names, inventory, remote: known, projectId })
      if (args.includes('--force')) log('Accepting the retry policies configured in the selected Functions; deletion and trigger/generation migration guards passed.')
      const entries = Object.entries(inventory).filter(([, item]) => names.includes(item.name))
      const started = lastStart = Date.now()
      const progress = setInterval(() => log(`  ${label} is still deploying (${duration(Date.now() - started)} so far).`), 60 * 1000)
      let error = null
      try { await runBatch(args, root) } catch (batchError) { error = batchError } finally { clearInterval(progress) }
      checkStopped()
      if (!error) {
        await verifySource()
        const { rejected } = await checkpoint(entries)
        if (rejected.length) throw new Error(`Firebase reported success, but these Functions could not be verified and stay pending: ${rejected.map(([key, , reason]) => `${key} (${reason})`).join('; ')}`)
        return null
      }
      // Part of a failed batch may have deployed. Checkpoint a Function only if
      // the CLI named it as successful and it passes the same proof, health and
      // access checks as any other. Everything else stays pending.
      const pending = new Set(names)
      const reported = reportedSuccesses(error.output)
      if (reported.size) {
        try {
          await verifySource()
          const { saved, rejected } = await checkpoint(entries.filter(([key]) => reported.has(key)))
          for (const [key, , reason] of rejected) log(`  ${key} stays pending: ${reason}`)
          for (const name of names) if (entries.every(([key, item]) => item.name !== name || saved.has(key))) pending.delete(name)
        } catch (recoveryError) {
          checkStopped()
          log(`  Could not record the Functions that did deploy: ${recoveryError.message}`)
          throw error
        }
      }
      // A later CLI step, such as image cleanup, can fail after every Function deployed.
      if (!pending.size) return null
      const kind = classifyFailure(error.output)
      if (kind === 'sign-in') throw new Error(`The Firebase CLI sign-in was rejected. Run "firebase login --reauth", then rerun this command; finished Functions are saved. ${error.message}`)
      return { pending: [...pending], error, kind }
    }

    const total = plan.selectedNames.length
    const began = Date.now()
    let finished = 0
    for (const [index, batch] of plan.batches.entries()) {
      const label = `Batch ${index + 1}/${plan.batches.length}`
      const left = finished ? `, about ${duration((Date.now() - began) / finished * (total - finished))} left` : ''
      log(`Deploying Functions batch ${index + 1}/${plan.batches.length} at ${new Date().toLocaleTimeString()} (${finished} of ${total} done${left})...`)
      let groups = [batch]
      for (let attempt = 0; groups.length; attempt++) {
        const failures = []
        for (const names of groups) {
          const result = await deployNames(names, label)
          if (!result) continue
          if (!result.kind) throw result.error
          failures.push(result)
        }
        groups = []
        if (!failures.length) break
        const pending = failures.flatMap(result => result.pending)
        const kind = failures.some(result => result.kind === 'quota') ? 'quota' : 'temporary'
        const step = retrySteps(kind)[attempt]
        if (!step) throw failures.at(-1).error
        log(`${label}: ${pending.length} Function(s) not deployed, because of ${kind === 'quota' ? 'a Google usage limit' : 'a temporary Google or network failure'}: ${pending.join(', ')}`)
        log(`  Everything else is saved. Waiting ${duration(step.wait)}, then retrying only these. This is expected; leave it running.`)
        for (let remaining = step.wait; remaining > 0; remaining -= 60 * 1000) {
          if (remaining < step.wait) log(`  Still waiting: ${duration(remaining)} until the retry.`)
          await wait(Math.min(remaining, 60 * 1000))
        }
        for (let offset = 0; offset < pending.length; offset += step.size) groups.push(pending.slice(offset, offset + step.size))
      }
      finished += batch.length
    }
    if (total) log(`Functions finished: ${total} deployed in ${duration(Date.now() - began)}.`)
    return plan
  } catch (error) {
    failure = error
    throw error
  } finally {
    STOP_SIGNALS.forEach(signal => process.removeListener(signal, stop))
    cloud.signal = null
    if (lock !== null) {
      try { await cloud.releaseLock(lock) } catch (error) {
        // Never hide why the deployment stopped behind the lock's own failure.
        log(`The deployment lock could not be released (${error.message}). Once no deployment is running, remove it with:`)
        log(`  ${cloud.lockRemovalCommand?.(lock) || 'see docs/engineering/functions-deployment.md'}`)
        if (!failure) throw new Error('The Functions deployed, but the deployment lock is still held')
      }
    }
  }
}

function currentCommit(root) {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' }
}

// Code the tracer cannot follow widens every Function that loads it. Name the
// file when that is most of the deployment, so the cause is visible and fixable.
function broadFallbacks(inventory) {
  const items = Object.values(inventory)
  const counts = {}
  for (const item of items) for (const reason of item.dependencyFallbacks || []) counts[reason] = (counts[reason] || 0) + 1
  return Object.entries(counts).filter(([, count]) => count > 1 && count > items.length / 2)
    .map(([reason, count]) => `Broad dependency fallback, ${count} of ${items.length} regional endpoints: ${reason}`)
}

// The Firebase CLI signs in separately from gcloud. Find out before the build.
// Only a rejected sign-in stops here; anything else is left to the deployment.
function checkFirebaseSignIn(projectId, root, execute = execFileSync) {
  try {
    execute('firebase', ['functions:list', '--project', projectId, '--json'], { cwd: root, timeout: 60000, maxBuffer: 50 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (classifyFailure(`${error.stdout || ''}\n${error.stderr || ''}`) === 'sign-in')
      throw new Error('The Firebase CLI sign-in was rejected. Run "firebase login --reauth", then rerun this command')
  }
}

async function main(argv) {
  let projectId = ''
  let region = 'us-central1'
  let all = false
  let planOnly = false
  let checkLock = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--project') projectId = argv[++index]
    else if (arg === '--region') region = argv[++index]
    else if (arg === '--all-functions') all = true
    else if (arg === '--plan-functions') planOnly = true
    else if (arg === '--check-lock') checkLock = true
    else throw new Error(`Unknown Functions deployment argument: ${arg}`)
  }
  const root = path.resolve(__dirname, '../..')
  const cloud = new DeployCloud({ projectId, location: region, bucket: process.env.DEPLOY_STATE_BUCKET })
  if (checkLock) {
    await cloud.assertNoDeploymentLock()
    checkFirebaseSignIn(projectId, root)
    return
  }
  const before = snapshotInputs(root)
  const endpoints = discoverEndpoints(root, projectId)
  const environment = { ...process.env, NODE_ENV: 'production' }
  // Older fingerprint formats are slow to compute. Include only those that saved
  // checkpoints still use; a missing one selects a Function, never skips it.
  const saved = await cloud.ensureBucket() ? (await cloud.readState()).state : null
  const versions = new Set([VERSION, saved?.version, ...Object.values(saved?.functions || {}).map(entry => entry?.fingerprintVersion)].filter(Number.isInteger))
  const { planned: result, verifySource } = createSourceGuard({ root, before,
    trace: planned => buildInventory(root, endpoints, environment, { formats: planned ? [VERSION] : [...versions] }) })
  if (result.conservativeReasons.length) console.log(`Selecting ALL Functions, because the source cannot be traced: ${result.conservativeReasons.join('; ')}`)
  for (const line of broadFallbacks(result.inventory)) console.log(line)
  await deployFunctions({ root, projectId, cloud, inventory: result.inventory, commit: currentCommit(root), proveSource: createSourceProof({ root, cloud }), all: all || result.conservativeReasons.length > 0, planOnly, verifySource,
    recoverBaseline: options => recoverBaselines({ root, endpoints, environment, inventory: result.inventory, externalInputs: result.externalInputs, cloud, ...options }) })
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  // Do not print captured discovery output, HTTP bodies or credential commands.
  console.error(`Functions deployment aborted: ${error.message}`)
  process.exitCode = 1
})
module.exports = { broadFallbacks, checkFirebaseSignIn, discoverEndpoints, deployFunctions, runFirebase, firebaseBatchArgs }
