const { randomUUID } = require('node:crypto')
const {
  digest,
  recordPath,
  publicationPath,
  sitePath,
  scopePath,
  streamPath,
  notificationChecks,
} = require('./cmsFrontCacheProtocol')

// Each checkpoint contains public receipts only, never document bodies or secrets.
async function preparePublication(db, publication, now = Date.now()) {
  if (!publication)
    return
  await db.runTransaction(async (tx) => {
    const ref = db.doc(publicationPath(publication.id))
    if ((await tx.get(ref)).exists)
      return
    tx.set(ref, {
      ...publication,
      status: 'pending',
      fanout: true,
      createdAt: now,
    })
  })
}

async function completePublication(
  db,
  publication,
  marker = null,
  now = Date.now(),
) {
  if (!publication)
    return
  await db.runTransaction(async (tx) => {
    const jobRef = db.doc(publicationPath(publication.id))
    const recordRef = db.doc(recordPath(publication.canonicalKey))
    const job = (await tx.get(jobRef)).data()
    const record = (await tx.get(recordRef)).data()
    // A duplicate completion must not restore an obsolete collection marker.
    if (job?.status === 'complete')
      return
    const sourceTime = publication.sourceState?.updateTimeMs
    if (
      record?.sourceState?.updateTimeMs != null
      && sourceTime != null
      && record.sourceState.updateTimeMs > sourceTime
    ) {
      tx.set(jobRef, {
        ...publication,
        status: 'superseded',
        fanout: true,
        completedAt: now,
      })
      return
    }
    const completed = { ...publication, status: 'complete', completedAt: now }
    tx.set(recordRef, completed)
    tx.set(jobRef, {
      ...completed,
      marker,
      fanout: false,
      createdAt: job?.createdAt || now,
    })
    if (marker?.opts?.metadata?.scope && marker.opts.metadata.generation) {
      const metadata = marker.opts.metadata
      tx.set(
        db.doc(
          `${scopePath(metadata.scope)}/shards/${String(
            metadata.shard,
          ).padStart(3, '0')}`,
        ),
        {
          scope: metadata.scope,
          shard: metadata.shard,
          generation: metadata.generation,
          completedAt: now,
          publicationId: publication.id,
        },
      )
    }
  })
}

async function completeSitePublication(db, site, now = Date.now()) {
  const descriptor = {
    canonicalKey: site.siteKey,
    kind: 'site',
    orgId: site.orgId,
    siteId: site.siteId,
    docId: site.siteId,
    receipt: site.revision,
    version: site.version,
  }
  await db.runTransaction(async (tx) => {
    if (site.completionId) {
      const checkpoint = (await tx.get(db.doc(site.checkpointPath))).data()
      if (checkpoint?.frontCacheCompletionId !== site.completionId || checkpoint.pendingHosts?.length)
        return
    }
    const siteRef = db.doc(sitePath(site.siteKey))
    const current = (await tx.get(siteRef)).data()
    const unchanged = current && current.revision === site.revision
      && current.routingRevision === site.routingRevision
      && digest(current.hosts) === digest(site.hosts)
    const publicationSequence = (current?.publicationSequence || 0) + (unchanged ? 0 : 1)
    const publication = { ...descriptor, id: digest({ siteKey: site.siteKey, publicationSequence }) }
    const ref = db.doc(publicationPath(publication.id))
    const previous = (await tx.get(ref)).data()
    tx.set(siteRef, { ...site, publicationSequence, completedAt: now })
    const metadata = site.marker?.opts?.metadata
    if (metadata?.scope && metadata.generation) {
      tx.set(
        db.doc(
          `${scopePath(metadata.scope)}/shards/${String(
            metadata.shard,
          ).padStart(3, '0')}`,
        ),
        {
          scope: metadata.scope,
          shard: metadata.shard,
          generation: metadata.generation,
          completedAt: now,
          publicationId: publication.id,
        },
      )
    }
    if (previous?.status === 'complete')
      return
    tx.set(ref, {
      ...publication,
      status: 'complete',
      fanout: false,
      completedAt: now,
      createdAt: now,
    })
  })
}

