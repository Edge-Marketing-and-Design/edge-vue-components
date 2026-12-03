const { randomUUID } = require('node:crypto')
const { servedHosts, loadPublication } = require('../kv/siteResolution')
const { digest, sitePath, streamPath } = require('./cmsFrontCacheProtocol')
const { queueDelivery } = require('./cmsFrontCacheStore')
const { routingEmulator, routingConfiguration, registerRoutingSite, readRoutingDestinations } = require('./cmsCacheRoutingConfig')
const { publicHostname, desiredRoutes, ensureRoutes, removeRoutes } = require('./cmsCacheRoutes')

const JOBS = 'cms-cache-routing-hosts'
const LEASE_MS = 240000
const sorted = values => [...new Set(values)].sort()
const jobPath = host => `${JOBS}/${host}`
const siteKeyFromPath = (path) => {
  const match = String(path || '').match(/^organizations\/([\w-]+)\/published-site-settings\/([\w-]+)$/)
  return match ? `sites:${match[1]}:${match[2]}` : ''
}

async function loadOwner(db, host) {
  const reservations = await Promise.all(servedHosts(host).map(value => db.doc(`domain-registry/${value}`).get()))
  const entries = reservations.filter(snapshot => snapshot.exists)
  if (!entries.length)
    return null
  const keys = entries.map((snapshot) => {
    const data = snapshot.data()
    const key = siteKeyFromPath(data.sitePath)
    const [, orgId, siteId] = key.split(':')
    return (key && (!data.orgId || data.orgId === orgId) && (!data.siteId || data.siteId === siteId)) ? key : ''
  })
  if (keys.some(key => !key || key !== keys[0]))
    throw Object.assign(new Error('Conflicting hostname ownership.'), { code: 'routing-owner-conflict' })
  const [, orgId, siteId] = keys[0].split(':')
  const path = `organizations/${orgId}/published-site-settings/${siteId}`
  const snapshot = await db.doc(path).get()
  const data = snapshot.data() || {}
  const published = snapshot.exists && (data.domains || []).some(value => servedHosts(value).includes(host))
  const { domainError: _domainError, cacheVerification: _cacheVerification, ...settings } = data
  return {
    siteKey: keys[0],
    orgId,
    siteId,
    path,
    published,
    signature: digest({ siteKey: keys[0], published, settings }),
  }
}

async function enqueueRouting({ db, hosts, formerSiteKeys = [], removePagesFor = '', pagesProject = '', now = Date.now }) {
  for (const host of sorted(hosts.flatMap(servedHosts).map(publicHostname).filter(Boolean))) {
    const ref = db.doc(jobPath(host))
    await db.runTransaction(async (tx) => {
      const previous = (await tx.get(ref)).data() || {}
      tx.set(ref, {
        ...previous,
        host,
        generation: randomUUID(),
        readyAt: now() + 3000,
        formerSiteKeys: sorted([...(previous.formerSiteKeys || []), ...formerSiteKeys].filter(key => /^sites:[\w-]+:[\w-]+$/.test(key))),
        removePagesFor: removePagesFor || previous.removePagesFor || '',
        removePagesProject: removePagesFor ? pagesProject : (previous.removePagesProject || ''),
      })
    })
  }
}

async function publicationAcknowledged({ db, siteKey, host, generation, destinations, now = Date.now() }) {
  const [, orgId, siteId] = siteKey.split(':')
  const current = await loadPublication(db, orgId, siteId)
  const receipt = (await db.doc(sitePath(siteKey)).get()).data()
  if (!receipt || receipt.revision !== (current?.revision || null))
    return false
  const targets = destinations.filter(item => item.siteKey === siteKey)
  if (!targets.length || targets.some(item => item.mode !== 'active'))
    return false
  for (const destination of targets) {
    const id = digest({ route: host, generation, siteKey, publicationSequence: receipt.publicationSequence })
    const result = await queueDelivery(db, { id, kind: 'site', orgId, siteId }, destination, now)
    if (!['queued', 'already-queued'].includes(result.status))
      return false
    const dedup = (await db.doc(`cms-front-cache-fanout/${digest(`${id}:${destination.id}:${siteKey}`)}`).get()).data()
    if (!dedup?.jobIds?.length)
      return false
    const stream = (await db.doc(streamPath(destination.id, siteKey)).get()).data()
    if (stream?.bootstrapId !== (destination.bootstrapId || 'initial') || !(stream.bootstrapThrough > 0)
      || stream.acknowledged < stream.bootstrapThrough)
      return false
    for (const jobId of dedup.jobIds) {
      const job = (await db.doc(`cms-front-cache-deliveries/${jobId}`).get()).data()
      if (job?.status !== 'acknowledged' || job.httpStatus !== 200)
        return false
    }
  }
  return true
}

