import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createSiteReviewDemo } from '../lib/cmsSiteReviewDemo.js'
import { SITE_REVIEW_CHANNEL, cmsReviewDiscussionRoute, createReviewFrameFixture, validateReviewFrameMessage } from '../lib/cmsSiteReviewFrame.js'

const require = createRequire(import.meta.url)
const modulePath = require.resolve('../../functions/cmsSiteReview.js')
const configPath = require.resolve('../../functions/config.js')
class HttpsError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
require.cache[configPath] = { loaded: true, exports: { HttpsError, onCall: (_options, handler) => handler } }
const { createSiteReviewHandler } = require(modulePath)
delete require.cache[configPath]

const payload = { uid: 'editor', orgId: 'org', siteId: 'site', pageId: 'page', action: 'comments' }
test('inbox links open a discussion on its CMS page and reject malformed targets', () => {
  const note = 'f89f1c11-3981-46e2-a809-4c31f6807c37'
  assert.deepEqual(cmsReviewDiscussionRoute('site', 'another-page', note), {
    path: '/app/dashboard/sites/site/another-page',
    query: { reviewNote: note },
  })
  assert.equal(cmsReviewDiscussionRoute('site', '../another-page', note), null)
  assert.equal(cmsReviewDiscussionRoute('site', 'another-page', 'not-a-note'), null)
})
const fixture = ({ denied, absent = false, response, threadEnabled = false, full = false, readOnly = false, enabled = true } = {}) => {
  const sent = []
  const saved = []
  const db = {
    doc: path => ({
      get: async () => ({
        exists: !absent,
        data: () => path.startsWith('system/') ? { enabled } : { menus: { 'Site Root': [{ name: 'about', item: 'page' }, { name: 'contact', item: 'other' }] } },
      }),
      set: async (data) => {
        saved.push({ path, data })
        enabled = data.enabled
      },
    }),
  }
  const run = createSiteReviewHandler({
    db,
    readOnly,
    permissionCheck: async (_uid, action, path) => !(denied && denied(action, path)),
    env: { CMS_SITE_REVIEW_ORIGIN: 'https://review.example.org', CMS_SITE_REVIEW_READ_TOKEN: 'read', CMS_SITE_REVIEW_ARCHIVE_TOKEN: 'archive', CMS_SITE_REVIEW_THREAD_ARCHIVE_ENABLED: String(threadEnabled), CMS_SITE_REVIEW_FULL_ENABLED: String(full) },
    fetchImpl: async (url, options) => {
      sent.push({ url, options })
      if (typeof response === 'function')
        return response(url, options)
      return response || Response.json(options.method === 'POST' ? { archivedCount: 2 } : (url.pathname.endsWith('replies') ? { replies: [] } : { comments: [] }))
    },
  })
  return { sent, saved, run: (data = {}, auth = { uid: 'editor' }) => run({ auth, data: { ...payload, ...data } }) }
}

test('review mode defaults off and an org admin can change it without publishing', async () => {
  const f = fixture({ enabled: null })
  assert.deepEqual(await f.run({ action: 'status', pageId: undefined }), { enabled: false })
  await assert.rejects(f.run({ action: 'comments' }), { code: 'failed-precondition' })
  assert.equal(f.sent.length, 0)
  await f.run({ action: 'set-enabled', enabled: true })
  assert.deepEqual(f.saved[0], { path: 'system/cms-site-review:org:site', data: { enabled: true } })
  await f.run({ action: 'comments' })
  assert.equal(f.sent.length, 1)
})

test('site-only admin can read status but cannot change review mode', async () => {
  const f = fixture({ enabled: false, denied: (action, path) => action === 'assign' && path === 'organizations/org' })
  assert.deepEqual(await f.run({ action: 'status' }), { enabled: false })
  await assert.rejects(f.run({ action: 'set-enabled', enabled: true }), { code: 'permission-denied' })
  assert.deepEqual(f.saved, [])
})