async function queueDelivery(db, publication, destination, now = Date.now()) {
  if (destination.mode === 'disabled')
    return { status: 'disabled' }
  const [, destinationOrg, destinationSite] = destination.siteKey.split(':')
  if (
    publication.orgId !== destinationOrg
    || (publication.siteId && publication.siteId !== destinationSite)
  )
    return { status: 'unrelated' }
  const site = (await db.doc(sitePath(destination.siteKey)).get()).data()
  if (!site)
    return { status: 'waiting-for-site-checkpoint' }
  if (
    publication.orgId !== site.orgId
    || (publication.siteId && publication.siteId !== site.siteId)
  )
    return { status: 'unrelated' }
  if (publication.kind === 'theme' && publication.docId !== site.theme)
    return { status: 'unrelated' }
  const streamRef = db.doc(streamPath(destination.id, destination.siteKey))
  const dedupRef = db.doc(
    `cms-front-cache-fanout/${digest(
      `${publication.id}:${destination.id}:${destination.siteKey}`,
    )}`,
  )
  const checks = notificationChecks(publication, destination, site)
  const initial = (await streamRef.get()).data()
  const bootstrapId = destination.bootstrapId || 'initial'
  let bootstrap = []
  if (!initial || initial.bootstrapId !== bootstrapId) {
    const records = await db
      .collection('cms-front-cache-records')
      .where('orgId', '==', site.orgId)
      .limit(4097)
      .get()
    if (records.size > 4096)
      throw new Error('Front cache bootstrap capacity exceeded')
    const ready = records.docs
      .map(doc => doc.data())
      .filter(record => record.status === 'complete')
    for (const [pageId, receipt] of Object.entries(site.pageReceipts || {})) {
      if (
        !ready.some(
          record =>
            record.canonicalKey
              === `pages:${site.orgId}:${site.siteId}:${pageId}`
            && record.receipt === `sha256:${receipt}`,
        )
      )
        return { status: 'waiting-for-bootstrap' }
    }
    if (
      site.theme
      && !ready.some(
        record =>
          record.canonicalKey === `themes:${site.orgId}:${site.theme}`
          && record.receipt,
      )
    )
      return { status: 'waiting-for-bootstrap' }
    bootstrap = ready
      .filter(
        record =>
          (!record.siteId || record.siteId === site.siteId)
          && (record.kind !== 'theme' || record.docId === site.theme)
          && (record.kind !== 'collection' || destination.readers?.collection),
      )
      .map(record => notificationChecks(record, destination, site)[1])
    if (Buffer.byteLength(JSON.stringify(bootstrap)) > 70000)
      throw new Error(
        'Front cache bootstrap needs a coordinated capacity checkpoint',
      )
  }
  return db.runTransaction(async (tx) => {
    if ((await tx.get(dedupRef)).exists)
      return { status: 'already-queued' }
    const currentSite = (await tx.get(db.doc(sitePath(destination.siteKey)))).data()
    if (digest(currentSite || null) !== digest(site))
      return { status: 'waiting-for-site-checkpoint' }
    if (publication.kind !== 'site' && publication.status === 'complete') {
      const currentRecord = (await tx.get(db.doc(recordPath(publication.canonicalKey)))).data()
      if (currentRecord?.id !== publication.id)
        return { status: 'superseded' }
    }
    const stream = (await tx.get(streamRef)).data() || {
      sequence: 0,
      acknowledged: 0,
    }
    const isBootstrap = !stream.sequence || stream.bootstrapId !== bootstrapId
    const merged = new Map(
      (isBootstrap ? [...bootstrap, ...checks.slice(1)] : checks.slice(1)).map(
        check => [`${check.reader}:${check.id || ''}`, check],
      ),
    )
    const all = [...merged.values()]
    const chunks = []
    do {
      chunks.push([checks[0], ...all.splice(0, 99)])
    } while (all.length)
    let sequence = stream.sequence
    const ids = []
    for (const chunk of chunks) {
      sequence++
      if (!Number.isSafeInteger(sequence))
        throw new Error('Front cache sequence exhausted')
      const id = `${streamRef.id}-${sequence}`
      ids.push(id)
      const payload = {
        schemaVersion: 1,
        eventId: digest(id),
        source: 'hub',
        siteKey: destination.siteKey,
        sequence,
        checks: chunk,
      }
      if (Buffer.byteLength(JSON.stringify(payload)) > 65536)
        throw new Error('Front cache event exceeds wire limit')
      tx.set(db.doc(`cms-front-cache-deliveries/${id}`), {
        destinationId: destination.id,
        siteKey: destination.siteKey,
        stream: streamRef.path,
        destinationHash: digest({
          endpoint: destination.endpoint,
          siteKey: destination.siteKey,
        }),
        payload,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      })
    }
    tx.set(streamRef, {
      ...stream,
      destinationId: destination.id,
      siteKey: destination.siteKey,
      sequence,
      bootstrapId,
      bootstrapThrough: isBootstrap ? sequence : stream.bootstrapThrough,
    })
    tx.set(dedupRef, {
      publicationId: publication.id,
      jobIds: ids,
      createdAt: now,
    })
    return { status: 'queued', ids }
  })
}

