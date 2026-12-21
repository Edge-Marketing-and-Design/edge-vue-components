// Publish imported posts with their original dates (cms-publishImportedPosts).
// Agents create imported posts and entries as drafts through the CMS
// operations, which can't set dates or publish. An organization admin then
// runs this callable in batches: it sets each draft's original publication
// date (and hidePublishedDate for dates that are migration stamps) and
// publishes it the way the scheduled publisher does. Dry runs write nothing,
// and a repeated run skips posts already published with the same date.
// The functions/ and edge/functions/ copies stay identical.
const { logger, db, onCall, HttpsError, Firestore, permissionCheck } = require('./config.js')
const { buildPostKvMetadata } = require('./helpers/cmsPostKvMetadata')

const MAX_POSTS = 50
const DOC_ID_PATTERN = /^[^/]{1,1500}$/

const requireDocId = (value, label) => {
  const id = String(value || '').trim()
  if (!DOC_ID_PATTERN.test(id))
    throw new HttpsError('invalid-argument', `A valid ${label} is required.`)
  return id
}

const assertCaller = async (request) => {
  const uid = request?.auth?.uid
  if (!uid)
    throw new HttpsError('unauthenticated', 'Authentication required.')
  if (request?.data?.uid !== uid)
    throw new HttpsError('permission-denied', 'UID mismatch.')
  const orgId = requireDocId(request.data.orgId, 'organization id')
  const siteId = requireDocId(request.data.siteId, 'site id')
  if (!await permissionCheck(uid, 'assign', `organizations/${orgId}/sites`))
    throw new HttpsError('permission-denied', 'Only organization admins can publish imported posts.')
  return { uid, orgId, siteId }
}

// One entry per post: { postId, publishedAt (ISO 8601, not in the future),
// hidePublishedDate? }. Duplicate post ids are refused.
const parseEntries = (value, nowMs) => {
  if (!Array.isArray(value) || !value.length)
    throw new HttpsError('invalid-argument', 'posts must be a non-empty list.')
  if (value.length > MAX_POSTS)
    throw new HttpsError('invalid-argument', `Send at most ${MAX_POSTS} posts a call.`)
  const seen = new Set()
  return value.map((entry, index) => {
    const postId = requireDocId(entry?.postId, `postId (posts[${index}])`)
    if (seen.has(postId))
      throw new HttpsError('invalid-argument', `posts[${index}]: ${postId} is listed twice.`)
    seen.add(postId)
    const publishedMs = Date.parse(String(entry?.publishedAt || ''))
    if (!Number.isFinite(publishedMs))
      throw new HttpsError('invalid-argument', `posts[${index}]: publishedAt must be an ISO 8601 date.`)
    if (publishedMs > nowMs)
      throw new HttpsError('invalid-argument', `posts[${index}]: publishedAt is in the future; schedule it in the Hub instead.`)
    if (entry.hidePublishedDate !== undefined && typeof entry.hidePublishedDate !== 'boolean')
      throw new HttpsError('invalid-argument', `posts[${index}]: hidePublishedDate must be true or false.`)
    return { postId, publishedMs, publishedAt: new Date(publishedMs).toISOString(), hidePublishedDate: entry.hidePublishedDate === true }
  })
}

const isEvent = post => String(post?.type || 'post').trim().toLowerCase() === 'event' || !!(post?.postTypeId && post?.event)

// The published snapshot, built as publishScheduledPosts builds it.
const buildSnapshot = async ({ siteRef, orgId, siteId, postId, draft, entry, definitions }) => {
  let payload = { ...draft }
  if (draft.postTypeId) {
    const { buildTypedPost, withPostProjection } = await import('./helpers/cmsPostTypes.mjs')
    if (!definitions.has(draft.postTypeId))
      definitions.set(draft.postTypeId, siteRef.collection('published').doc(draft.postTypeId).get())
    const definition = await definitions.get(draft.postTypeId)
    if (!definition.exists)
      throw new Error('Its post type page is not published. Publish the page first.')
    payload = withPostProjection(buildTypedPost({ page: definition.data(), pageId: draft.postTypeId, post: draft, previous: draft, forPublication: true }), definition.data())
  }
  // No publishAt fields on the snapshot: the Hub compares a custom post type
  // entry's draft with its snapshot field by field, and the draft has none.
  delete payload.publishAt
  delete payload.publishAtTimezone
  delete payload.publishAtError
  payload.doc_created_at = entry.publishedMs
  payload.publishedAt = entry.publishedAt
  if (entry.hidePublishedDate)
    payload.hidePublishedDate = true
  else
    delete payload.hidePublishedDate
  buildPostKvMetadata(payload, { orgId, siteId, postId })
  return payload
}

