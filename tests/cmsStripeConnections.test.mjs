import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'
import { eventFormSource } from '../lib/cmsEventRegistration.mjs'

const source = readFileSync(new URL('../functions/cms.js', import.meta.url), 'utf8')
const slice = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
const requireFunction = createRequire(new URL('../../functions/package.json', import.meta.url))
const stripeSdk = requireFunction('stripe')('sk_test_no_network')
const acctA = { key: 'sk_test_first', secret: 'whsec_first', id: 'one' }
const acctB = { key: 'sk_live_second', secret: 'whsec_second', id: 'two' }
const eventFields = [
  { id: 'name', label: 'Name', type: 'text', required: true },
  { id: 'email', label: 'Email', type: 'email', required: true },
]
const eventPost = mode => ({
  title: 'Community event',
  type: 'event',
  event: { status: 'scheduled', endAtUtc: '2099-12-31T23:00:00Z' },
  eventRegistration: { mode, fields: eventFields, connectionId: 'one', priceId: 'price_ticket' },
})

const fixture = () => {
  const docs = new Map([
    ['organizations/org', {}],
    ['organizations/other', {}],
    ['organizations/org/sites/site', {}],
    ['organizations/org/sites/legacy', {}],
    ['organizations/org/sites/empty', {}],
    ['organizations/org/sites/site/published_posts/free', eventPost('free')],
    ['organizations/org/sites/site/published_posts/paid', eventPost('paid')],
    ['organizations/org/published-site-settings/site', { domains: ['registration.example.com'] }],
    ['organizations/org/sites/legacy/private-integrations/stripe', { secretKey: 'sk_test_legacy', webhookSecret: 'whsec_legacy' }],
    ['organizations/org/sites/legacy/audience-users/paid', { billingStripeCustomerId: 'cus_paid', registrationPaymentStatus: 'paid' }],
    ['organizations/org/sites/site/audience-users/free', { billingStripeCustomerId: '', registrationPaymentStatus: 'not_required' }],
    ['users/admin', { roles: { org: { collectionPath: 'organizations-org', role: 'admin' } } }],
    ['users/root', { roles: { root: { collectionPath: '-', role: 'admin' } } }],
    ['users/siteadmin', { roles: { site: { collectionPath: 'organizations-org-sites-site', role: 'admin' } } }],
  ])
  let collection
  const read = path => ({ id: path.split('/').at(-1), exists: docs.has(path), data: () => docs.get(path) })
  const ref = path => ({
    path,
    id: path.split('/').at(-1),
    collection: name => collection(`${path}/${name}`),
    get: async () => read(path),
    set: async (value, options) => docs.set(path, options?.merge ? { ...docs.get(path), ...value } : value),
  })
  collection = (path, filter = () => true, limit = Infinity) => ({
    doc: id => ref(`${path}/${id}`),
    orderBy: () => collection(path, filter, limit),
    where: (field, op, match) => collection(path, (value) => {
      const current = value[field]
      if (op === '==')
        return current === match
      if (op === '>')
        return typeof current === typeof match && current > match
      if (op === 'in')
        return match.includes(current)
      throw new Error(`Unexpected operator: ${op}`)
    }, limit),
    limit: count => collection(path, filter, count),
    async get() {
      const matches = [...docs].filter(([key, value]) =>
        key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/') && filter(value),
      ).slice(0, limit).map(([key]) => read(key))
      return { docs: matches, empty: !matches.length }
    },
  })
  const db = {
    collection,
    runTransaction: async (callback) => {
      const pending = []
      const result = await callback({ get: target => target.get(), set: (...args) => pending.push(args) })
      await Promise.all(pending.map(([target, ...args]) => target.set(...args)))
      return result
    },
  }
  const effects = []
  const eventMail = []
  const checkout = []
  const price = { id: 'price_ticket', active: true, type: 'one_time', unit_amount: 2500, currency: 'usd' }
  const context = {
    ...crypto,
    Buffer,
    process: { env: { CMS_PAYMENT_INTEGRATIONS_KEY: 'a'.repeat(64) } },
    db,
    URL,
    Firestore: { FieldValue: { serverTimestamp: () => new Date().toISOString() } },
    exports: {},
    HttpsError: class extends Error {
      constructor(code, message) {
        super(message)
        this.code = code
      }
    },
    Stripe: class {
      constructor(key) {
        this.accounts = { retrieve: async () => ({ id: key === acctB.key ? 'acct_second' : 'acct_first' }) }
        this.webhooks = stripeSdk.webhooks
        this.prices = {
          retrieve: async id => id === price.id ? price : null,
          list: () => ({ autoPagingToArray: async () => [price] }),
        }
        this.checkout = {
          sessions: {
            create: async (payload, options) => {
              checkout.push({ payload, options })
              return { id: 'cs_paid', status: 'open', url: 'https://checkout.stripe.com/test' }
            },
            retrieve: async () => ({ id: 'cs_paid', status: 'open', url: 'https://checkout.stripe.com/test' }),
          },
        }
      }
    },
    onCall: fn => fn,
    onRequest: fn => fn,
    logger: { warn() {}, error() {} },
    buildStripeCheckoutBillingSnapshot: async () => ({}),
    updateRestrictedMemberPaymentState: async (options) => { effects.push(options) },
    syncSeatMembersFromOwner: async () => {},
    getSiteSettingsEmail: async () => 'team@example.com',
    sendContactFormEmail: async options => eventMail.push(options),
  }
  vm.runInNewContext([
    slice('const assertCallableUser =', 'const createPreviewSignatureHash ='),
    slice('const getRestrictedSiteRefs =', 'const buildRestrictedRegistrationEmailIndexDocId ='),
    slice('const validStripeSettingId =', 'const deriveFileNameFromUrl ='),
    slice('const getStripeMetadata =', 'const resolveRuleStripeImage ='),
    slice('exports.restrictedContentStripeWebhook =', 'exports.updateSeoFromAi ='),
    'exports.resolve = getStripeConfigForSite; exports.lock = lockRestrictedStripeConnection; exports.beginEvent = beginEventRegistration',
  ].join('\n'), context)
  const call = (name, data, uid = 'admin') => context.exports[name]({ auth: { uid }, data: { orgId: 'org', uid, ...data } })
  const add = (account, extras = {}) => call('saveOrgStripeConnection', {
    label: account.id,
    newConnectionId: account.id,
    secretKey: account.key,
    webhookSecret: account.secret,
    ...extras,
  })
  const hook = async ({ query, metadata, secret, livemode = false, type = 'checkout.session.completed', paymentStatus = 'paid', session = {} }) => {
    const rawBody = JSON.stringify({ type, livemode, data: { object: { metadata, customer: 'cus_new', payment_status: paymentStatus, ...session } } })
    let status = 200
    let body
    const response = {
      status(code) {
        status = code
        return this
      },
      send(value) {
        body = value
        return this
      },
      json(value) {
        body = value
        return this
      },
    }
    await context.exports.restrictedContentStripeWebhook({
      method: 'POST',
      query,
      rawBody: Buffer.from(rawBody),
      headers: { 'stripe-signature': stripeSdk.webhooks.generateTestHeaderString({ payload: rawBody, secret }) },
    }, response)
    return { status, body }
  }
  return { docs, context, effects, call, add, hook, eventMail, checkout }
}