const purgeIntent = { action: 'purge-start', confirmation: 'PURGE ALL COMMENTS', intentId: 'f89f1c11-3981-46e2-a809-4c31f6807c37' }
const purgeFixture = ({ role = { role: 'admin', collectionPath: 'organizations-org' }, changes = {}, checkPurgeReady = false, fetchImpl } = {}) => {
  const docs = new Map([
    ['users/editor', { roles: [role] }],
    ['users/other-admin', { roles: [{ role: 'admin', collectionPath: '-' }] }],
    ['system/cms-site-review:org:site', { enabled: true }],
    ['organizations/org/published-site-settings/site', {}],
  ])
  const get = async (ref) => {
    const data = docs.get(ref.path)
    return { exists: Boolean(data), data: () => data }
  }
  const db = {
    doc: path => ({ path, get: () => get({ path }) }),
    runTransaction: async (operation) => {
      const writes = new Map()
      const result = await operation({
        get,
        create: (ref, data) => {
          assert.equal(docs.has(ref.path), false)
          writes.set(ref.path, data)
        },
        set: (ref, data) => writes.set(ref.path, data),
        update: (ref, data) => writes.set(ref.path, { ...docs.get(ref.path), ...data }),
      })
      for (const [path, data] of writes)
        docs.set(path, data)
      return result
    },
  }
  const startHandler = () => {
    const handler = createSiteReviewHandler({
      db,
      permissionCheck: async () => true,
      checkPurgeReady,
      env: { CMS_SITE_REVIEW_ORIGIN: 'https://review.example.org', CMS_SITE_REVIEW_READ_TOKEN: 'read', CMS_SITE_REVIEW_ARCHIVE_TOKEN: 'archive', CMS_SITE_REVIEW_PURGE_ENABLED: 'true', ...changes },
      fetchImpl,
    })
    return (data, uid = 'editor') => handler({ auth: { uid }, data: { orgId: 'org', siteId: 'site', uid, ...data } })
  }
  return { docs, run: startHandler(), startHandler }
}

test('purge requires the archive token, exact org admin access, and typed confirmation', async () => {
  const failFetch = () => assert.fail('should not call renderer')
  const unconfigured = purgeFixture({ changes: { CMS_SITE_REVIEW_ARCHIVE_TOKEN: 'read' }, fetchImpl: failFetch })
  assert.deepEqual(await unconfigured.run({ action: 'purge-status' }), { available: false })
  await assert.rejects(unconfigured.run(purgeIntent), { code: 'failed-precondition' })
  const siteAdmin = purgeFixture({ role: { role: 'admin', collectionPath: 'organizations-org-sites-site' }, fetchImpl: failFetch })
  await assert.rejects(siteAdmin.run(purgeIntent), { code: 'permission-denied' })
  const wrongOrg = purgeFixture({ role: { role: 'admin', collectionPath: 'organizations-or' }, fetchImpl: failFetch })
  await assert.rejects(wrongOrg.run(purgeIntent), { code: 'permission-denied' })
  const admin = purgeFixture({ fetchImpl: failFetch })
  await assert.rejects(admin.run({ ...purgeIntent, confirmation: 'PURGE' }), { code: 'invalid-argument' })
  await assert.rejects(admin.run({ ...purgeIntent, siteId: 'other' }), { code: 'failed-precondition' })
  assert.equal(admin.docs.has('system/cms-site-review-purge:org:site'), false)
})

test('local purge is visible while the renderer transition blocks confirmation and any actual request', async () => {
  let ready = false
  const f = purgeFixture({
    checkPurgeReady: true,
    fetchImpl: async (url, options) => {
      assert.equal(url.pathname, '/api/hub/site-review/purge')
      assert.equal(options.body, '{}')
      assert.equal(options.headers.Authorization, 'Bearer archive')
      return new Response(null, { status: ready ? 400 : 401 })
    },
  })
  assert.deepEqual(await f.run({ action: 'purge-status' }), { available: true, status: 'idle', ready: false })
  await assert.rejects(f.run(purgeIntent), { code: 'failed-precondition' })
  assert.equal(f.docs.has('system/cms-site-review-purge:org:site'), false)
  ready = true
  assert.deepEqual(await f.run({ action: 'purge-status' }), { available: true, status: 'idle', ready: true })
})

