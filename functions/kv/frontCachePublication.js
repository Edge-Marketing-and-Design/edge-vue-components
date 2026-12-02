const {
  describePublication,
  publicDescriptor,
  readConfiguration,
} = require('../helpers/cmsFrontCacheProtocol')
const {
  preparePublication,
  completePublication,
  completeSitePublication,
} = require('../helpers/cmsFrontCacheStore')

async function prepareMirror({
  db,
  logger,
  canonicalKey,
  sourceState,
  serialized,
  eventId,
  publicCollection,
}) {
  const described = describePublication({
    canonicalKey,
    sourceState,
    serialized,
    eventId,
    publicCollection,
  })
  if (!described)
    return null
  const publication = publicDescriptor(described)
  try {
    await preparePublication(db, publication)
  }
  catch {
    logger.error('Front cache publication preparation failed', {
      publicationId: publication.id,
    })
  }
  return { publication, serialized: described.serialized }
}

async function cancelMirror({ db, logger, publication }) {
  try {
    const { publicationPath } = require('../helpers/cmsFrontCacheProtocol')
    await db.doc(publicationPath(publication.id)).set({ status: 'superseded', fanout: true }, { merge: true })
  }
  catch {
    logger.error('Front cache superseded publication requires attention', { publicationId: publication.id })
  }
}

async function finishMirror({ db, logger, publication, marker, enqueue }) {
  try {
    const { isSourceStateCurrent } = require('./kvMirrorProtocol')
    if (!(await isSourceStateCurrent(db, publication.sourceState))) {
      await cancelMirror({ db, logger, publication })
      return
    }
    await completePublication(db, publication, marker)
  }
  catch {
    logger.error('Front cache publication completion deferred', {
      publicationId: publication.id,
    })
    try {
      await enqueue({
        op: 'completeFrontCachePublication',
        key: publication.canonicalKey,
        publication,
        marker,
      })
    }
    catch {
      logger.error(
        'Front cache publication completion retry could not be queued',
        { publicationId: publication.id },
      )
    }
  }
}

async function finishSite({ db, site, enqueue, logger = console }) {
  try {
    await completeSitePublication(db, site)
  }
  catch {
    logger.error('Front cache site completion deferred', {
      siteKey: site.siteKey,
    })
    try {
      await enqueue({ op: 'completeFrontCacheSite', key: site.siteKey, site })
    }
    catch {
      logger.error('Front cache site completion retry could not be queued', {
        siteKey: site.siteKey,
      })
    }
  }
}

async function fanoutPublication(db, publication, env = process.env) {
  if (publication?.status !== 'complete' || publication.fanout)
    return
  const { queueDelivery } = require('../helpers/cmsFrontCacheStore')
  const config = readConfiguration(env)
  if (publication.kind !== 'site') {
    const {
      recordPath,
      publicationPath,
    } = require('../helpers/cmsFrontCacheProtocol')
    const current = (
      await db.doc(recordPath(publication.canonicalKey)).get()
    ).data()
    if (current?.id !== publication.id) {
      await db
        .doc(publicationPath(publication.id))
        .set({ fanout: true }, { merge: true })
      return
    }
  }
  for (const destination of config.destinations) {
    const result = await queueDelivery(db, publication, destination)
    if (
      result.status === 'waiting-for-site-checkpoint'
      || result.status === 'waiting-for-bootstrap'
    )
      return
  }
  const { publicationPath } = require('../helpers/cmsFrontCacheProtocol')
  await db
    .doc(publicationPath(publication.id))
    .set({ fanout: true }, { merge: true })
}

module.exports = {
  prepareMirror,
  cancelMirror,
  finishMirror,
  finishSite,
  fanoutPublication,
}
