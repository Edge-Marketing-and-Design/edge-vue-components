const { randomUUID } = require('node:crypto')
const { db, onCall, HttpsError, permissionCheck } = require('./config.js')

const docId = value => typeof value === 'string' && /^[\w-]{1,160}$/.test(value)
const noteKey = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const routeKey = (value) => {
  if (typeof value !== 'string' || value.length > 2000 || !/^\/(?!\/)/.test(value) || /[?#\\\r\n]/.test(value))
    return null
  return value.replace(/\/+$/, '') || '/'
}
const routePageIds = function* (entries) {
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (docId(entry?.item))
      yield entry.item
    else if (entry?.item && typeof entry.item === 'object' && entry.item.type !== 'external')
      for (const children of Object.values(entry.item))
        yield * routePageIds(children)
  }
}
const anchorFields = { block: 200, page: 200, selector: 2000, tag: 30, text: 160, href: 2000, src: 2000 }
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const attachmentIds = rows => Array.isArray(rows) ? rows.filter(row => noteKey(row?.id)).slice(0, 5).map(({ id }) => ({ id })) : []
const reviewAnchor = (anchor) => {
  if (!anchor || Object.entries(anchorFields).some(([key, limit]) => typeof anchor[key] !== 'string' || anchor[key].length > limit)
    || !anchor.selector || !['x', 'y'].every(key => Number.isFinite(anchor[key]) && anchor[key] >= 0 && anchor[key] <= 1)
    || !['width', 'height'].every(key => Number.isInteger(anchor[key]) && anchor[key] >= 1 && anchor[key] <= 20000))
    return undefined
  return Object.fromEntries([...Object.keys(anchorFields), 'x', 'y', 'width', 'height'].map(key => [key, anchor[key]]))
}

const purgeActions = new Set(['purge-status', 'purge-start', 'purge-resume'])
const purgePhrase = 'PURGE ALL COMMENTS'
const purgeEndpoint = (env) => {
  const token = env.CMS_SITE_REVIEW_ARCHIVE_TOKEN
  if (env.CMS_SITE_REVIEW_PURGE_ENABLED !== 'true' || !token || token === env.CMS_SITE_REVIEW_READ_TOKEN)
    return null
  try {
    const base = new URL(env.CMS_SITE_REVIEW_ORIGIN)
    if (base.protocol === 'https:' && !base.username && !base.password && base.pathname === '/' && !base.search && !base.hash)
      return new URL('/api/hub/site-review/purge', base)
  }
  catch {}
  return null
}
const purgeView = (operation, uid) => {
  if (!operation)
    return { available: true, status: 'idle' }
  if (operation.status === 'completed')
    return { available: true, status: 'completed', requestId: operation.requestId, counts: operation.counts, completedAt: operation.completedAt, ...(operation.actorUid === uid ? { intentId: operation.intentId } : {}) }
  const canResume = operation.actorUid === uid
  return {
    available: true,
    status: 'pending',
    canResume,
    ...(canResume ? { requestId: operation.requestId, intentId: operation.intentId, retryAfterSeconds: Math.max(0, Math.ceil(((operation.retryAt || 0) - Date.now()) / 1000)) } : {}),
  }
}

const runPurge = async ({ db, env, fetchImpl, permissionCheck, readOnly, checkPurgeReady, reviewSettings, org, site, orgId, siteId, uid, data }) => {
  const endpoint = readOnly ? null : purgeEndpoint(env)
  if (!endpoint) {
    if (data.action === 'purge-status')
      return { available: false }
    throw new HttpsError('failed-precondition', 'Permanent purge is not enabled.')
  }
  const actor = (await db.doc(`users/${uid}`).get()).data()
  const roles = Object.values(actor?.roles || {})
  const orgKey = `organizations-${orgId}`
  const canPurge = roles.some(role => role?.role === 'admin' && ['-', orgKey].includes(role.collectionPath))
  if (!canPurge || !await permissionCheck(uid, 'read', site)) {
    if (data.action === 'purge-status')
      return { available: false }
    throw new HttpsError('permission-denied', 'Only an organization admin can permanently purge feedback.')
  }
  const [settings, published] = await Promise.all([reviewSettings.get(), db.doc(`${org}/published-site-settings/${siteId}`).get()])
  if (settings.data()?.enabled !== true || !published.exists) {
    if (data.action === 'purge-status')
      return { available: false }
    throw new HttpsError('failed-precondition', 'Enable review on the published site before purging feedback.')
  }
  const pointer = db.doc(`system/cms-site-review-purge:${orgId}:${siteId}`)
  const operationRef = id => db.doc(`system/cms-site-review-purge-request:${id}`)
  const headers = { 'Authorization': `Bearer ${env.CMS_SITE_REVIEW_ARCHIVE_TOKEN}`, 'Content-Type': 'application/json' }
  let ready = true
  if (checkPurgeReady) {
    // An empty request has no site or request ID and cannot purge anything.
    try {
      const probe = await fetchImpl(endpoint, { method: 'POST', headers, body: '{}', redirect: 'error', signal: AbortSignal.timeout(4000) })
      ready = probe.status === 400
    }
    catch {
      ready = false
    }
  }
  if (data.action === 'purge-status') {
    const id = (await pointer.get()).data()?.requestId
    const status = purgeView(noteKey(id) ? (await operationRef(id).get()).data() : null, uid)
    return checkPurgeReady ? { ...status, ready } : status
  }
  if (!ready)
    throw new HttpsError('failed-precondition', 'The renderer is not accepting the archive credential for purge yet.')
  const start = data.action === 'purge-start'
  if (start && data.confirmation !== purgePhrase)
    throw new HttpsError('invalid-argument', 'The purge confirmation does not match.')
  if (!start && !noteKey(data.requestId))
    throw new HttpsError('invalid-argument', 'A valid purge request ID is required.')
  // The browser's intent UUID deduplicates repeated submits. Independently
  // generate and persist the renderer's request ID before calling it.
  if (start && !noteKey(data.intentId))
    throw new HttpsError('invalid-argument', 'A valid purge intent ID is required.')
  const requestId = start ? randomUUID() : data.requestId
  const intent = start ? db.doc(`system/cms-site-review-purge-intent:${data.intentId}`) : null
  const operation = await db.runTransaction(async (transaction) => {
    const existingId = intent ? (await transaction.get(intent)).data()?.requestId : requestId
    if (existingId) {
      const existing = (await transaction.get(operationRef(existingId))).data()
      if (!existing || existing.orgId !== orgId || existing.siteId !== siteId || existing.actorUid !== uid)
        throw new HttpsError('not-found', 'This purge is not available to the signed-in user.')
      return existing
    }
    const currentId = (await transaction.get(pointer)).data()?.requestId
    if (currentId && (await transaction.get(operationRef(currentId))).data()?.status === 'pending')
      throw new HttpsError('already-exists', 'A purge is already pending for this site.')
    const record = { requestId, orgId, siteId, actorUid: uid, intentId: data.intentId, status: 'pending', createdAt: new Date().toISOString() }
    transaction.create(operationRef(requestId), record)
    transaction.create(intent, { requestId })
    transaction.set(pointer, { requestId })
    return record
  })
  if (operation.status === 'completed' || operation.retryAt > Date.now())
    return purgeView(operation, uid)

  let response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ orgId, siteId, actorUid: uid, requestId: operation.requestId }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
  }
  catch {
    throw new HttpsError('unavailable', 'Could not verify the purge response. Resume the existing purge.')
  }
  if (response.status === 409)
    throw new HttpsError('failed-precondition', 'The renderer rejected the purge request ID. Do not start a new purge.')
  const result = await response.json().catch(() => null)
  if (result?.requestId !== operation.requestId)
    throw new HttpsError('unavailable', 'The purge response could not be verified. Resume the existing purge.')
  let update
  if (response.status === 202 && result.status === 'pending') {
    const header = response.headers.get('Retry-After')
    const seconds = (header && /^\d+$/.test(header)) ? Number(header) : (Date.parse(header) - Date.now()) / 1000
    const wait = Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : 3
    update = { retryAt: Date.now() + Math.min(wait, 3600) * 1000 }
  }
  else if (response.status === 200 && result.status === 'completed' && Number.isFinite(Date.parse(result.completedAt))
    && ['threads', 'replies', 'attachments'].every(key => Number.isSafeInteger(result.counts?.[key]) && result.counts[key] >= 0)) {
    const { threads, replies, attachments } = result.counts
    update = { status: 'completed', completedAt: result.completedAt, counts: { threads, replies, attachments } }
  }
  else {
    throw new HttpsError('unavailable', 'The renderer has not confirmed cleanup. Resume the existing purge.')
  }
  const current = await db.runTransaction(async (transaction) => {
    const ref = operationRef(operation.requestId)
    const record = (await transaction.get(ref)).data()
    if (record.status === 'completed')
      return record
    const next = update.retryAt ? { retryAt: Math.max(record.retryAt || 0, update.retryAt) } : update
    transaction.update(ref, next)
    return { ...record, ...next }
  })
  return purgeView(current, uid)
}