test('purge retries reuse the persisted ID after timeout and restart, and finish only after a valid 200', async () => {
  const requests = []
  let docs
  const f = purgeFixture({
    fetchImpl: async (url, options) => {
      const payload = JSON.parse(options.body)
      assert.equal(url.pathname, '/api/hub/site-review/purge')
      assert.equal(options.headers.Authorization, 'Bearer archive')
      assert.equal(options.redirect, 'error')
      assert.equal(docs.get(`system/cms-site-review-purge-request:${payload.requestId}`).status, 'pending')
      requests.push(payload)
      if (requests.length === 1)
        throw new Error('The reply was lost.')
      if (requests.length === 2)
        return Response.json({ requestId: payload.requestId, status: 'pending' }, { status: 202, headers: { 'Retry-After': '15' } })
      return Response.json({ requestId: payload.requestId, status: 'completed', completedAt: '2026-12-10T20:00:00.000Z', counts: { threads: 2, replies: 3, attachments: 4 } })
    },
  })
  docs = f.docs
  await assert.rejects(f.run({ ...purgeIntent, actorUid: 'spoofed' }), { code: 'unavailable' })
  const afterRestart = f.startHandler()
  const pending = await afterRestart({ action: 'purge-status' })
  assert.equal(pending.status, 'pending')
  assert.equal(pending.intentId, purgeIntent.intentId)
  assert.notEqual(pending.requestId, pending.intentId)
  assert.deepEqual(await afterRestart({ action: 'purge-status' }, 'other-admin'), { available: true, status: 'pending', canResume: false })
  await assert.rejects(afterRestart({ action: 'purge-resume', requestId: pending.requestId }, 'other-admin'), { code: 'not-found' })
  await assert.rejects(afterRestart({ ...purgeIntent, intentId: 'f89f1c11-3981-46e2-a809-4c31f6807c39' }), { code: 'already-exists' })
  const deferred = await afterRestart(purgeIntent)
  assert.equal(deferred.status, 'pending')
  assert.ok(deferred.retryAfterSeconds > 0)
  const continuation = { action: 'purge-resume', requestId: pending.requestId }
  await afterRestart(continuation)
  assert.equal(requests.length, 2)
  docs.get(`system/cms-site-review-purge-request:${pending.requestId}`).retryAt = 0
  const done = await afterRestart(continuation)
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.counts, { threads: 2, replies: 3, attachments: 4 })
  assert.deepEqual(await afterRestart(purgeIntent), done)
  assert.deepEqual(await afterRestart(continuation), done)
  assert.equal(requests.length, 3)
  assert.ok(requests.every(request => JSON.stringify(request) === JSON.stringify({ orgId: 'org', siteId: 'site', actorUid: 'editor', requestId: pending.requestId })))
})

test('site review scopes the request to a server-resolved published page', async () => {
  const f = fixture()
  const result = await f.run({ path: '/injected/', view: 'archived' })
  assert.deepEqual(result.comments, [])
  assert.equal(f.sent[0].url.searchParams.get('path'), '/about')
  assert.equal(f.sent[0].url.searchParams.get('view'), 'archived')
  assert.equal(f.sent[0].options.headers.Authorization, 'Bearer read')
  assert.equal(f.sent[0].options.redirect, 'error')
})

test('site-wide list and tickets require permission across the site, not just the current page', async () => {
  const denied = fixture({ full: true, denied: (_action, path) => path === 'organizations/org/sites/site/pages' })
  await assert.rejects(denied.run({ action: 'site-comments' }), { code: 'permission-denied' })
  await assert.rejects(denied.run({ action: 'live' }), { code: 'permission-denied' })
  assert.equal(denied.sent.length, 0)
  const allowed = fixture({ full: true, response: url => Response.json(url.pathname.endsWith('/live') ? { url: 'wss://live.example.org/room' } : { comments: [] }) })
  await allowed.run({ action: 'site-comments' })
  assert.equal(allowed.sent[0].url.searchParams.get('scope'), 'site')
  assert.equal(allowed.sent[0].url.searchParams.get('pageId'), null)
  assert.deepEqual(await allowed.run({ action: 'live', name: 'Not the reviewer' }, { uid: 'editor', token: { name: 'Reviewer' } }), { url: 'wss://live.example.org/room' })
  assert.deepEqual(JSON.parse(allowed.sent[1].options.body), { orgId: 'org', siteId: 'site', name: 'Reviewer' })
})