async function bootstrapDestination(db, destination) {
  if (destination.mode === 'disabled')
    return { status: 'disabled' }
  const stream = (await db.doc(streamPath(destination.id, destination.siteKey)).get()).data()
  if (stream?.bootstrapId === (destination.bootstrapId || 'initial')
    && Number.isSafeInteger(stream.bootstrapThrough) && stream.bootstrapThrough > 0)
    return { status: 'already-queued' }
  const site = (await db.doc(sitePath(destination.siteKey)).get()).data()
  if (!site)
    return { status: 'waiting-for-site-checkpoint' }
  return queueDelivery(
    db,
    {
      kind: 'site',
      orgId: site.orgId,
      siteId: site.siteId,
      id: digest({
        destination: destination.id,
        bootstrap: destination.bootstrapId || 'initial',
      }),
    },
    destination,
  )
}

async function readAck(response) {
  if (!response.body)
    return null
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done)
      break
    size += value.byteLength
    if (size > 4096) {
      await reader.cancel()
      return null
    }
    chunks.push(Buffer.from(value))
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  catch {
    return null
  }
}

async function deliverNext(
  db,
  destination,
  {
    env = process.env,
    fetchImpl = fetch,
    now = Date.now(),
    leaseMs = 60000,
  } = {},
) {
  if (destination.mode === 'disabled')
    return { status: 'disabled' }
  const secret = env[destination.secretEnv]
  if (!secret || secret.length < 32)
    return { status: 'missing-secret' }
  const ref = db.doc(streamPath(destination.id, destination.siteKey))
  const owner = randomUUID()
  const claimed = await db.runTransaction(async (tx) => {
    const stream = (await tx.get(ref)).data()
    if (
      !stream
      || stream.acknowledged >= stream.sequence
      || (stream.leaseUntil || 0) > now
    )
      return null
    const jobRef = db.doc(
      `cms-front-cache-deliveries/${ref.id}-${stream.acknowledged + 1}`,
    )
    const job = (await tx.get(jobRef)).data()
    if (!job || job.status === 'blocked' || job.nextAttemptAt > now)
      return null
    tx.set(ref, { ...stream, leaseOwner: owner, leaseUntil: now + leaseMs })
    return { job, jobRef }
  })
  if (!claimed)
    return { status: 'idle' }
  const { job, jobRef } = claimed
  let status = 'retry'
  let httpStatus = null
  let epoch = null
  if (
    job.destinationHash
    !== digest({ endpoint: destination.endpoint, siteKey: destination.siteKey })
  )
    status = 'blocked'
  else {
    try {
      const response = await fetchImpl(destination.endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(job.payload),
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      })
      httpStatus = response.status
      if (httpStatus === 200) {
        const ack = await readAck(response)
        if (
          ack?.ok === true
          && ack.eventId === job.payload.eventId
          && Number.isSafeInteger(ack.epoch)
          && ack.epoch >= 0
        ) {
          status = 'acknowledged'
          epoch = ack.epoch
        }
        else status = 'blocked'
      }
      else if (httpStatus === 404 && destination.mode === 'prelaunch')
        status = 'awaiting-frontend'
      else if (
        httpStatus >= 400
        && httpStatus < 500
        && ![408, 429].includes(httpStatus)
      )
        status = 'blocked'
    }
    catch {
      /* No response body, URL, bearer secret or private document enters diagnostics. */
    }
  }
  await db.runTransaction(async (tx) => {
    const stream = (await tx.get(ref)).data()
    if (stream?.leaseOwner !== owner)
      return
    const attempts = job.attempts + 1
    tx.set(jobRef, {
      ...job,
      status:
        status === 'acknowledged'
          ? 'acknowledged'
          : status === 'blocked'
            ? 'blocked'
            : 'pending',
      lastOutcome: status,
      httpStatus,
      epoch,
      attempts,
      lastAttemptAt: now,
      nextAttemptAt:
        now
        + (status === 'awaiting-frontend'
          ? 900000
          : Math.min(3600000, 5000 * 2 ** Math.min(attempts, 10))),
    })
    tx.set(ref, {
      ...stream,
      acknowledged:
        status === 'acknowledged' ? job.payload.sequence : stream.acknowledged,
      leaseOwner: '',
      leaseUntil: 0,
      lastOutcome: status,
    })
  })
  return { status, httpStatus, sequence: job.payload.sequence }
}

module.exports = {
  preparePublication,
  completePublication,
  completeSitePublication,
  queueDelivery,
  bootstrapDestination,
  deliverNext,
}