test('org admins can name multiple accounts; settings and defaults never expose credentials or auto-switch a site', async () => {
  const { docs, context, call, add } = fixture()
  await add(acctA)
  await add(acctB, { makeDefault: true })
  const response = await call('listOrgStripeConnections', {}, 'root')
  assert.equal(response.connections.length, 2)
  assert.equal(response.connections.find(row => row.isDefault).id, 'two')
  assert.doesNotMatch(JSON.stringify(response), /sk_|whsec_|credentials/)
  assert.doesNotMatch(JSON.stringify(docs.get('cms-private-stripe/org/connections/one')), /sk_test_first|whsec_first/)
  assert.equal((await context.exports.resolve('org', 'legacy')).secretKey, 'sk_test_legacy')
  assert.equal((await context.exports.resolve('org', 'empty')).secretKey, undefined)
  await assert.rejects(call('listOrgStripeConnections', {}, 'siteadmin'), { code: 'permission-denied' })
  await assert.rejects(call('listOrgStripeConnections', { orgId: 'other' }), { code: 'permission-denied' })
  await assert.rejects(call('listOrgStripeConnections', { uid: 'root' }), { code: 'permission-denied' })
  await assert.rejects(call('saveOrgStripeConnection', {
    connectionId: 'one', label: 'Replacement', secretKey: acctB.key,
  }), { code: 'failed-precondition' })
})