function createSiteReviewHandler({ db, permissionCheck, fetchImpl = fetch, env = process.env, readOnly = false, checkPurgeReady = false }) {
  return async (request) => {
    const uid = request.auth?.uid
    const data = request.data || {}
    if (!uid)
      throw new HttpsError('unauthenticated', 'Sign in to view site review.')
    if (data.uid !== uid)
      throw new HttpsError('permission-denied', 'Caller does not match.')
    const { orgId, siteId, pageId, action, noteId, notePageId = pageId, cursor, destination, resolved, view = 'active' } = data
    if (![orgId, siteId].every(docId))
      throw new HttpsError('invalid-argument', 'Invalid site review request.')
    const org = `organizations/${orgId}`
    const site = `${org}/sites/${siteId}`
    const reviewSettings = db.doc(`system/cms-site-review:${orgId}:${siteId}`)
    if (purgeActions.has(action))
      return runPurge({ db, env, fetchImpl, permissionCheck, readOnly, checkPurgeReady, reviewSettings, org, site, orgId, siteId, uid, data })
    if (action === 'status' || action === 'set-enabled') {
      if (!await permissionCheck(uid, 'read', site))
        throw new HttpsError('permission-denied', 'You cannot access this site.')
      if (!(await db.doc(site).get()).exists)
        throw new HttpsError('not-found', 'This site does not exist.')
      if (action === 'status')
        return { enabled: (await reviewSettings.get()).data()?.enabled === true }
      if (typeof data.enabled !== 'boolean')
        throw new HttpsError('invalid-argument', 'Specify whether to enable site review.')
      if (readOnly || !await permissionCheck(uid, 'assign', org))
        throw new HttpsError('permission-denied', 'Only organization admins can change site review mode.')
      await reviewSettings.set({ enabled: data.enabled }, { merge: true })
      return { enabled: data.enabled }
    }
    const archive = action === 'archive' || action === 'archive-thread'
    const resolve = action === 'resolve'
    const siteList = action === 'site-comments'
    const live = action === 'live'
    const navigate = action === 'navigate'
    const createNote = action === 'create-note'
    const sendReply = action === 'send-reply'
    const posting = createNote || sendReply
    const target = action === 'replies' || action === 'archive-thread' || resolve || sendReply
    if (![pageId, notePageId].every(docId)
      || !['comments', 'replies', 'archive', 'archive-thread', 'resolve', 'site-comments', 'live', 'navigate', 'create-note', 'send-reply'].includes(action)
      || !['active', 'archived'].includes(view)
      || (action === 'replies' && !docId(noteId))
      || ((action === 'archive-thread' || resolve || sendReply) && !noteKey(noteId))
      || (resolve && typeof resolved !== 'boolean')
      || (navigate && !routeKey(destination))
      || (action === 'archive' && noteId !== undefined)
      || (cursor != null && (typeof cursor !== 'string' || cursor.length > 256)))
      throw new HttpsError('invalid-argument', 'Invalid site review request.')
    const page = `${site}/pages/${pageId}`
    if (!await permissionCheck(uid, 'read', site) || !await permissionCheck(uid, 'read', page))
      throw new HttpsError('permission-denied', 'You cannot view this page’s feedback.')
    if ((await reviewSettings.get()).data()?.enabled !== true)
      throw new HttpsError('failed-precondition', 'Review mode is off for this site.')
    const canArchive = !readOnly && Boolean(env.CMS_SITE_REVIEW_ARCHIVE_TOKEN) && await permissionCheck(uid, 'assign', org)
    // Older renderer versions stripped unknown request fields and could turn
    // a note-scoped request into a site-wide archive. Opt in only after the
    // deployed renderer's strict scoped-archive contract is confirmed.
    const canArchiveThread = canArchive && env.CMS_SITE_REVIEW_THREAD_ARCHIVE_ENABLED === 'true'
    const canResolve = canArchive && env.CMS_SITE_REVIEW_FULL_ENABLED === 'true'
    const canListSite = env.CMS_SITE_REVIEW_FULL_ENABLED === 'true' && await permissionCheck(uid, 'read', `${site}/pages`)
    const canJoinLive = canListSite && !readOnly
    const canPost = !readOnly && env.CMS_SITE_REVIEW_FULL_ENABLED === 'true' && Boolean(env.CMS_SITE_REVIEW_ARCHIVE_TOKEN)
      && await permissionCheck(uid, 'write', page)
    if ((archive && !canArchive) || (resolve && !canResolve) || (siteList && !canListSite) || (live && !canJoinLive)
      || (target && notePageId !== pageId && !canListSite))
      throw new HttpsError('permission-denied', 'You do not have access to this review action.')
    if (posting && (!canPost || (notePageId !== pageId && !await permissionCheck(uid, 'write', `${site}/pages/${notePageId}`))))
      throw new HttpsError('permission-denied', 'You cannot post to this discussion.')
    if (action === 'archive-thread' && !canArchiveThread)
      throw new HttpsError('failed-precondition', 'Discussion archive is not enabled for this renderer.')
    const [settings, published] = await Promise.all([
      db.doc(`${org}/published-site-settings/${siteId}`).get(),
      db.doc(`${site}/published/${pageId}`).get(),
    ])
    if (!settings.exists || !published.exists)
      throw new HttpsError('failed-precondition', 'Publish this page before opening site review.')
    const { pageRoutePath } = await import('./helpers/cmsOperations.mjs')
    const menus = settings.data()?.menus
    if (navigate) {
      const candidates = new Set(Object.values(menus || {}).flatMap(entries => [...routePageIds(entries)]))
      const destinationId = [...candidates].find(id => routeKey(pageRoutePath(menus, id)) === routeKey(destination))
      if (!destinationId || !await permissionCheck(uid, 'read', `${site}/pages/${destinationId}`)
        || !(await db.doc(`${site}/published/${destinationId}`).get()).exists)
        throw new HttpsError('not-found', 'That published page is not available.')
      return { pageId: destinationId, path: pageRoutePath(menus, destinationId) }
    }
    if (target && notePageId !== pageId && (!await permissionCheck(uid, 'read', `${site}/pages/${notePageId}`)
      || !(await db.doc(`${site}/published/${notePageId}`).get()).exists))
      throw new HttpsError('permission-denied', 'You cannot view that discussion.')
    const targetPage = target ? notePageId : pageId
    const path = pageRoutePath(menus, targetPage)
    if (target && (data.notePath !== undefined || targetPage !== pageId) && (!routeKey(path) || routeKey(path) !== routeKey(data.notePath)))
      throw new HttpsError('not-found', 'That discussion does not match the published page.')
    const token = (archive || resolve || posting) ? env.CMS_SITE_REVIEW_ARCHIVE_TOKEN : env.CMS_SITE_REVIEW_READ_TOKEN
    const method = (archive || resolve || live || posting) ? 'POST' : 'GET'
    let endpoint
    try {
      const base = new URL(env.CMS_SITE_REVIEW_ORIGIN)
      if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash || !token)
        throw new Error('Missing site review configuration')
      const operation = archive ? 'archive' : (siteList ? 'comments' : (posting ? 'messages' : action))
      endpoint = new URL(`/api/hub/site-review/${operation}`, base)
    }
    catch {
      throw new HttpsError('unavailable', 'The review service is not configured.')
    }
    const query = siteList ? { orgId, siteId, scope: 'site', view } : { orgId, siteId, pageId: targetPage, ...(path ? { path } : {}), view }
    if (action === 'replies')
      query.noteId = noteId
    if (cursor)
      query.cursor = cursor
    if (method === 'GET')
      endpoint.search = new URLSearchParams(query).toString()
    const name = String(request.auth.token?.name || 'Hub reviewer').trim().slice(0, 100) || 'Hub reviewer'
    const body = live ? { orgId, siteId, name } : { orgId, siteId, actorUid: uid }
    if (action === 'archive-thread' || resolve)
      body.noteId = noteId
    if (resolve)
      body.resolved = resolved
    let requestBody = method === 'POST' ? JSON.stringify(body) : undefined
    let jsonBody = method === 'POST'
    if (posting) {
      const files = data.files ?? []
      const anchor = createNote ? reviewAnchor(data.draft?.anchor) : undefined
      const message = typeof data.body === 'string' ? data.body.trim() : null
      if (!Array.isArray(files) || files.length > 5 || message === null || message.length > 4000 || (!message && !files.length)
        || (createNote && (!anchor || anchor.page !== pageId || !routeKey(path) || routeKey(data.draft?.path) !== routeKey(path))))
        throw new HttpsError('invalid-argument', 'Invalid review message.')
      const payload = { orgId, siteId, type: createNote ? 'note' : 'reply', author: name, body: message, ...(createNote ? { path, anchor } : { noteId }) }
      requestBody = JSON.stringify(payload)
      if (files.length) {
        const form = new FormData()
        form.append('payload', requestBody)
        let total = 0
        for (const file of files) {
          if (!imageTypes.has(file?.type) || typeof file.base64 !== 'string' || file.base64.length > 6990508)
            throw new HttpsError('invalid-argument', 'Invalid review image.')
          const bytes = Buffer.from(file.base64, 'base64')
          total += bytes.length
          if (!bytes.length || bytes.length > 5 * 1024 * 1024 || total > 20 * 1024 * 1024)
            throw new HttpsError('invalid-argument', 'Review images are too large.')
          form.append('images', new Blob([bytes], { type: file.type }), 'review-image')
        }
        requestBody = form
        jsonBody = false
      }
    }
    let response
    try {
      if (action === 'archive-thread' || resolve || sendReply) {
        const lookup = new URL('/api/hub/site-review/replies', endpoint.origin)
        lookup.search = new URLSearchParams({ orgId, siteId, pageId: targetPage, ...(path ? { path } : {}), view: 'active', noteId }).toString()
        const parent = await fetchImpl(lookup, {
          headers: { Authorization: `Bearer ${env.CMS_SITE_REVIEW_READ_TOKEN}` },
          redirect: 'error',
          signal: AbortSignal.timeout(6000),
        })
        if (parent.status === 404)
          throw new HttpsError('not-found', 'That discussion is not active on this page.')
        if (!parent.ok || !Array.isArray((await parent.json().catch(() => null))?.replies))
          throw new Error('Could not verify parent discussion')
      }
      response = await fetchImpl(endpoint, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(jsonBody ? { 'Content-Type': 'application/json' } : {}) },
        body: requestBody,
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
    }
    catch (error) {
      if (error instanceof HttpsError)
        throw error
      throw new HttpsError('unavailable', 'The review service could not be reached.')
    }
    if (action === 'replies' && response.status === 404)
      throw new HttpsError('not-found', 'That discussion is no longer available.')
    if (!response.ok)
      throw new HttpsError('unavailable', 'The review service could not complete the request.')
    const result = await response.json().catch(() => null)
    if (posting) {
      if (!noteKey(result?.id))
        throw new HttpsError('unavailable', 'The review service returned an invalid saved message.')
      return createNote ? { note: { ...result, attachments: attachmentIds(result.attachments) } } : { id: result.id }
    }
    if (live) {
      if (typeof result?.url !== 'string' || !result.url.startsWith('wss://'))
        throw new HttpsError('unavailable', 'Live Review returned an invalid ticket.')
      return { url: result.url }
    }
    if (resolve) {
      if (!result || ![result.resolvedAt, result.resolvedBy].every(value => value === null || typeof value === 'string'))
        throw new HttpsError('unavailable', 'The review service returned an invalid resolution.')
      return { resolvedAt: result.resolvedAt, resolvedBy: result.resolvedBy }
    }
    const field = action === 'replies' ? 'replies' : 'comments'
    if (archive ? (!Number.isSafeInteger(result?.archivedCount) || result.archivedCount < 0) : !Array.isArray(result?.[field]))
      throw new HttpsError('unavailable', 'The review service returned an unexpected response.')
    if (archive)
      return { archivedCount: result.archivedCount }
    const rows = result[field].slice(0, 50).filter(row => row && docId(row.id)).map(row => ({
      id: row.id,
      author: String(row.author || '').slice(0, 100),
      body: String(row.body || '').slice(0, 4000),
      createdAt: String(row.createdAt || '').slice(0, 50),
      attachments: attachmentIds(row.attachments),
      attachmentCount: Math.max(0, Number(row.attachmentCount) || 0),
      ...(field === 'comments'
        ? {
            blockId: String(row.blockId || '').slice(0, 160),
            replyCount: Math.max(0, Math.trunc(Number(row.replyCount) || 0)),
            resolvedAt: typeof row.resolvedAt === 'string' ? row.resolvedAt : null,
            resolvedBy: typeof row.resolvedBy === 'string' ? row.resolvedBy : null,
            path: (typeof row.path === 'string' && /^\/(?!\/)/.test(row.path)) ? row.path.slice(0, 2000) : (path || '/'),
            ...(reviewAnchor(row.anchor) ? { anchor: reviewAnchor(row.anchor) } : {}),
          }
        : {}),
    }))
    return { [field]: rows, cursor: typeof result.cursor === 'string' ? result.cursor : null, canArchive, canArchiveThread, canResolve, canListSite, canJoinLive, canPost, path }
  }
}

exports.access = onCall({ timeoutSeconds: 20 }, createSiteReviewHandler({ db, permissionCheck }))
Object.defineProperty(exports, 'createSiteReviewHandler', { value: createSiteReviewHandler })
