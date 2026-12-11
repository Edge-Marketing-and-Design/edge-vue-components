// Local-only bridge. Review uses the callable's permissions. Live moderation
// is scoped to the opted-in published site and requires an organization admin.
const { createServer } = require('node:http')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { parseArgs } = require('node:util')

const root = resolve(__dirname, '../..')
const requireHub = createRequire(resolve(root, 'functions/package.json'))
requireHub('dotenv').config({ path: resolve(root, 'functions/.env.local') })
const project = process.argv[2]
if (!/^[a-z][a-z0-9-]+$/.test(project || '') || process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST)
  throw new Error('Supply the Firebase project ID with emulator hosts unset.')
const { values: options } = parseArgs({
  args: process.argv.slice(3),
  options: { 'moderate-site': { type: 'string' }, 'purge-site': { type: 'string' } },
})
const moderationSite = options['moderate-site'] || ''
const purgeSite = options['purge-site'] || ''
if (moderationSite && !/^[\w-]{1,160}$/.test(moderationSite))
  throw new Error('Use --moderate-site <siteId> to enable moderation for one published site.')
if (purgeSite && (!/^[\w-]{1,160}\/[\w-]{1,160}$/.test(purgeSite) || !process.env.CMS_SITE_REVIEW_ARCHIVE_TOKEN
  || process.env.CMS_SITE_REVIEW_ARCHIVE_TOKEN === process.env.CMS_SITE_REVIEW_READ_TOKEN))
  throw new Error('Use --purge-site <orgId>/<siteId> with a configured server archive credential distinct from the read token.')
if (moderationSite && (process.env.CMS_SITE_REVIEW_FULL_ENABLED !== 'true'
  || process.env.CMS_SITE_REVIEW_THREAD_ARCHIVE_ENABLED !== 'true' || !process.env.CMS_SITE_REVIEW_ARCHIVE_TOKEN))
  throw new Error('Live moderation requires the full renderer contract, scoped archive, and the server archive credential.')

process.env.GCLOUD_PROJECT = project
process.env.GOOGLE_CLOUD_PROJECT = project
const admin = requireHub('firebase-admin')
const { db, permissionCheck } = requireHub('./config.js')
const { createSiteReviewHandler } = requireHub('./cmsSiteReview.js')
const review = createSiteReviewHandler({ db, permissionCheck })
const purge = purgeSite
  ? createSiteReviewHandler({
    db,
    permissionCheck,
    env: { ...process.env, CMS_SITE_REVIEW_PURGE_ENABLED: 'true' },
    checkPurgeReady: true,
  })
  : null
const actions = new Set(['status', 'set-enabled', 'comments', 'site-comments', 'replies', 'navigate', 'live', 'create-note', 'send-reply'])
const mutations = new Set(['resolve', 'archive', 'archive-thread'])
const purgeActions = new Set(['purge-status', 'purge-start', 'purge-resume'])
const trusted = new Set(['http://localhost:3000', 'http://127.0.0.1:3000'])

createServer(async (request, response) => {
  const origin = request.headers.origin
  const send = (status, data) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
    response.end(JSON.stringify(data))
  }
  if (!trusted.has(origin) || request.url !== '/site-review')
    return send(404, {})
  response.setHeader('Access-Control-Allow-Origin', origin)
  response.setHeader('Vary', 'Origin')
  response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type')
  response.setHeader('Access-Control-Allow-Methods', 'POST')
  if (request.method === 'OPTIONS') {
    response.writeHead(204)
    return response.end()
  }
  if (request.method !== 'POST')
    return send(405, {})
  const token = /^Bearer (\S+)$/.exec(request.headers.authorization || '')?.[1]
  let caller
  try {
    caller = await admin.auth().verifyIdToken(token || '')
  }
  catch {
    return send(401, { code: 'unauthenticated' })
  }
  try {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 28 * 1024 * 1024)
        return send(413, { code: 'invalid-argument' })
      chunks.push(chunk)
    }
    const data = JSON.parse(Buffer.concat(chunks).toString())
    const auth = { uid: caller.uid, token: caller }
    if (purgeActions.has(data?.action)) {
      if (purge && `${data.orgId}/${data.siteId}` === purgeSite)
        return send(200, await purge({ auth, data }))
      if (data.action === 'purge-status')
        return send(200, { available: false })
      return send(403, { code: 'permission-denied' })
    }
    const canModerateSite = Boolean(moderationSite) && data?.siteId === moderationSite
    if (!actions.has(data?.action) && !(canModerateSite && mutations.has(data?.action)))
      return send(403, { code: 'permission-denied' })
    const result = await review({ auth, data })
    return send(200, canModerateSite ? result : { ...result, canArchive: false, canArchiveThread: false, canResolve: false })
  }
  catch (error) {
    return send(400, { code: error.code || 'unavailable' })
  }
}).listen(3301, '127.0.0.1', () => {
  console.log(`Site Review dev bridge: http://127.0.0.1:3301 (${moderationSite ? `review with moderation for ${moderationSite}` : 'review without moderation'})`)
})