test('a site selects one org account; a checkout reservation or legacy payment history blocks any switch', async () => {
  const { context, call, add } = fixture()
  await add(acctA)
  await add(acctB)
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' }, 'siteadmin')
  assert.equal((await context.exports.resolve('org', 'site')).secretKey, acctA.key)
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'two' })
  await assert.rejects(context.exports.lock('org', 'site', 'one'), { code: 'failed-precondition' })
  await context.exports.lock('org', 'site', 'two')
  await assert.rejects(call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' }), { code: 'failed-precondition' })
  assert.equal((await call('getRestrictedStripeConnection', { siteId: 'site' })).locked, true)
  const legacy = await call('getRestrictedStripeConnection', { siteId: 'legacy' })
  assert.equal(legacy.legacy, true)
  assert.equal(legacy.locked, true)
  await assert.rejects(call('setRestrictedStripeConnection', { siteId: 'legacy', connectionId: 'one' }), { code: 'failed-precondition' })
  await assert.rejects(call('setRestrictedStripeConnection', { siteId: 'empty', connectionId: 'outside' }), { code: 'not-found' })
})

test('legacy webhooks still work; org webhooks require the matching signature, account, mode, and site binding', async () => {
  const { effects, call, add, hook } = fixture()
  const legacy = await hook({
    query: { orgId: 'org', siteId: 'legacy' },
    metadata: { orgId: 'org', siteId: 'legacy', audienceUserId: 'paid', ruleId: 'plan' },
    secret: 'whsec_legacy',
  })
  assert.equal(legacy.status, 200)
  assert.equal(effects.length, 1)
  await add(acctA)
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' })
  const query = { orgId: 'org', connectionId: 'one' }
  const metadata = { orgId: 'org', siteId: 'site', audienceUserId: 'free', ruleId: 'plan', paymentConnectionId: 'one' }
  assert.equal((await hook({ query, metadata, secret: 'whsec_bad' })).status, 400)
  for (const override of [
    { metadata: { ...metadata, orgId: 'other' } },
    { metadata: { ...metadata, siteId: 'empty' } },
    { metadata: { ...metadata, paymentConnectionId: 'two' } },
    { livemode: true },
  ]) {
    const result = await hook({ query, metadata, secret: acctA.secret, ...override })
    assert.equal(result.body.ignored, true)
  }
  assert.equal(effects.length, 1)
  await hook({ query, metadata, secret: acctA.secret, paymentStatus: 'unpaid' })
  assert.equal(effects.at(-1).grantPaidAccess, false)
  await hook({ query, metadata, secret: acctA.secret, type: 'checkout.session.async_payment_succeeded' })
  assert.equal(effects.at(-1).grantPaidAccess, true)
})

const registration = (postId, suffix = '000000000001') => ({
  siteId: 'site',
  postId,
  requestId: `d5d96bcb-47cd-43c3-86e1-${suffix}`,
  returnUrl: 'https://registration.example.com/events/community?redirect=https://evil.example',
  answers: { name: 'Demo Attendee', email: 'attendee@example.com', recipientUserId: 'injected' },
})

test('free registration validates published fields, writes one event inbox entry and uses the site recipient', async () => {
  const { context, docs, eventMail } = fixture()
  await assert.rejects(context.exports.beginEvent('org', { ...registration('free'), answers: { name: 'No email' } }), { code: 'invalid-argument' })
  await assert.rejects(context.exports.beginEvent('org', registration('draft')), { code: 'not-found' })
  const first = await context.exports.beginEvent('org', registration('free'))
  const replay = await context.exports.beginEvent('org', registration('free'))
  assert.equal(first.status, 'confirmed')
  assert.equal(first.registrationId, replay.registrationId)
  const inbox = docs.get(`organizations/org/sites/site/lead-actions/event-registration-${first.registrationId}`)
  assert.equal(inbox.action, 'Event Registration')
  assert.equal(inbox.data.eventPostId, 'free')
  assert.equal(inbox.data.fields.length, 2)
  assert.equal(eventMail.length, 1)
  assert.equal(eventMail[0].to[0], 'team@example.com')
})

