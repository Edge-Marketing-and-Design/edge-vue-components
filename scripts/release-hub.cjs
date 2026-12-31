// One manually started release of a whole Hub: a single pinned commit and a
// single lock from the build to the last stage, with a saved record of each
// stage. Started by edge/deploy.sh. Nothing starts it automatically, and it never
// starts another release for commits that arrive while it runs.
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { DeployCloud } = require('./function-deploy-cloud.cjs')
const { STOP_SIGNALS, lockOwner, runCaptured, runFunctionsStage } = require('./deploy-functions.cjs')
const { classifyFailure, duration, sleep } = require('./function-deploy-retry.cjs')

const STAGES = ['build', 'functions', 'hosting', 'firestore', 'storage']
const STAGE_RETRY_DELAYS = [30, 120].map(value => value * 1000)

function createGit(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  return {
    head: () => git('rev-parse', 'HEAD'),
    upstream: () => git('rev-parse', '@{upstream}'),
    changed: () => git('status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean).map(line => line.trim().replace(/^\S+\s+/, '')),
    // Best effort: only used to mention newer work at the end.
    waiting: (commit) => {
      try { git('fetch', '--quiet'); return Number(git('rev-list', '--count', `${commit}..@{upstream}`)) } catch { return null }
    },
  }
}

// Fingerprint of what Hosting will upload, so a second build in the same folder
// cannot replace it between the build and its upload.
function hostingOutput(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8')).hosting
  const hash = createHash('sha256')
  let files = 0
  const visit = (file, name) => {
    const stat = fs.statSync(file)
    if (stat.isDirectory()) { for (const entry of fs.readdirSync(file).sort()) visit(path.join(file, entry), `${name}/${entry}`); return }
    files++
    hash.update(`${name}\0${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}\n`)
  }
  for (const site of [config].flat().filter(site => site?.public)) {
    const directory = path.join(root, site.public)
    if (!fs.existsSync(directory)) throw new Error(`The build did not produce ${site.public}`)
    visit(directory, site.public)
  }
  if (config && !files) throw new Error('The build produced nothing for Hosting')
  return hash.digest('hex')
}

async function releaseHub({ root, projectId, cloud, commit, all = false, allowBroad = false, git = createGit(root), runFunctions = runFunctionsStage, runCommand = runCaptured, output = hostingOutput, pause = sleep, log = console.log }) {
  if (!/^[a-f0-9]{40}$/.test(commit || '')) throw new Error('A release needs the full commit it was started for')
  const assertPinned = () => {
    if (git.head() !== commit) throw new Error(`The checkout moved from ${commit.slice(0, 8)} to ${git.head().slice(0, 8)} during the release. Nothing after this point was released`)
    const changed = git.changed()
    if (changed.length) throw new Error(`Tracked files changed during the release: ${changed.slice(0, 10).join(', ')}`)
  }
  assertPinned()
  if (git.upstream() !== commit) throw new Error('The commit is not the current origin/main. Pull or push, then start again')

  const stopping = new AbortController()
  const stop = () => stopping.abort()
  const checkStopped = () => { if (stopping.signal.aborted) throw new Error('Release interrupted') }
  let lock = null, failure = null, record = null, generation = '0', stage = null, built = null
  const save = async () => { generation = await cloud.writeRelease(record, generation) }
  STOP_SIGNALS.forEach(signal => process.on(signal, stop))
  try {
    await cloud.ensureBucket({ create: true })
    checkStopped()
    lock = await cloud.acquireLock(lockOwner())
    const previous = await cloud.readRelease()
    if (previous.record && previous.record.projectId !== projectId) throw new Error('The saved release record belongs to another project')
    generation = previous.generation
    const resumed = previous.record?.commit === commit && previous.record.status !== 'complete'
    record = {
      version: 1, projectId, commit, attempt: resumed ? previous.record.attempt + 1 : 1, operator: os.hostname(), status: 'running', startedAt: new Date().toISOString(),
      lastComplete: previous.record?.status === 'complete' ? { commit: previous.record.commit, finishedAt: previous.record.finishedAt } : previous.record?.lastComplete || null,
      stages: Object.fromEntries(STAGES.map(name => [name, { status: 'pending' }])),
    }
    if (previous.record && previous.record.status !== 'complete') log(`The last release, ${previous.record.commit.slice(0, 8)}, did not finish (${STAGES.filter(name => previous.record.stages?.[name]?.status !== 'complete').join(', ')}). This one covers all stages.`)
    log(`Releasing ${commit.slice(0, 8)} to ${projectId}, attempt ${record.attempt}: ${STAGES.join(', ')}.`)
    await save()

    // Every stage can be repeated safely. The Functions stage skips the ones an
    // earlier attempt already verified.
    const firebase = target => async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          await runCommand('firebase', ['deploy', '--only', target, '--project', projectId], { root, label: code => `Deploying ${target} failed (${code})` })
          return {}
        } catch (error) {
          checkStopped()
          const kind = classifyFailure(error.output)
          if (kind === 'sign-in') throw new Error(`The Firebase CLI sign-in was rejected. Run "firebase login --reauth", then rerun this command. ${error.message}`)
          if (!kind || attempt >= STAGE_RETRY_DELAYS.length) throw error
          log(`  ${error.message}, for a temporary reason. Trying again in ${duration(STAGE_RETRY_DELAYS[attempt])}.`)
          await pause(STAGE_RETRY_DELAYS[attempt], stopping.signal)
        }
      }
    }
    const work = {
      build: async () => {
        // As before, the build itself chooses its own NODE_ENV.
        await runCommand('pnpm', ['run', 'generate'], { root, env: { ...process.env }, label: code => `The build failed (${code})` })
        built = output(root)
        return { output: built }
      },
      functions: async () => {
        const plan = await runFunctions({ root, projectId, cloud, commit, all, allowBroad, heldLock: lock })
        return { deployed: plan.selectedNames.length }
      },
      hosting: async () => {
        if (output(root) !== built) throw new Error('The built site changed after this release built it')
        return firebase('hosting')()
      },
      firestore: firebase('firestore'),
      storage: firebase('storage'),
    }
    for (stage of STAGES) {
      checkStopped()
      await cloud.assertLockHeld(lock)
      assertPinned()
      log(`Stage ${STAGES.indexOf(stage) + 1}/${STAGES.length}: ${stage}`)
      record.stages[stage] = { status: 'running', startedAt: new Date().toISOString() }
      await save()
      checkStopped()
      const result = await work[stage]()
      checkStopped()
      // Files may have changed while the stage was reading them.
      assertPinned()
      record.stages[stage] = { ...record.stages[stage], status: 'complete', finishedAt: new Date().toISOString(), ...result }
      await save()
    }
    stage = null
    record.status = 'complete'
    record.finishedAt = new Date().toISOString()
    await save()
    log(`Release ${commit.slice(0, 8)} is complete.`)
    const waiting = git.waiting(commit)
    if (waiting) log(`${waiting} newer commit(s) are on origin/main. They are not released; start another release when you want them.`)
  } catch (error) {
    failure = error
  } finally {
    // Cleanup must finish even after an interrupt.
    cloud.signal = null
    const interrupted = stopping.signal.aborted
    if (interrupted && record?.status !== 'complete') failure ||= new Error('Release interrupted')
    if (failure && record && record.status !== 'complete') {
      record.status = interrupted ? 'interrupted' : 'failed'
      record.finishedAt = new Date().toISOString()
      if (stage) record.stages[stage] = { ...record.stages[stage], status: record.status }
      try { await save() } catch (error) { log(`The release record could not be updated (${error.message}). It still says "running".`) }
      const left = STAGES.filter(name => record.stages[name].status !== 'complete')
      log(`Release ${commit.slice(0, 8)} is NOT complete. Unfinished: ${left.join(', ')}. Rerun the same command to finish it.`)
    }
    if (lock !== null) {
      try { await cloud.releaseLock(lock) } catch (error) {
        log(`The deployment lock could not be released (${error.message}). Once no deployment is running, remove it with:\n  ${cloud.lockRemovalCommand(lock)}`)
        failure ||= new Error('The release finished, but the deployment lock is still held')
      }
    }
    STOP_SIGNALS.forEach(signal => process.removeListener(signal, stop))
  }
  if (failure) throw failure
  return record
}

async function main(argv) {
  const values = {}, flags = new Set()
  for (let index = 0; index < argv.length; index++) {
    if (['--project', '--region', '--commit'].includes(argv[index])) values[argv[index].slice(2)] = argv[++index]
    else if (['--all-functions', '--allow-broad'].includes(argv[index])) flags.add(argv[index])
    else throw new Error(`Unknown release argument: ${argv[index]}`)
  }
  const cloud = new DeployCloud({ projectId: values.project, location: values.region, bucket: process.env.DEPLOY_STATE_BUCKET })
  await releaseHub({ root: path.resolve(__dirname, '../..'), projectId: values.project, cloud, commit: values.commit, all: flags.has('--all-functions'), allowBroad: flags.has('--allow-broad') })
}

if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  console.error(`Release stopped: ${error.message}`)
  process.exitCode = 1
})
module.exports = { STAGES, hostingOutput, releaseHub }
