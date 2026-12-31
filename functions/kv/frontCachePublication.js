const {
  describePublication,
  publicDescriptor,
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
  const { readRoutingDestinations } = require('../helpers/cmsCacheRoutingConfig')
  const config = await readRoutingDestinations(db, env)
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

// Name the handlers used, so an edit to any other CMS handler does not select
// every Function that can replay a mirror.
function loadMirrorHandlers() {
  const { onPostWritten, onPublishedPageWritten, onThemeWritten } = require('../cms')
  return { onPostWritten, onPublishedPageWritten, onThemeWritten }
}

async function replayPublicMirror({ db, key, documentPath, eventId, loadHandlers = loadMirrorHandlers }) {
  const path = String(documentPath || '')
  let target
  const page = path.match(/^organizations\/([\w-]+)\/sites\/([\w-]+)\/(published|published_posts)\/([\w-]+)$/)
  const theme = path.match(/^organizations\/([\w-]+)\/themes\/([\w-]+)$/)
  if (page) {
    const [, orgId, siteId, collection, id] = page
    const post = collection === 'published_posts'
    if (key === `${post ? 'posts' : 'pages'}:${orgId}:${siteId}:${id}`)
      target = { handler: post ? 'onPostWritten' : 'onPublishedPageWritten', params: { orgId, siteId, [post ? 'postId' : 'pageId']: id } }
  }
  else if (theme) {
    const [, orgId, themeId] = theme
    if (key === `themes:${orgId}:${themeId}`)
      target = { handler: 'onThemeWritten', params: { orgId, themeId } }
  }
  if (!target || !/^[\w.-]{1,160}$/.test(String(eventId || '')))
    throw new Error('Invalid public mirror replay')
  const snapshot = await db.doc(path).get()
  if (!snapshot.exists)
    return { status: 'source-missing' }
  const handler = loadHandlers()[target.handler]?.run
  if (typeof handler !== 'function')
    throw new Error('Public mirror handler unavailable')
  // Reuse the actual mirror with current SDK snapshots, not caller-supplied bytes.
  // Equal before/after preserves theme output without manufacturing version bumps.
  await handler({ id: `front-cache-backfill-${eventId}`, params: target.params, data: { before: snapshot, after: snapshot } })
  return { status: 'replayed' }
}

module.exports = {
  prepareMirror,
  cancelMirror,
  finishMirror,
  finishSite,
  fanoutPublication,
  replayPublicMirror,
}
