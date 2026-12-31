// Decide what a check of a live Function proves. Being unable to look is not
// evidence that something is wrong, so it must never create deployment work.
//
//   mismatch     seen on the server: wrong settings, traffic or revision
//   different    the server runs other source, or another version replaced ours
//   settling     Google has not finished, or evidence is still missing
//   denied       our sign-in or permission was refused; more reads won't help
//   unavailable  the check itself failed after its own retries
const { DifferentSourceError } = require('./function-deploy-proof.cjs')

class CheckError extends Error {
  constructor(kind, message) { super(message); this.kind = kind }
}
function checkKind(error) {
  if (error instanceof CheckError) return error.kind
  if (error instanceof DifferentSourceError) return 'different'
  return [401, 403].includes(error?.status) || error?.denied ? 'denied' : 'unavailable'
}

const WORKERS = 8
const MAX_ROUNDS = 6
// Each failed read has already been retried for about two minutes. If this many
// fail and none succeeds, the service is down; stop asking.
const OUTAGE = WORKERS
const identity = remote => remote ? JSON.stringify([remote.state, remote.updateTime, remote.serviceConfig?.revision || '']) : 'missing'

// Checks every Function against its checkpoint until one complete inventory
// agrees with everything verified. Writes nothing. Returns:
//   problems   Map of key -> { kind, message } for what does not hold
//   confirmed  keys seen wrong twice in a row with an unchanged version
//   refreshed  Map of key -> checkpoint fields for our own versions that settled late
async function verifyRelease({ cloud, inventory, state, shipped, proveSource, wait, delays, checkStopped }) {
  const verified = new Map(), problems = new Map(), refreshed = new Map(), sightings = new Map()
  let denied = null

  async function check(key, item, remote) {
    const entry = state.functions[key]
    if (!remote) throw new CheckError('settling', 'it is missing on the server')
    if (remote.state !== 'ACTIVE') throw new CheckError('settling', `it is ${remote.state || 'not ACTIVE'} on the server`)
    const changed = remote.updateTime !== entry?.remoteUpdateTime
    if (changed && !shipped.has(key)) throw new CheckError('different', 'another deployment changed it during this run')
    if (!changed && entry.revision && remote.serviceConfig?.revision && entry.revision !== remote.serviceConfig.revision)
      throw new CheckError('mismatch', 'its revision is not the one that was verified')
    await cloud.assertHealthy(item, remote)
    if (!changed) return
    // Newer than the checkpoint of a Function this run deployed. It is still
    // ours only if the server holds the same source.
    const source = await proveSource(item, remote)
    if (!source) throw new CheckError('different', 'another deployment replaced it during this run')
    refreshed.set(key, { remoteUpdateTime: remote.updateTime, source, ...(remote.serviceConfig?.revision ? { revision: remote.serviceConfig.revision } : {}) })
  }
  async function checkAll(keys, latest) {
    const queue = [...keys]
    let failures = 0, successes = 0
    await Promise.all(Array.from({ length: WORKERS }, async () => {
      while (queue.length) {
        checkStopped()
        const key = queue.shift()
        if (denied || (failures >= OUTAGE && !successes)) {
          problems.set(key, { kind: denied ? 'denied' : 'unavailable', message: denied || 'not checked, because Google is not answering' })
          continue
        }
        refreshed.delete(key)
        try {
          await check(key, inventory[key], latest[key])
          successes++
          verified.set(key, identity(latest[key]))
          problems.delete(key)
          sightings.delete(key)
        } catch (error) {
          checkStopped()
          const kind = checkKind(error)
          if (kind === 'denied') denied = error.message
          if (kind === 'unavailable') failures++
          else successes++
          const seen = `${identity(latest[key])} ${error.message}`, before = sightings.get(key)
          if (kind === 'mismatch') sightings.set(key, { seen, count: before?.seen === seen ? before.count + 1 : 1 })
          else if (kind !== 'unavailable' && kind !== 'denied') sightings.delete(key)
          problems.set(key, { kind, message: error.message, at: identity(latest[key]) })
        }
      }
    }))
  }

  let latest = await cloud.listFunctions()
  let work = Object.keys(inventory)
  for (let round = 1; ; round++) {
    checkStopped()
    await checkAll(work, latest)
    // Look again: anything may have changed while those checks were running,
    // including Functions that passed in an earlier round.
    const compare = (next) => {
      const again = new Set()
      for (const key of Object.keys(inventory)) {
        const now = identity(next[key])
        if (verified.has(key) ? verified.get(key) !== now : !['different', undefined].includes(problems.get(key)?.kind) && problems.get(key).at !== undefined && problems.get(key).at !== now) {
          verified.delete(key)
          refreshed.delete(key)
          again.add(key)
        }
      }
      return again
    }
    latest = await cloud.listFunctions()
    const again = compare(latest)
    const unsettled = [...problems].filter(([key, { kind }]) => kind === 'settling' || (kind === 'mismatch' && sightings.get(key)?.count < 2)).map(([key]) => key)
    if (!again.size && !unsettled.length) break
    if (round >= MAX_ROUNDS || denied) {
      for (const key of again) if (!problems.has(key) || verified.has(key)) problems.set(key, { kind: 'settling', message: 'it kept changing while it was being checked' })
      break
    }
    if (unsettled.length) {
      await wait(delays[Math.min(round - 1, delays.length - 1)])
      latest = await cloud.listFunctions()
      for (const key of compare(latest)) again.add(key)
    }
    work = [...new Set([...again, ...unsettled])]
  }
  checkStopped()
  const confirmed = [...problems].filter(([key, { kind }]) => kind === 'mismatch' && sightings.get(key)?.count >= 2).map(([key]) => key)
  return { problems, confirmed, refreshed }
}

const some = (keys, problems) => `${keys.slice(0, 10).map(key => `${key} (${problems.get(key).message})`).join('; ')}${keys.length > 10 ? `; and ${keys.length - 10} more` : ''}`
function explainProblems(problems, confirmed) {
  const redeploy = [...problems].filter(([key, { kind }]) => kind === 'different' || confirmed.includes(key)).map(([key]) => key)
  const unknown = [...problems.keys()].filter(key => !redeploy.includes(key))
  const denied = [...problems.values()].some(problem => problem.kind === 'denied')
  return [`The release is not complete. ${problems.size} Function(s) could not be confirmed.`,
    redeploy.length && `${redeploy.length} no longer match this release and stay pending: ${some(redeploy, problems)}.`,
    unknown.length && `${unknown.length} could not be checked, which is not a reason to deploy them again: ${some(unknown, problems)}.`,
    denied && 'Sign in with "gcloud auth login" or restore read access first.',
    `Rerun the same command: it ${redeploy.length ? 'deploys only the pending Functions and ' : ''}checks everything again.`].filter(Boolean).join(' ')
}

module.exports = { CheckError, checkKind, explainProblems, verifyRelease }