test('resolution validates the published note page and uses the signed-in actor', async () => {
  const noteId = 'f89f1c11-3981-46e2-a809-4c31f6807c37'
  const f = fixture({ full: true, response: url => Response.json(url.pathname.endsWith('/resolve') ? { resolvedAt: null, resolvedBy: null } : { replies: [] }) })
  const action = { action: 'resolve', noteId, notePageId: 'other', resolved: false }
  await assert.rejects(f.run({ ...action, notePath: '/about' }), { code: 'not-found' })
  assert.equal(f.sent.length, 0)
  assert.deepEqual(await f.run({ ...action, notePath: '/contact', actorUid: 'other' }), { resolvedAt: null, resolvedBy: null })
  assert.equal(f.sent[0].url.searchParams.get('pageId'), 'other')
  assert.deepEqual(JSON.parse(f.sent[1].options.body), { orgId: 'org', siteId: 'site', actorUid: 'editor', noteId, resolved: false })
  assert.deepEqual(await f.run({ action: 'navigate', destination: '/contact/' }), { pageId: 'other', path: '/contact' })
  await assert.rejects(f.run({ action: 'navigate', destination: '//other.example.org' }), { code: 'invalid-argument' })
})

test('read-only dev never grants live presence or mutations, but its isolated fixture can moderate', async () => {
  const f = fixture({ full: true, readOnly: true, threadEnabled: true })
  const result = await f.run()
  for (const key of ['canArchive', 'canResolve', 'canPost', 'canJoinLive'])
    assert.equal(result[key], false)
  assert.equal(result.canListSite, true)
  await assert.rejects(f.run({ action: 'archive' }), { code: 'permission-denied' })
  const demo = createReviewFrameFixture('page', '/about')
  const [note] = demo('comments').comments
  assert.ok(demo('resolve', { noteId: note.id, resolved: true }).resolvedAt)
  assert.equal(demo('resolve', { noteId: note.id, resolved: false }).resolvedAt, null)
  assert.equal(demo('archive-thread', { noteId: note.id }).archivedCount, 1)
  assert.deepEqual(demo('site-comments').comments, [])
  assert.equal(createReviewFrameFixture('page', '/about')('comments').comments.length, 1)
})

test('posting binds the saved anchor to the published page and uses the signed-in name', async () => {
  const [sample] = createReviewFrameFixture('page', '/about')('comments').comments
  const f = fixture({ full: true, response: Response.json(sample) })
  const post = { action: 'create-note', body: 'A note', author: 'Spoofed', draft: { path: '/about', anchor: sample.anchor } }
  await assert.rejects(f.run({ ...post, draft: { ...post.draft, path: '/contact' } }), { code: 'invalid-argument' })
  assert.equal(f.sent.length, 0)
  await f.run(post, { uid: 'editor', token: { name: 'Real reviewer' } })
  assert.equal(f.sent[0].url.pathname, '/api/hub/site-review/messages')
  assert.equal(f.sent[0].options.headers.Authorization, 'Bearer archive')
  assert.deepEqual(JSON.parse(f.sent[0].options.body), { orgId: 'org', siteId: 'site', type: 'note', author: 'Real reviewer', body: 'A note', path: '/about', anchor: sample.anchor })
  await assert.rejects(fixture({ full: true, readOnly: true }).run(post), { code: 'permission-denied' })
})