const publishImportedPosts = async ({ orgId, siteId, uid, entries, dryRun, republish }) => {
  const siteRef = db.collection('organizations').doc(orgId).collection('sites').doc(siteId)
  const site = await siteRef.get()
  if (!site.exists)
    throw new HttpsError('not-found', 'Site not found.')

  const definitions = new Map()
  const results = []
  const writes = []
  for (const entry of entries) {
    const { postId } = entry
    const draftRef = siteRef.collection('posts').doc(postId)
    const publishedRef = siteRef.collection('published_posts').doc(postId)
    const [draftSnap, publishedSnap] = await Promise.all([draftRef.get(), publishedRef.get()])
    if (!draftSnap.exists) {
      results.push({ postId, outcome: 'missing', message: 'No draft post with this id.' })
      continue
    }
    const draft = draftSnap.data() || {}
    if (isEvent(draft)) {
      results.push({ postId, outcome: 'refused', message: 'Events are published in the Hub, not by the import.' })
      continue
    }
    if (publishedSnap.exists) {
      const current = publishedSnap.data() || {}
      const sameDate = current.publishedAt === entry.publishedAt && (current.hidePublishedDate === true) === entry.hidePublishedDate
      if (sameDate && !republish) {
        results.push({ postId, outcome: 'unchanged', publishedAt: entry.publishedAt })
        continue
      }
      if (!republish) {
        results.push({ postId, outcome: 'refused', message: `Already published with ${current.publishedAt || 'another date'}. Send republish to replace it.` })
        continue
      }
    }
    let snapshot
    try {
      snapshot = await buildSnapshot({ siteRef, orgId, siteId, postId, draft, entry, definitions })
    }
    catch (error) {
      results.push({ postId, outcome: 'failed', message: error?.message || String(error) })
      continue
    }
    results.push({ postId, outcome: publishedSnap.exists ? 'republished' : 'published', name: draft.name || '', publishedAt: entry.publishedAt, hidePublishedDate: entry.hidePublishedDate })
    writes.push({ draftRef, publishedRef, snapshot, entry })
  }

  if (!dryRun && writes.length) {
    const batch = db.batch()
    for (const { draftRef, publishedRef, snapshot, entry } of writes) {
      batch.set(publishedRef, snapshot, { merge: false })
      batch.update(draftRef, {
        doc_created_at: entry.publishedMs,
        publishedAt: entry.publishedAt,
        hidePublishedDate: entry.hidePublishedDate ? true : Firestore.FieldValue.delete(),
        publishAt: Firestore.FieldValue.delete(),
        publishAtTimezone: Firestore.FieldValue.delete(),
        publishAtError: Firestore.FieldValue.delete(),
      })
    }
    await batch.commit()
  }

  const counts = {}
  for (const result of results)
    counts[result.outcome] = (counts[result.outcome] || 0) + 1
  logger.log('publishImportedPosts', { orgId, siteId, uid, dryRun, republish, counts })
  return { dryRun, counts, results }
}

exports.publishImportedPosts = onCall({ timeoutSeconds: 300 }, async (request) => {
  const { uid, orgId, siteId } = await assertCaller(request)
  const entries = parseEntries(request.data.posts, Date.now())
  return publishImportedPosts({
    orgId,
    siteId,
    uid,
    entries,
    dryRun: request.data.dryRun !== false,
    republish: request.data.republish === true,
  })
})
