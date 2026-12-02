const {
  db,
  logger,
  onRequest,
  onSchedule,
  onDocumentWritten,
} = require('./config.js')
const {
  readConfiguration,
  secretMatches,
} = require('./helpers/cmsFrontCacheProtocol')
const {
  readPublishedVersions,
  validateVersionRequest,
} = require('./helpers/cmsFrontCacheAuthority')
const {
  deliverNext,
  bootstrapDestination,
} = require('./helpers/cmsFrontCacheStore')
const { fanoutPublication } = require('./kv/frontCachePublication')

// Backend-only transport for a frontend-owned service-binding adapter.
// No browser CORS, Firebase sign-in substitution, or caller-selected destinations.
exports.publishedVersions = onRequest(
  { timeoutSeconds: 30, maxInstances: 10 },
  async (request, response) => {
    response.set({
      'Cache-Control': 'private, no-store',
      'Cloudflare-CDN-Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
    })
    if (request.method !== 'POST')
      return response.status(405).json({ error: 'POST required' })
    try {
      const { authorities } = readConfiguration()
      const bearer = String(request.headers.authorization || '').replace(
        /^Bearer /,
        '',
      )
      const caller = authorities.find(client =>
        secretMatches(bearer, process.env[client.secretEnv]),
      )
      if (!caller)
        return response.status(401).json({ error: 'Unauthorized' })
      if (Buffer.byteLength(JSON.stringify(request.body || {})) > 14000)
        return response.status(413).json({ error: 'Request too large' })
      let input
      try {
        input = validateVersionRequest(request.body)
      }
      catch {
        return response.status(400).json({ error: 'Invalid request' })
      }
      if (!caller.sites.includes(input.siteKey))
        return response.status(403).json({ error: 'Forbidden site' })
      const {
        loadPublication,
        normalizeHostname,
        servedHosts,
      } = require('./kv/siteResolution')
      const { pageRoutePath } = await import('./helpers/cmsOperations.mjs')
      const result = await readPublishedVersions({
        db,
        input,
        loadPublication,
        normalizeHostname,
        servedHosts,
        pageRoutePath,
      })
      return response.status(200).json(result)
    }
    catch {
      logger.error('Published version authority unavailable')
      return response
        .status(503)
        .json({ error: 'Published versions unavailable' })
    }
  },
)

exports.onPublicationCompleted = onDocumentWritten(
  {
    document: 'cms-front-cache-publications/{publicationId}',
    retry: true,
    timeoutSeconds: 60,
  },
  async (event) => {
    const publication = event.data?.after?.data()
    if (publication?.status === 'complete' && !publication.fanout)
      await fanoutPublication(db, publication)
  },
)

exports.drain = onSchedule(
  {
    schedule: 'every 1 minutes',
    timeoutSeconds: 180,
    maxInstances: 1,
    concurrency: 1,
  },
  async () => {
    const config = readConfiguration()
    const pending = await db
      .collection('cms-front-cache-publications')
      .where('status', '==', 'pending')
      .limit(20)
      .get()
    for (const snapshot of pending.docs) {
      if (snapshot.data().createdAt < Date.now() - 300000)
        logger.warn('Front cache publication still awaits mirror completion', {
          publicationId: snapshot.id,
        })
    }
    // Also recovers a crash between publication checkpoint and fanout.
    const work = await db
      .collection('cms-front-cache-publications')
      .where('fanout', '==', false)
      .limit(50)
      .get()
    for (const snapshot of work.docs) {
      const publication = snapshot.data()
      if (publication.status === 'complete') {
        try {
          await fanoutPublication(db, publication)
        }
        catch {
          logger.error('Front cache fanout requires attention', {
            publicationId: snapshot.id,
          })
        }
      }
    }
    const startedAt = Date.now()
    for (const destination of config.destinations) {
      if (Date.now() - startedAt > 90000)
        break
      try {
        await bootstrapDestination(db, destination)
      }
      catch {
        logger.error('Front cache bootstrap requires attention', {
          destinationId: destination.id,
        })
        continue
      }
      const outcome = await deliverNext(db, destination)
      if (outcome.status === 'blocked' || outcome.status === 'missing-secret')
        logger.error('Front cache delivery requires attention', {
          destinationId: destination.id,
          outcome: outcome.status,
          httpStatus: outcome.httpStatus || null,
        })
    }
  },
)