test('discussion archive is gated, verifies the active page and cannot fall back to bulk', async () => {
  const noteId = 'f89f1c11-3981-46e2-a809-4c31f6807c37'
  const disabled = fixture()
  await assert.rejects(disabled.run({ action: 'archive-thread', noteId }), { code: 'failed-precondition' })
  assert.equal(disabled.sent.length, 0)
  const enabled = fixture({ threadEnabled: true })
  await assert.rejects(enabled.run({ action: 'archive-thread' }), { code: 'invalid-argument' })
  await assert.rejects(enabled.run({ action: 'archive', noteId }), { code: 'invalid-argument' })
  assert.equal(enabled.sent.length, 0)
  await enabled.run({ action: 'archive-thread', noteId })
  assert.equal(enabled.sent[0].url.searchParams.get('pageId'), 'page')
  assert.equal(enabled.sent[0].url.searchParams.get('noteId'), noteId)
  assert.equal(JSON.parse(enabled.sent[1].options.body).noteId, noteId)
  const other = fixture({ threadEnabled: true, response: new Response(null, { status: 404 }) })
  await assert.rejects(other.run({ action: 'archive-thread', noteId }), { code: 'not-found' })
  assert.equal(other.sent.length, 1)
})

test('valid saved pin coordinates and element identity survive the Hub response', async () => {
  const anchor = { block: 'hero', page: 'page', selector: 'a[href="/quote"]', tag: 'a', text: 'Request A Quote', href: '/quote', src: '', x: 0.75, y: 0.2, width: 1280, height: 720 }
  const result = await fixture({ response: Response.json({ comments: [{ id: 'note', path: '/about/', anchor }] }) }).run()
  assert.deepEqual(result.comments[0].anchor, anchor)
  assert.equal(result.comments[0].path, '/about/')
})

test('iframe messages must belong to the exact window, origin, site, route and frame', () => {
  const source = {}
  const id = 'f89f1c11-3981-46e2-a809-4c31f6807c37'
  const expected = { source, origin: 'https://front.example.org', siteKey: 'sites:o:s', path: '/about', frameId: id, pageId: 'page' }
  const archive = { channel: SITE_REVIEW_CHANNEL, type: 'archive', siteKey: expected.siteKey, path: '/about/', frameId: id, pageId: 'page', requestId: id, scope: 'discussion', noteId: id }
  const event = (data, extra = {}) => ({ source, origin: expected.origin, data, ...extra })
  assert.equal(validateReviewFrameMessage(event(archive), expected), archive)
  for (const data of [{ ...archive, noteId: undefined }, { ...archive, scope: 'site' }, { ...archive, pageId: 'other' }, { ...archive, path: '/something-else' }, { ...archive, frameId: '' }])
    assert.equal(validateReviewFrameMessage(event(data), expected), null)
  assert.equal(validateReviewFrameMessage(event(archive, { origin: 'https://other.example.org' }), expected), null)
  assert.equal(validateReviewFrameMessage(event(archive, { source: {} }), expected), null)
})

test('signed-in matching caller with page access is required before fetching', async () => {
  const f = fixture({ denied: (_action, path) => path.endsWith('/pages/page') })
  await assert.rejects(f.run({}, null), { code: 'unauthenticated' })
  await assert.rejects(f.run({ uid: 'other' }), { code: 'permission-denied' })
  await assert.rejects(f.run({ action: 'replies', noteId: 'note' }), { code: 'permission-denied' })
  assert.equal(f.sent.length, 0)
  await assert.rejects(fixture({ absent: true }).run(), { code: 'failed-precondition' })
})

test('archive is a separate privileged POST, never a DELETE', async () => {
  const reader = fixture({ denied: action => action === 'assign' })
  assert.equal((await reader.run()).canArchive, false)
  await assert.rejects(reader.run({ action: 'archive' }), { code: 'permission-denied' })
  const admin = fixture()
  assert.deepEqual(await admin.run({ action: 'archive' }), { archivedCount: 2 })
  const [{ url, options }] = admin.sent
  assert.equal(url.pathname, '/api/hub/site-review/archive')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers.Authorization, 'Bearer archive')
  assert.deepEqual(JSON.parse(options.body), { orgId: 'org', siteId: 'site', actorUid: 'editor' })
})

