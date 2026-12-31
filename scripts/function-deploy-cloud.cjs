// Project-scoped cloud state. The constructor does no I/O; plan mode is read-only.
const { execFileSync } = require('node:child_process')
const { readSourceArchive } = require('./function-deploy-source.cjs')
const { compareSettings } = require('./function-deploy-settings.cjs')
const { CheckError } = require('./function-deploy-verification.cjs')
const { REQUEST_DELAYS, duration, sleep } = require('./function-deploy-retry.cjs')

class CloudApiError extends Error {
  constructor(status, operation) { super(`${operation} failed (HTTP ${status})`); this.status = status }
}

class DeployCloud {
  constructor({ projectId, bucket, location, fetchImpl = fetch, tokenProvider, commandRunner = execFileSync, sleepImpl = sleep, log = console.error } = {}) {
    if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId || '')) throw new Error('Invalid deployment project ID')
    this.projectId = projectId
    this.bucket = bucket || `${projectId}-hub-deploy-state`
    if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(this.bucket)) throw new Error('Invalid deployment state bucket')
    this.location = location || 'us-central1'
    this.fetch = fetchImpl
    this.commandRunner = commandRunner
    this.sleep = sleepImpl
    this.log = log
    this.signal = null
    this.tokenProvider = tokenProvider || (() => {
      try { return execFileSync('gcloud', ['auth', 'print-access-token', '--project', projectId], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }
      catch { throw Object.assign(new Error('gcloud could not provide an access token. Run "gcloud auth login", then rerun the deployment'), { denied: true }) }
    })
    this.stateName = 'functions/state-v1.json'
    this.lockName = 'functions/deploy-lock.json'
    this.releaseName = 'functions/release-v1.json'
  }
  // Drop the current token so the next request starts with a newer one.
  renewToken() { this.token = '' }
  // Sends one request, waiting out brief Google and network failures. 429 and
  // 401 mean the request was not carried out, so any request can be repeated.
  // After a dropped connection or 5xx it may have been: only reads and requests
  // marked `idempotent` are repeated, and `ambiguous` tells the caller.
  async send(url, { method = 'GET', body, idempotent = method === 'GET' } = {}) {
    const operation = `${method} ${new URL(url).pathname}`
    let renewed = false
    let ambiguous = false
    for (let attempt = 0; ;) {
      if (!this.token || Date.now() > this.tokenExpires) {
        // Requests that start together share one new token.
        this.renewing ||= Promise.resolve().then(() => this.tokenProvider()).finally(() => { this.renewing = null })
        this.token = await this.renewing
        this.tokenExpires = Date.now() + 10 * 60 * 1000
      }
      let response = null
      let failure = null
      const used = this.token
      try {
        response = await this.fetch(url, {
          method, headers: { Authorization: `Bearer ${used}`, 'Content-Type': 'application/json' },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000),
        })
      } catch (error) { failure = error }
      // gcloud hands back its own cached token, which may expire well before
      // the local refresh time, so a rejected token is fetched again once.
      if (response?.status === 401 && !renewed) {
        renewed = true
        // Another request may have replaced it already.
        if (this.token === used) this.renewToken()
        continue
      }
      const uncertain = !!failure || [500, 502, 503, 504].includes(response.status)
      const retry = response?.status === 429 || (uncertain && idempotent)
      if (!retry || attempt >= REQUEST_DELAYS.length) {
        if (failure) throw new Error(`${operation} failed (${failure.name === 'TimeoutError' ? 'no answer within 60 seconds' : 'network error'})`)
        return { response, ambiguous, operation }
      }
      ambiguous ||= uncertain
      const asked = Number(response?.headers.get('retry-after')) * 1000 || 0
      const wait = Math.max(REQUEST_DELAYS[attempt++], Math.min(asked, 120000))
      this.log(`  Google is ${response?.status === 429 ? 'limiting requests' : 'not answering'} (${failure ? 'network error' : `HTTP ${response.status}`}); trying again in ${duration(wait)}.`)
      await this.sleep(wait, this.signal)
      renewed = false
    }
  }
  async request(url, { optional404 = false, ...options } = {}) {
    const { response, ambiguous, operation } = await this.send(url, options)
    if (optional404 && response.status === 404) return null
    if (!response.ok) throw Object.assign(new CloudApiError(response.status, operation), { ambiguous })
    if (response.status === 204) return null
    // The parser's own message would quote the response.
    try { return await response.json() } catch { throw new Error(`${operation} returned an answer that could not be read`) }
  }
  objectUrl(name) { return `https://storage.googleapis.com/storage/v1/b/${this.bucket}/o/${encodeURIComponent(name)}` }
  async upload(name, value, generation) {
    try {
      return await this.request(`https://storage.googleapis.com/upload/storage/v1/b/${this.bucket}/o?uploadType=media&name=${encodeURIComponent(name)}&ifGenerationMatch=${generation}`, { method: 'POST', body: value, idempotent: true })
    } catch (error) {
      // An attempt whose answer was lost may have been saved. It is ours only
      // if the stored object is exactly what we sent.
      if (error.status !== 412 || !error.ambiguous) throw error
      const metadata = await this.request(this.objectUrl(name), { optional404: true })
      const stored = metadata && await this.request(`${this.objectUrl(name)}?alt=media&generation=${metadata.generation}`, { optional404: true })
      if (!stored || JSON.stringify(stored) !== JSON.stringify(value)) throw error
      return metadata
    }
  }
  async ensureBucket({ create = false } = {}) {
    const project = await this.request(`https://cloudresourcemanager.googleapis.com/v1/projects/${this.projectId}`)
    let bucket = await this.request(`https://storage.googleapis.com/storage/v1/b/${this.bucket}`, { optional404: true })
    if (!bucket && create) {
      try {
        bucket = await this.request(`https://storage.googleapis.com/storage/v1/b?project=${this.projectId}`, {
          method: 'POST', body: { name: this.bucket, location: this.location, iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: 'enforced' } },
        })
      } catch (error) {
        if (error.status !== 409) throw error
        bucket = await this.request(`https://storage.googleapis.com/storage/v1/b/${this.bucket}`)
      }
    }
    if (!bucket) return false
    if (String(bucket.projectNumber) !== String(project.projectNumber)
      || bucket.iamConfiguration?.publicAccessPrevention !== 'enforced'
      || bucket.iamConfiguration?.uniformBucketLevelAccess?.enabled !== true)
      throw new Error('Deployment state bucket must belong to this project and enforce public access prevention and uniform bucket access')
    return true
  }
  async readState() {
    const metadata = await this.request(this.objectUrl(this.stateName), { optional404: true })
    if (!metadata) return { state: null, generation: '0' }
    const state = await this.request(`${this.objectUrl(this.stateName)}?alt=media&generation=${metadata.generation}`)
    return { state, generation: metadata.generation }
  }
  // Keeps the last state an older runner could read. Written once per version.
  async backupState(state, version) {
    try { await this.upload(`functions/state-v1.before-v${version}.json`, state, '0') } catch (error) { if (error.status !== 412) throw error }
  }
  async writeState(state, generation) {
    const result = await this.upload(this.stateName, state, generation)
    return result.generation
  }
  async assertNoDeploymentLock() {
    const lock = await this.request(`${this.objectUrl(this.lockName)}?alt=media`, { optional404: true })
    if (!lock) return
    const machine = typeof lock.owner === 'string' ? lock.owner.split(':')[0] : ''
    const started = typeof lock.startedAt === 'string' && Number.isFinite(Date.parse(lock.startedAt))
      ? ` (started ${new Date(lock.startedAt).toISOString()})` : ''
    throw new Error(`Another deployment holds the lock${machine ? ` on ${machine}` : ''}${started}. Try again after it finishes.`)
  }
  async acquireLock(owner) {
    try {
      const lock = await this.upload(this.lockName, { owner, startedAt: new Date().toISOString() }, '0')
      return lock.generation
    } catch (error) {
      if (error.status === 412) {
        await this.assertNoDeploymentLock()
        throw new Error('Another deployment acquired the lock. Try again after it finishes.')
      }
      throw error
    }
  }
  async releaseLock(generation) {
    try {
      await this.request(`${this.objectUrl(this.lockName)}?ifGenerationMatch=${generation}`, { method: 'DELETE', idempotent: true })
    } catch (error) {
      // Already gone: an earlier attempt removed it, but its answer was lost.
      if (!error.ambiguous || ![404, 412].includes(error.status)) throw error
    }
  }
  // An operator may have removed the lock by hand and let someone else start.
  async assertLockHeld(generation) {
    const metadata = await this.request(this.objectUrl(this.lockName), { optional404: true })
    if (String(metadata?.generation) !== String(generation)) throw new Error('This deployment no longer holds the lock. Stopping before changing anything else.')
  }
  async readRelease() {
    const metadata = await this.request(this.objectUrl(this.releaseName), { optional404: true })
    return metadata ? { record: await this.request(`${this.objectUrl(this.releaseName)}?alt=media&generation=${metadata.generation}`), generation: metadata.generation } : { record: null, generation: '0' }
  }
  async writeRelease(record, generation) { return (await this.upload(this.releaseName, record, generation)).generation }
  lockRemovalCommand(generation) {
    return `gcloud storage rm gs://${this.bucket}/${this.lockName} --if-generation-match=${generation}`
  }
  async listFunctions() {
    const functions = {}
    // Gen 2 API lists both generations, distinguished by environment.
    let pageToken = ''
    do {
      const result = await this.request(`https://cloudfunctions.googleapis.com/v2/projects/${this.projectId}/locations/-/functions?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`)
      if (result.unreachable?.length) throw new Error('Some Function regions are unreachable; refusing incomplete inventory')
      for (const item of result.functions || []) {
        const [, region, name] = item.name.match(/\/locations\/([^/]+)\/functions\/([^/]+)$/) || []
        if (!region || !name) throw new Error('Invalid remote Function identity')
        functions[`${region}/${name}`] = item
      }
      pageToken = result.nextPageToken || ''
    } while (pageToken)
    return functions
  }
  async describeSource(remote) {
    const source = remote?.buildConfig?.sourceProvenance?.resolvedStorageSource
    if (!source?.bucket || !source.object || !/^\d+$/.test(source.generation || ''))
      throw new Error('Missing immutable deployed source provenance')
    const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(source.bucket)}/o/${encodeURIComponent(source.object)}?generation=${encodeURIComponent(source.generation)}`
    const metadata = await this.request(url)
    if (metadata.bucket !== source.bucket || metadata.name !== source.object || String(metadata.generation) !== String(source.generation) || !metadata.md5Hash)
      throw new Error('Deployed source metadata does not match its provenance')
    return { ...source, generation: String(source.generation), md5Hash: metadata.md5Hash, size: metadata.size }
  }
  async readSource(descriptor) { return readSourceArchive(this, descriptor) }
  // Throws a CheckError saying what was seen, or that nothing could be.
  async assertHealthy(item, remote) {
    if (!remote || remote.state !== 'ACTIVE') throw new CheckError('settling', `${item.name} is not ACTIVE after deployment`)
    if (item.platform !== 'gcfv2') return
    const service = remote.serviceConfig?.service
    if (!service?.startsWith(`projects/${this.projectId}/locations/${item.region}/services/`)) throw new CheckError('settling', `No matching Cloud Run service for ${item.name}`)
    const { problems, missing } = compareSettings(item.endpoint, remote)
    if (problems.length) throw new CheckError('mismatch', `${item.name} is running with different settings: ${problems.join('; ')}`)
    if (missing.length) throw new CheckError('settling', `the server does not report these settings of ${item.name}: ${missing.join(', ')}`)
    let ready
    try { ready = await this.request(`https://run.googleapis.com/v2/${service}`) } catch (error) {
      if (error.status === 404) throw new CheckError('mismatch', `the Cloud Run service of ${item.name} does not exist`)
      throw error
    }
    if (ready?.reconciling || !ready?.terminalCondition || String(ready.observedGeneration ?? '') !== String(ready.generation ?? ''))
      throw new CheckError('settling', `${item.name} is still being updated`)
    if (ready.terminalCondition.state !== 'CONDITION_SUCCEEDED'
      || !ready.latestCreatedRevision || ready.latestCreatedRevision !== ready.latestReadyRevision)
      throw new CheckError('settling', `${item.name} latest Cloud Run revision is not ready; not checkpointing it`)
    const newest = ready.latestReadyRevision.split('/').pop()
    const revision = remote.serviceConfig.revision
    if (revision && newest !== revision.split('/').pop())
      throw new CheckError('mismatch', `${item.name} is serving a revision that this version of the Function did not create`)
    // Ready does not mean used: requests can still go to an older revision.
    const traffic = (ready.trafficStatuses || []).filter(target => target.percent > 0)
    const total = traffic.reduce((sum, target) => sum + target.percent, 0)
    if (total !== 100 || traffic.some(target => !target.revision)) throw new CheckError('settling', `the server does not report where requests to ${item.name} go`)
    const served = traffic.filter(target => target.revision.split('/').pop() === newest).reduce((sum, target) => sum + target.percent, 0)
    if (served !== 100) throw new CheckError('mismatch', `${item.name} sends ${served}% of its requests to the new revision instead of 100%`)
  }
  async ensureInvoker(item, remote, log = console.log) {
    const gen2 = item.platform === 'gcfv2'
    const resource = gen2 ? remote.serviceConfig?.service : remote.name
    if (!resource) throw new Error(`Missing service identity for ${item.name}`)
    const url = gen2 ? `https://run.googleapis.com/v2/${resource}:getIamPolicy` : `https://cloudfunctions.googleapis.com/v1/${resource}:getIamPolicy`
    const policy = await this.request(url)
    const role = gen2 ? 'roles/run.invoker' : 'roles/cloudfunctions.invoker'
    if (policy.bindings?.some(binding => binding.role === role && !binding.condition && binding.members?.includes('allUsers'))) {
      log(`  ${item.name} (${item.region}): invoker already set`)
      return
    }
    this.commandRunner('gcloud', ['functions', 'add-invoker-policy-binding', item.name, gen2 ? '--gen2' : '--no-gen2', '--project', this.projectId, '--region', item.region, '--member=allUsers', '--quiet'], { stdio: ['ignore', 'ignore', 'inherit'] })
    log(`  ${item.name} (${item.region}): invoker repaired`)
  }
}

module.exports = { DeployCloud, CloudApiError }