test('intake reads the published detail layout of the canonical event, not the draft or client fields', async () => {
  const { context, docs } = fixture()
  const site = 'organizations/org/sites/site'
  const form = {
    template: '<form><input name="attendee" required></form>',
  }
  form.eventRegistrationForm = { version: 1, source: eventFormSource(form), fields: [{ id: 'attendee', name: 'attendee', label: 'Attendee', type: 'text', required: true }] }
  const definition = { post: true, postType: { enabled: true, event: true }, postContent: [form] }
  docs.set(`${site}/published_posts/typed`, { ...eventPost('free'), type: 'custom-community', postTypeId: 'community' })
  docs.set(`${site}/pages/community`, definition)
  await assert.rejects(context.exports.beginEvent('org', registration('typed')), { code: 'failed-precondition' })
  docs.set(`${site}/published/community`, definition)
  await assert.rejects(context.exports.beginEvent('org', registration('typed')), { code: 'invalid-argument', message: 'Please complete Attendee.' })
  const request = { ...registration('typed'), answers: { attendee: 'Demo attendee', old: 'Ignore' } }
  const { registrationId } = await context.exports.beginEvent('org', request)
  const saved = docs.get(`${site}/lead-actions/event-registration-${registrationId}`)
  assert.deepEqual(Array.from(saved.data.fields, field => field.id), ['attendee'])
  docs.set(`${site}/published/community`, { ...definition, postContent: [form, form] })
  await assert.rejects(context.exports.beginEvent('org', request), { code: 'failed-precondition' })
})

test('paid registration stays private until a matching paid webhook and is fulfilled only once', async () => {
  const { context, docs, eventMail, checkout, add, hook, call, effects } = fixture()
  await add(acctA)
  const { prices } = await call('getEventRegistrationStripeOptions', { siteId: 'site', connectionId: 'one' })
  assert.equal(prices[0].id, 'price_ticket')
  await assert.rejects(context.exports.beginEvent('org', { ...registration('paid'), returnUrl: 'https://evil.example/events' }), { code: 'invalid-argument' })
  const result = await context.exports.beginEvent('org', registration('paid'))
  const path = `organizations/org/sites/site/lead-actions/event-registration-${result.registrationId}`
  const privatePath = `cms-private-event-registration/org/sites/site/attempts/${result.registrationId}`
  assert.equal(result.status, 'checkout')
  assert.equal(docs.has(path), false)
  assert.equal(docs.get(privatePath).fields.length, 2)
  assert.equal(eventMail.length, 0)
  const sessionInfo = checkout[0].payload
  assert.doesNotMatch(JSON.stringify(sessionInfo.metadata), /Attendee|attendee@example.com/)
  assert.doesNotMatch(sessionInfo.success_url, /evil/)
  assert.equal(checkout[0].options.idempotencyKey, `cms-event-${result.registrationId}`)
  await context.exports.beginEvent('org', registration('paid'))
  assert.equal(checkout.length, 1)
  const args = {
    query: { orgId: 'org', connectionId: 'one' },
    metadata: sessionInfo.metadata,
    session: { id: 'cs_paid', client_reference_id: result.registrationId, mode: 'payment', amount_total: 2500, currency: 'usd' },
    secret: acctA.secret,
  }
  await hook({ ...args, paymentStatus: 'unpaid' })
  await hook({ ...args, session: { ...args.session, amount_total: 10 } })
  assert.equal(docs.has(path), false)
  await hook({ ...args, type: 'checkout.session.async_payment_succeeded' })
  await hook(args)
  assert.equal(docs.get(path).data.paymentStatus, 'paid')
  assert.equal(docs.get(path).data.fields.length, 2)
  assert.equal(docs.get(privatePath).fields.length, 0)
  assert.equal(eventMail.length, 1)
  assert.equal(effects.length, 0, 'never grants site membership')
})

test('expired checkout removes pending answers without creating an inbox submission', async () => {
  const { context, docs, add, hook, checkout } = fixture()
  await add(acctA)
  const result = await context.exports.beginEvent('org', registration('paid', '000000000009'))
  await hook({
    query: { orgId: 'org', connectionId: 'one' },
    type: 'checkout.session.expired',
    metadata: checkout[0].payload.metadata,
    session: { id: 'cs_paid', client_reference_id: result.registrationId, mode: 'payment' },
    secret: acctA.secret,
  })
  const attempt = docs.get(`cms-private-event-registration/org/sites/site/attempts/${result.registrationId}`)
  assert.equal(attempt.status, 'expired')
  assert.equal(attempt.fields.length, 0)
  assert.equal(docs.has(`organizations/org/sites/site/lead-actions/event-registration-${result.registrationId}`), false)
})