function createRoutingService({ db, client, readPages, ensurePages, refreshSite, removePages, env = process.env, now = Date.now }) {
  const config = routingConfiguration(env)
  async function reconcile(host) {
    if (routingEmulator(env))
      return { status: 'disabled', reason: 'emulator' }
    const ref = db.doc(jobPath(host))
    const lease = randomUUID()
    const claimed = await db.runTransaction(async (tx) => {
      const job = (await tx.get(ref)).data()
      if (!job || job.readyAt > now() || (job.leaseUntil || 0) > now())
        return null
      tx.set(ref, { ...job, lease, leaseUntil: now() + LEASE_MS })
      return job
    })
    if (!claimed)
      return { status: 'deferred' }
    let uncertain = false
    let owner
    const check = async () => {
      const current = (await ref.get()).data()
      const latest = await loadOwner(db, host)
      if (current?.lease !== lease || current.generation !== claimed.generation
        || current.leaseUntil <= now() + 10000 || (latest?.signature || '') !== (owner?.signature || ''))
        throw Object.assign(new Error('Cache routing ownership changed; reconcile current state.'), { code: 'routing-superseded' })
    }
    const patch = async (values) => {
      await db.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data()
        if (current?.lease !== lease)
          throw new Error('Cache routing lease changed.')
        if (current.generation !== claimed.generation && !Object.prototype.hasOwnProperty.call(values, 'rules'))
          return
        tx.set(ref, { ...current, ...values })
      })
    }
    const finish = async (status, reason = '', delay = 60000) => {
      await patch({ status, reason, checkedAt: now(), readyAt: now() + delay })
      // This is separate telemetry, never a Pages connectionStatus/domainError.
      if (owner) {
        for (const name of servedHosts(host)) {
          const registryRef = db.doc(`domain-registry/${name}`)
          await db.runTransaction(async (tx) => {
            const snapshot = await tx.get(registryRef)
            if (!snapshot.exists || siteKeyFromPath(snapshot.data().sitePath) !== owner.siteKey)
              return
            const telemetry = { status, reason, worker: config.worker, project: config.project }
            if (digest(snapshot.data()?.cacheRouting?.[host] || {}) === digest(telemetry))
              return
            tx.set(registryRef, { cacheRouting: { [host]: telemetry } }, { merge: true })
          })
        }
      }
      return { status, reason }
    }
    const mutationCheck = async () => {
      await check()
      uncertain = true
    }
    try {
      owner = await loadOwner(db, host)
      let job = (await ref.get()).data()
      if (owner?.published && config.enabled)
        await registerRoutingSite(db, owner.siteKey, env)
      // Adopt the rollout's manually installed exact rules only when the
      // former site identity and its published receipt are known. Never infer
      // ownership of arbitrary zone routes from a matching Worker name alone.
      if (!job.rules?.length && !owner?.published && config.worker && job.formerSiteKeys?.length === 1) {
        const former = job.formerSiteKeys[0]
        if ((await db.doc(sitePath(former)).get()).exists) {
          const eligibility = await client.inspect(host, config.project)
          if (eligibility.status === 'eligible') {
            const routes = await client.listRoutes(eligibility.zoneId)
            const expected = desiredRoutes(host, config.worker)
            if (routes.some(route => route.pattern === `${host}/*` && route.script === config.worker)) {
              await check()
              const rules = routes.filter(route => expected.some(item => item.pattern === route.pattern && item.script === (route.script || null)))
                .map(route => ({ id: route.id, pattern: route.pattern, script: route.script || null, zoneId: eligibility.zoneId }))
              await patch({ rules, routedSiteKey: former, worker: config.worker, project: config.project })
              job = (await ref.get()).data()
            }
          }
        }
      }
      const previousSites = sorted([...(job.formerSiteKeys || []), job.routedSiteKey].filter(Boolean))
      const requiresCleanup = Boolean(job.rules?.length) && (!config.enabled || !owner?.published
        || job.routedSiteKey !== owner.siteKey || job.worker !== config.worker || job.project !== config.project)
      const purgeSites = previousSites.filter(key => !owner?.published || key !== owner.siteKey || requiresCleanup)
      const needed = sorted([...purgeSites, ...((owner?.published && config.enabled) ? [owner.siteKey] : [])])
      // Reconcile authoritative published pointers first, including former owners.
      // This uses the existing serialized KV writer, not a second publication path.
      if (needed.length && job.syncedGeneration !== claimed.generation) {
        for (const key of needed) {
          await check()
          const [, orgId, siteId] = key.split(':')
          const refreshed = await refreshSite({ orgId, siteId, touchedHosts: [host] })
          if (refreshed?.disabled)
            return finish('pending', 'publication-disabled')
        }
        await check()
        await patch({ syncedGeneration: claimed.generation })
      }
      const { destinations } = await readRoutingDestinations(db, env)
      if (job.rules?.length && (job.routedDestinations || []).some(previous => !destinations.some(destination =>
        destination.id === previous.id && digest({ endpoint: destination.endpoint, siteKey: destination.siteKey }) === previous.hash)))
        return finish('conflict', 'former-destination-changed')
      for (const key of purgeSites) {
        if (!(await publicationAcknowledged({ db, siteKey: key, host, generation: claimed.generation, destinations, now: now() })))
          return finish('pending', 'awaiting-former-site-purge')
      }
      if (requiresCleanup) {
        const removed = await removeRoutes({
          client,
          owned: job.rules,
          check: mutationCheck,
          forget: async (rule) => {
            const latest = (await ref.get()).data()
            await patch({ rules: latest.rules.filter(item => digest(item) !== digest(rule)) })
          },
        })
        if (removed.status === 'conflict')
          return finish(removed.status, removed.reason)
        await patch({ routedSiteKey: '', worker: '', project: '' })
      }
      job = (await ref.get()).data()
      if (job.removePagesFor) {
        // Never remove a Pages binding now reserved by another active owner.
        if (!owner || (!owner.published && owner.siteKey === job.removePagesFor)) {
          await mutationCheck()
          const result = await removePages(host, job.removePagesProject || job.project || config.project)
          if (!result?.ok)
            return finish('pending', 'pages-removal-retry')
          await check()
          await patch({ pagesRemovedFor: job.removePagesFor })
        }
        await patch({ removePagesFor: '' })
      }
      if (!owner?.published || !config.enabled)
        return finish(config.enabled ? 'removed' : 'disabled', '', 3600000)
      if (!(await publicationAcknowledged({ db, siteKey: owner.siteKey, host, generation: claimed.generation, destinations, now: now() })))
        return finish('pending', 'awaiting-publication-acknowledgement')
      let pages = await readPages(host)
      if (pages.status === 'missing' && ensurePages) {
        // Recover a binding lost to an older uncertain provider DELETE. The
        // current published owner is rechecked before any repair mutation.
        await mutationCheck()
        pages = await ensurePages(host)
        await check()
      }
      if (!pages.active)
        return finish('unavailable', 'pages-not-active', 300000)
      const eligibility = await client.inspect(host, config.project)
      if (eligibility.status !== 'eligible')
        return finish(eligibility.status, eligibility.reason, 300000)
      if (job.rules?.some(rule => rule.zoneId !== eligibility.zoneId)) {
        // A newly delegated, more specific zone must not strand the previous
        // account-zone rules. The full-site ACK above fences this cutover too.
        const removed = await removeRoutes({
          client,
          owned: job.rules,
          check: mutationCheck,
          forget: async (rule) => {
            const latest = (await ref.get()).data()
            await patch({ rules: latest.rules.filter(item => digest(item) !== digest(rule)) })
          },
        })
        if (removed.status === 'conflict')
          return finish(removed.status, removed.reason)
        job = (await ref.get()).data()
      }
      const outcome = await ensureRoutes({
        client,
        host,
        worker: config.worker,
        zoneId: eligibility.zoneId,
        owned: job.rules || [],
        check: mutationCheck,
        save: async (rule) => {
          const latest = (await ref.get()).data()
          await patch({
            routedSiteKey: owner.siteKey,
            worker: config.worker,
            project: config.project,
            routedDestinations: destinations.filter(destination => destination.siteKey === owner.siteKey)
              .map(destination => ({ id: destination.id, hash: digest({ endpoint: destination.endpoint, siteKey: destination.siteKey }) })),
            rules: [...(latest.rules || []).filter(item => item.pattern !== rule.pattern || item.zoneId !== rule.zoneId), rule],
          })
        },
      })
      await check()
      await patch({ formerSiteKeys: [] })
      return finish(outcome.status, outcome.reason, outcome.status === 'active' ? 3600000 : 300000)
    }
    catch (error) {
      const status = Number(error?.response?.status || 0)
      const reason = error.code === 'routing-superseded'
        ? 'ownership-changed'
        : error.code === 'routing-owner-conflict'
          ? 'ownership-conflict'
          : [401, 403].includes(status) ? 'provider-permission-unavailable' : 'provider-retry'
      // No provider bodies, URLs, tokens or source documents enter telemetry.
      return finish('unavailable', reason)
    }
    finally {
      await db.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data()
        if (current?.lease === lease) {
          // An external mutation may complete after a timeout. Do not let the
          // next generation race it; the bounded provider call expires first.
          tx.set(ref, { ...current, lease: uncertain ? lease : '', leaseUntil: uncertain ? current.leaseUntil : 0 })
        }
      })
    }
  }
  async function drain() {
    if (routingEmulator(env))
      return []
    const started = now()
    const due = await db.collection(JOBS).where('readyAt', '<=', started).orderBy('readyAt').limit(12).get()
    const results = []
    for (const snapshot of due.docs) {
      if (now() - started > 90000)
        break
      results.push(await reconcile(snapshot.id))
    }
    return results
  }
  return { reconcile, drain }
}

module.exports = { enqueueRouting, createRoutingService, loadOwner, publicationAcknowledged, siteKeyFromPath, jobPath, JOBS }