test('replies keep page and view scope and preserve a not-found result', async () => {
  const f = fixture({ response: new Response(null, { status: 404 }) })
  await assert.rejects(f.run({ action: 'replies', noteId: 'note', view: 'archived' }), { code: 'not-found' })
  assert.equal(f.sent[0].url.searchParams.get('pageId'), 'page')
  assert.equal(f.sent[0].url.searchParams.get('noteId'), 'note')
  assert.equal(f.sent[0].url.searchParams.get('view'), 'archived')
})

test('local archive clears all site pages without losing threads or replies', () => {
  const map = new Map()
  const storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) }
  const demo = createSiteReviewDemo(storage, 'org:site')
  const secondPanel = createSiteReviewDemo(storage, 'org:site')
  const active = { action: 'comments', view: 'active', pageId: 'home' }
  const [note] = demo(active).comments
  demo({ ...active, pageId: 'about' })
  assert.equal(demo({ action: 'archive' }).archivedCount, 2)
  const reopened = createSiteReviewDemo(storage, 'org:site')
  assert.deepEqual(reopened(active).comments, [])
  assert.deepEqual(secondPanel(active).comments, [])
  assert.deepEqual(reopened({ ...active, pageId: 'new' }).comments, [])
  assert.throws(() => reopened({ ...active, action: 'replies', noteId: note.id }))
  assert.deepEqual(reopened({ ...active, view: 'archived' }).comments.map(item => item.id), [note.id])
  assert.equal(reopened({ ...active, action: 'replies', noteId: note.id, view: 'archived' }).replies.length, 1)
  assert.equal(createSiteReviewDemo(storage, 'org:other')(active).comments.length, 1)
})

test('the dev purge fixture removes active and archived sample threads only', () => {
  const map = new Map()
  const storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) }
  const demo = createSiteReviewDemo(storage, 'org:purge-test')
  const active = { action: 'comments', view: 'active', pageId: 'home' }
  const [note] = demo(active).comments
  demo({ ...active, pageId: 'about' })
  demo({ action: 'archive-thread', pageId: 'home', noteId: note.id })
  assert.throws(() => demo({ ...purgeIntent, confirmation: '' }))
  const pending = demo(purgeIntent)
  assert.equal(pending.status, 'pending')
  assert.deepEqual(demo({ ...active, view: 'archived' }).comments, [])
  assert.deepEqual(demo({ ...active, pageId: 'about' }).comments, [])
  const reopened = createSiteReviewDemo(storage, 'org:purge-test')
  assert.deepEqual(reopened({ action: 'purge-status' }).requestId, pending.requestId)
  const done = reopened({ action: 'purge-resume', requestId: pending.requestId })
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.counts, { threads: 2, replies: 2, attachments: 0 })
  assert.equal(createSiteReviewDemo(storage, 'org:other')(active).comments.length, 1)
})

test('shared and deployed callable source match', () => {
  assert.deepEqual(readFileSync(new URL('../functions/cmsSiteReview.js', import.meta.url)), readFileSync(modulePath))
})

test('resolving keeps a thread active; archiving only moves the selected thread', () => {
  const map = new Map()
  const storage = { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) }
  const demo = createSiteReviewDemo(storage, 'org:moderation')
  const home = { action: 'comments', pageId: 'home', view: 'active' }
  const about = { ...home, pageId: 'about' }
  const [note] = demo(home).comments
  demo(about)
  assert.throws(() => demo({ ...about, action: 'resolve', noteId: note.id }))
  demo({ ...home, action: 'resolve', noteId: note.id })
  assert.equal(demo(home).comments[0].resolved, true)
  demo({ ...home, action: 'reopen', noteId: note.id })
  assert.equal(demo(home).comments[0].resolved, false)
  demo({ ...home, action: 'archive-thread', noteId: note.id })
  assert.deepEqual(demo(home).comments, [])
  assert.equal(demo(about).comments.length, 1)
  assert.equal(demo({ ...home, action: 'replies', view: 'archived', noteId: note.id }).replies.length, 1)
})
