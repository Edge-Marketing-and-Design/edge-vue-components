import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../functions/cms.js', import.meta.url), 'utf8')
const slice = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
const requireFunction = createRequire(new URL('../../functions/package.json', import.meta.url))
const stripeSdk = requireFunction('stripe')('sk_test_no_network')
const acctA = { key: 'sk_test_first', secret: 'whsec_first', id: 'one', mode: 'test', publishable: 'pk_test_first' }
const acctB = { key: 'sk_live_second', secret: 'whsec_second', id: 'two', mode: 'live', publishable: 'pk_live_second' }
const liveA = { publishableKey: 'pk_live_first', secretKey: 'sk_live_first', webhookSecret: 'whsec_firstlive' }
const eventFields = [
  { id: 'name', label: 'Name', type: 'text', required: true },
  { id: 'email', label: 'Email', type: 'email', required: true },
]
const eventPost = mode => ({
  title: 'Community event',
  type: 'event',
  event: { status: 'scheduled', endAtUtc: '2099-12-31T23:00:00Z' },
  eventRegistration: { mode, fields: eventFields, connectionId: 'one', currency: 'usd', amount: '25.00', maxTickets: 100 },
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
      const current = field.split('.').reduce((row, key) => row?.[key], value)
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
  let transactionQueue = Promise.resolve()
  const db = {
    collection,
    runTransaction(callback) {
      const result = transactionQueue.then(async () => {
        const pending = []
        const value = await callback({ get: target => target.get(), set: (...args) => pending.push(args) })
        await Promise.all(pending.map(([target, ...args]) => target.set(...args)))
        return value
      })
      transactionQueue = result.catch(() => {})
      return result
    },
  }
  const clock = { offset: 0 }
  class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [Date.now() + clock.offset]))
    }

    static now() {
      return Date.now() + clock.offset
    }
  }
  const effects = []
  const eventMail = []
  const checkout = []
  const sessions = new Map()
  const context = {
    CLOUDFLARE_PAGES_PROJECT: 'demo-front',
    loadCmsOperations: () => import('../functions/helpers/cmsOperations.mjs'),
    ...crypto,
    ...requireFunction('./helpers/paymentReceipt'),
    Buffer,
    process: { env: { CMS_PAYMENT_INTEGRATIONS_KEY: 'a'.repeat(64), CMS_EVENT_REGISTRATION_INTAKE_KEY: 'b'.repeat(64) } },
    Date: FakeDate,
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
        this.accounts = { retrieve: async () => ({ id: ({ [acctB.key]: 'acct_second', [liveA.secretKey]: 'acct_firstlive', sk_test_other: 'acct_other' })[key] || 'acct_first' }) }
        this.webhooks = stripeSdk.webhooks
        this.checkout = {
          sessions: {
            create: async (payload) => {
              const id = `cs_event_${checkout.length + 1}`
              checkout.push({ id, payload })
              const session = { id, key, status: 'open', payment_status: 'unpaid', client_secret: `${id}_secret`, return_url: payload.return_url, amount_total: payload.line_items.reduce((sum, item) => sum + item.price_data.unit_amount * item.quantity, 0), currency: payload.line_items[0].price_data.currency }
              sessions.set(id, session)
              return session
            },
            retrieve: async id => ({ ...sessions.get(id) }),
            expire: async (id) => {
              if (sessions.get(id).status !== 'open')
                throw new Error('Session is not open')
              sessions.get(id).status = 'expired'
            },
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
    'exports.resolve = getStripeConfigForSite; exports.lock = lockRestrictedStripeConnection; exports.order = handleEventOrderRequest',
  ].join('\n'), context)
  const call = (name, data, uid = 'admin') => context.exports[name]({ auth: { uid }, data: { orgId: 'org', uid, ...data } })
  const add = (account, extras = {}) => call('saveOrgStripeConnection', {
    label: account.id,
    newConnectionId: account.id,
    sandbox: account.mode === 'test',
    [account.mode]: { publishableKey: account.publishable, secretKey: account.key, webhookSecret: account.secret },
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
  const order = (operation, data) => context.exports.order('org', { operation, siteId: 'site', ...data })
  const start = (postId, tickets, suffix = '000000000001') => order('create', {
    postId, tickets, requestId: `d5d96bcb-47cd-43c3-86e1-${suffix}`, eventUrl: 'https://registration.example.com/events/community?redirect=https://evil.example',
  })
  // Sends the signed webhook for a session, as Stripe would.
  const stripeEvent = (index, { secret = acctA.secret, livemode = false, type, ...session } = {}) => {
    const { id, payload } = checkout[index]
    Object.assign(sessions.get(id), session)
    return hook({
      query: { orgId: 'org', connectionId: 'one' }, secret, livemode, type, metadata: payload.metadata, paymentStatus: session.payment_status,
      session: { id, mode: 'payment', client_reference_id: payload.client_reference_id, ...sessions.get(id) },
    })
  }
  const inbox = id => docs.get(`organizations/org/sites/site/lead-actions/event-registration-${id}`)?.data
  const stored = path => docs.get(`cms-private-event-registration/org/sites/site/${path}`)
  return { docs, context, effects, call, add, hook, eventMail, checkout, sessions, clock, order, start, stripeEvent, inbox, stored }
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
    connectionId: 'two', label: 'Replacement', live: liveA,
  }), { code: 'failed-precondition' })
})

test('a site selects one org account; a checkout reservation or legacy payment history blocks any switch', async () => {
  const { context, call, add } = fixture()
  await add(acctA)
  await add(acctB)
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' }, 'siteadmin')
  assert.equal((await context.exports.resolve('org', 'site')).secretKey, acctA.key)
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'two' })
  await assert.rejects(context.exports.lock('org', 'site', { connectionId: 'one', mode: 'test' }), { code: 'failed-precondition' })
  await context.exports.lock('org', 'site', { connectionId: 'two', mode: 'live' })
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

test('each connection stores live and sandbox keys; the switch needs keys for the mode it turns on', async () => {
  const { docs, context, call, add } = fixture()
  await assert.rejects(call('saveOrgStripeConnection', { label: 'Empty', newConnectionId: 'none' }), { code: 'failed-precondition' })
  await assert.rejects(call('saveOrgStripeConnection', { label: 'Wrong slot', newConnectionId: 'none', live: { publishableKey: 'pk_live_first', secretKey: acctA.key, webhookSecret: acctA.secret } }), { code: 'invalid-argument' })
  await assert.rejects(call('saveOrgStripeConnection', { label: 'No secret', newConnectionId: 'none', sandbox: true, test: { secretKey: acctA.key } }), { code: 'invalid-argument' })
  assert.equal(docs.has('cms-private-stripe/org/connections/none'), false)
  await add(acctA)
  await assert.rejects(call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: false }), { code: 'failed-precondition' })
  await call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: false, live: liveA })
  const [row] = (await call('listOrgStripeConnections', {})).connections
  assert.equal(row.mode, 'live')
  assert.equal(row.liveAccountId, 'acct_firstlive')
  assert.equal(row.sandboxAccountId, 'acct_first')
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' })
  assert.equal((await context.exports.resolve('org', 'site')).secretKey, liveA.secretKey)
  await call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: true })
  assert.equal((await context.exports.resolve('org', 'site')).secretKey, acctA.key)
  await assert.rejects(call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: true, test: { secretKey: 'sk_test_other' } }), { code: 'invalid-argument' })
  await call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: true, test: { publishableKey: 'pk_test_other', secretKey: 'sk_test_other', webhookSecret: 'whsec_other' } })
  assert.equal((await context.exports.resolve('org', 'site')).webhookSecret, 'whsec_other')
})

test('a site with started memberships keeps its mode when the account switches', async () => {
  const { context, call, add, hook, effects } = fixture()
  await add(acctA, { live: liveA, sandbox: false })
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' })
  await context.exports.lock('org', 'site', { connectionId: 'one', mode: 'live' })
  await call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: true })
  assert.equal((await context.exports.resolve('org', 'site')).secretKey, liveA.secretKey)
  assert.equal((await call('getRestrictedStripeConnection', { siteId: 'site' })).lockedMode, 'live')
  const args = {
    query: { orgId: 'org', connectionId: 'one' },
    metadata: { orgId: 'org', siteId: 'site', audienceUserId: 'free', ruleId: 'plan', paymentConnectionId: 'one' },
  }
  assert.equal((await hook({ ...args, secret: acctA.secret })).body.ignored, true)
  assert.equal(effects.length, 0)
  await hook({ ...args, secret: liveA.webhookSecret, livemode: true })
  assert.equal(effects.length, 1)
})

const paidComplete = { status: 'complete', payment_status: 'paid' }
const buyer = { name: 'Demo Buyer', email: 'buyer@example.com' }
const attendeeFields = [
  ...eventFields.map(field => ({ ...field, scope: 'order' })),
  { id: 'badge', label: 'Badge name', type: 'text', scope: 'attendee', required: true },
]
const tiers = [
  { id: 'basic', label: 'Basic', amount: '0', maxTickets: 5 },
  { id: 'general', label: 'General', amount: '25.00', maxTickets: 2 },
  { id: 'vip', label: 'VIP', amount: '40.19', maxTickets: 2 },
]
const setEvent = (docs, patch) => docs.set('organizations/org/sites/site/published_posts/paid', {
  ...eventPost('paid'), eventRegistration: { ...eventPost('paid').eventRegistration, ...patch },
})

test('free registration saves the contact step, confirms once, and needs the order secret', async () => {
  const { docs, order, start, inbox, eventMail } = fixture()
  const draft = await start('free', [{ quantity: 1 }])
  assert.deepEqual([...draft.steps], ['contact', 'confirmation'])
  assert.ok(Number.isFinite(draft.holdExpiresAt))
  assert.equal(draft.eventUrl, 'https://registration.example.com/events/community')
  const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
  await assert.rejects(order('read', { orderId: draft.orderId }), { code: 'not-found' })
  await assert.rejects(order('read', { ...key, orderSecret: 'f'.repeat(64) }), { code: 'not-found' })
  await assert.rejects(order('complete', key), { code: 'failed-precondition' })
  await assert.rejects(order('saveContact', { ...key, answers: { name: 'No email' } }), { code: 'invalid-argument', message: 'Please complete Email.' })
  await order('saveContact', { ...key, answers: { ...buyer, recipientUserId: 'injected' } })
  const resumed = await order('read', key)
  assert.equal(resumed.answers.email, buyer.email)
  assert.equal(resumed.answers.recipientUserId, undefined)
  assert.equal(resumed.orderSecret, undefined)
  assert.equal((await order('complete', key)).status, 'confirmed')
  assert.equal((await order('complete', key)).status, 'confirmed')
  assert.equal(inbox(draft.orderId).fields.length, 2)
  assert.equal(inbox(draft.orderId).paymentStatus, 'not_required')
  assert.equal(eventMail.length, 1)
  assert.equal(eventMail[0].to[0], 'team@example.com')
  assert.equal((await order('read', key)).answers, null, 'answers leave the private order')
  await assert.rejects(order('create', { postId: 'draft', tickets: [{ quantity: 1 }], requestId: '00000000-0000-0000-0000-000000000001' }), { code: 'not-found' })
  docs.get('organizations/org/sites/site/published_posts/free').event.endAtUtc = '2001-01-01T00:00:00Z'
  await assert.rejects(start('free', [{ quantity: 1 }], '000000000002'), { code: 'failed-precondition' })
})

test('free ticket capacity includes active holds and confirmed orders, and cancellation releases a hold', async () => {
  const { docs, order, start, inbox, checkout, stored } = fixture()
  const config = docs.get('organizations/org/sites/site/published_posts/free').eventRegistration
  delete config.maxTickets
  await assert.rejects(start('free', [{ quantity: 1 }]), { code: 'failed-precondition', message: 'Set a total ticket limit from 1 to 100,000.' })
  Object.assign(config, { maxTickets: 2, connectionId: '', amount: '' })
  const first = await start('free', [{ quantity: 2 }])
  await assert.rejects(start('free', [{ quantity: 1 }], '000000000002'), { code: 'resource-exhausted' })
  const key = draft => ({ orderId: draft.orderId, orderSecret: draft.orderSecret })
  await order('cancel', key(first))
  const next = await start('free', [{ quantity: 2 }], '000000000002')
  await order('saveContact', { ...key(next), answers: buyer })
  await order('complete', key(next))
  await order('complete', key(next))
  assert.equal(inbox(next.orderId).quantity, 2)
  assert.equal(stored('inventory/free').counts.single, 2)
  assert.equal(Object.keys(stored('inventory/free').holds).length, 0)
  await assert.rejects(start('free', [{ quantity: 1 }], '000000000003'), { code: 'resource-exhausted' })
  assert.equal(checkout.length, 0)
})

test('registration never reads fields from a block and only starts on a published domain', async () => {
  const { docs, add, order, start } = fixture()
  await add(acctA)
  const site = 'organizations/org/sites/site'
  const form = { eventRegistrationForm: { version: 1, fields: [{ id: 'attendee', label: 'Attendee', type: 'text', required: true }] } }
  docs.set(`${site}/published/community`, { post: true, postType: { enabled: true, event: true }, postContent: [form] })
  for (const mode of ['free', 'paid']) {
    const post = { ...eventPost(mode), type: 'custom-community', postTypeId: 'community' }
    docs.set(`${site}/published_posts/typed`, { ...post, eventRegistration: { ...post.eventRegistration, fields: [] } })
    await assert.rejects(start('typed', [{ quantity: 1 }]), { code: 'failed-precondition', message: 'Registration needs 1–20 configured fields.' })
  }
  await assert.rejects(order('create', { postId: 'paid', tickets: [{ quantity: 1 }], requestId: '00000000-0000-0000-0000-000000000001', eventUrl: 'https://evil.example/events' }), { code: 'invalid-argument' })
  await assert.rejects(order('create', { postId: 'paid', tickets: [{ quantity: 1 }], requestId: '00000000-0000-0000-0000-000000000001', eventUrl: 'http://localhost:3000/events' }), { code: 'invalid-argument' })
  await assert.rejects(order('constructor', {}), { code: 'invalid-argument' })
})

test('a mixed order walks each step, charges Hub prices, and reaches the Inbox only after payment', async () => {
  const { docs, add, order, start, stripeEvent, checkout, inbox, stored, eventMail, effects } = fixture()
  await add(acctA, { live: liveA, sandbox: false })
  setEvent(docs, { pricingMode: 'tiered', fields: attendeeFields, tiers })
  for (const tickets of [[], [{ quantity: 1 }], [{ tierId: 'made-up', quantity: 1 }], [{ tierId: 'vip', quantity: 1 }, { tierId: 'vip', quantity: 1 }], [{ tierId: 'basic', quantity: 21 }], [{ tierId: 'vip', quantity: 1.5 }]])
    await assert.rejects(start('paid', tickets), { code: 'invalid-argument' })
  const draft = await start('paid', [{ tierId: 'vip', quantity: 1, amount: 1 }, { tierId: 'general', quantity: 2 }, { tierId: 'basic', quantity: 0 }])
  assert.deepEqual([...draft.steps], ['attendees', 'payment', 'confirmation'])
  assert.deepEqual(Array.from(draft.tickets, ticket => [ticket.tierId, ticket.quantity]), [['general', 2], ['vip', 1]])
  assert.equal(draft.amount, 9019)
  const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
  await assert.rejects(order('startPayment', key), { code: 'failed-precondition' })
  await assert.rejects(order('saveAttendees', { ...key, attendees: [{ badge: 'One' }] }), { code: 'invalid-argument' })
  await assert.rejects(order('saveAttendees', { ...key, attendees: [{ badge: 'One' }, {}, { badge: 'Three' }] }), { message: 'Attendee 2: Please complete Badge name.' })
  assert.equal((await order('saveAttendees', { ...key, attendees: [{ badge: 'One' }, { badge: 'Two' }, { badge: 'Three' }] })).nextStep, 'payment')
  await order('saveContact', { ...key, answers: buyer })
  await assert.rejects(order('complete', key), { code: 'failed-precondition' })
  const payment = await order('startPayment', key)
  assert.equal(payment.clientSecret, 'cs_event_1_secret')
  assert.equal(payment.publishableKey, 'pk_live_first')
  assert.ok(payment.holdExpiresAt - Date.now() > 30 * 60 * 1000)
  const { payload } = checkout[0]
  assert.equal(payload.ui_mode, 'embedded')
  assert.deepEqual(payload.line_items.map(item => [item.price_data.unit_amount, item.quantity]), [[2500, 2], [4019, 1]])
  assert.equal(payload.return_url, `https://registration.example.com/events/community/registration/${draft.orderId}/confirmation/`)
  assert.equal(payment.returnUrl, payload.return_url)
  assert.equal(payload.customer_email, buyer.email)
  assert.ok(payload.expires_at * 1000 - Date.now() > 30 * 60 * 1000)
  assert.doesNotMatch(JSON.stringify(payload.metadata), /buyer@|Demo Buyer/)
  const resumed = await order('startPayment', key)
  assert.equal(resumed.clientSecret, 'cs_event_1_secret', 'a refresh reuses the checkout')
  assert.equal(resumed.returnUrl, payload.return_url)
  assert.equal(checkout.length, 1)
  const live = { secret: liveA.webhookSecret, livemode: true }
  await stripeEvent(0, { ...live, ...paidComplete, amount_total: 10 })
  assert.equal(inbox(draft.orderId), undefined)
  await stripeEvent(0, { ...live, ...paidComplete, amount_total: 9019 })
  await stripeEvent(0, { ...live, ...paidComplete })
  const saved = inbox(draft.orderId)
  assert.equal(saved.paymentStatus, 'paid')
  assert.equal(saved.sandbox, undefined)
  assert.deepEqual(Array.from(saved.tickets, ticket => [ticket.label, ticket.quantity]), [['General', 2], ['VIP', 1]])
  assert.deepEqual(Array.from(saved.attendees, attendee => [attendee.ticketLabel, attendee.fields[0].value]), [['General', 'One'], ['General', 'Two'], ['VIP', 'Three']])
  assert.equal(stored('inventory/paid').counts.general, 2)
  assert.equal(Object.keys(stored('inventory/paid').holds).length, 0)
  assert.equal(stored(`event-orders/${draft.orderId}`).attendees.length, 0)
  assert.equal(eventMail.length, 1)
  const receipts = [...docs.entries()].filter(([key]) => key.startsWith('cms-private-payment-receipts/'))
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0][1].recipient, buyer.email)
  assert.equal(receipts[0][1].amount, 9019)
  assert.match(receipts[0][1].description, /2 × General, 1 × VIP/)
  assert.equal(effects.length, 0, 'never grants site membership')
  await assert.rejects(start('paid', [{ tierId: 'general', quantity: 1 }], '000000000002'), { code: 'resource-exhausted', message: 'General is sold out.' })
})

const previewFixture = async () => {
  const f = fixture()
  await f.add(acctA, { live: liveA })
  f.docs.set('organizations/org/published-site-settings/site', {
    menus: { 'Site Root': [{ item: { workshops: [{ item: 'sessions', name: 'field-sessions' }] } }] },
  })
  f.docs.set('organizations/org/sites/site/published/sessions', { post: true, postType: { enabled: true, event: true } })
  Object.assign(f.docs.get('organizations/org/sites/site/published_posts/paid'), { postTypeId: 'sessions', name: 'woodland' })
  const scope = { preview: true, postId: 'paid', eventUrl: 'https://demo-front.pages.dev/workshops/field-sessions/woodland/' }
  const create = { ...scope, requestId: '00000000-0000-0000-0000-000000000001', tickets: [{ quantity: 2 }] }
  return { ...f, scope, create }
}

test('hosted preview needs no custom domain and settles only sandbox inventory', async () => {
  const { scope, create, docs, order, checkout, stored, stripeEvent, inbox } = await previewFixture()
  const count = docs.size
  assert.equal(JSON.stringify(await order('previewEligibility', scope)), '{"eligible":true}')
  assert.equal(docs.size, count)
  const { orderId, orderSecret } = await order('create', create)
  const key = { ...scope, orderId, orderSecret }
  await assert.rejects(order('read', { orderId, orderSecret }), { code: 'not-found' })
  await assert.rejects(order('read', { ...key, postId: 'free' }), { code: 'not-found' })
  await order('saveContact', { ...key, answers: buyer })
  const payment = await order('startPayment', key)
  assert.equal(payment.sandbox, true)
  assert.equal(payment.publishableKey, acctA.publishable)
  assert.equal(payment.returnUrl, scope.eventUrl + 'registration/' + orderId + '/confirmation/')
  assert.equal(checkout[0].payload.return_url, payment.returnUrl)
  await stripeEvent(0, paidComplete)
  assert.equal(inbox(orderId).sandbox, true)
  assert.equal(stored('sandbox-inventory/paid').counts.single, 2)
  assert.equal(stored('inventory/paid'), undefined)
})

test('preview rejects unrelated hosts, paths, sites, free events and live connections before holding tickets', async () => {
  const { scope, create, order, docs, call, checkout } = await previewFixture()
  const count = docs.size
  for (const change of [
    { eventUrl: scope.eventUrl.replace('demo-front', 'other') },
    { eventUrl: scope.eventUrl.replace('workshops/', '') },
    { eventUrl: scope.eventUrl + '?redirect=elsewhere' },
    { siteId: 'empty' }, { postId: 'free' },
  ]) {
    assert.equal((await order('previewEligibility', { ...scope, ...change })).eligible, false)
    await assert.rejects(order('create', { ...create, ...change }))
  }
  await assert.rejects(order('create', { ...create, preview: false }))
  assert.equal(docs.size, count)
  await call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: false })
  assert.equal((await order('previewEligibility', scope)).eligible, false)
  await assert.rejects(order('create', create), { code: 'failed-precondition' })
  assert.equal(checkout.length, 0)
  assert.equal([...docs.keys()].some(path => path.includes('event-orders/') || path.includes('inventory/')), false)
})

test('preview requests cannot cross over to normal orders or follow a changed Stripe connection', async () => {
  const { scope, create, order, docs, checkout, add } = await previewFixture()
  docs.get('organizations/org/published-site-settings/site').domains = ['registration.example.com']
  const normal = { ...create, preview: false, eventUrl: 'https://registration.example.com/workshops/field-sessions/woodland/' }
  const original = await order('create', normal)
  await assert.rejects(order('create', create), { code: 'failed-precondition' })
  await assert.rejects(order('startPayment', { ...scope, orderId: original.orderId, orderSecret: original.orderSecret }), { code: 'not-found' })
  const draft = await order('create', { ...create, requestId: '00000000-0000-0000-0000-000000000002' })
  const key = { ...scope, orderId: draft.orderId, orderSecret: draft.orderSecret }
  await order('saveContact', { ...key, answers: buyer })
  await add({ ...acctA, id: 'another', key: 'sk_test_other', publishable: 'pk_test_other', secret: 'whsec_other' })
  docs.get('organizations/org/sites/site/published_posts/paid').eventRegistration.connectionId = 'another'
  await assert.rejects(order('startPayment', key), { code: 'failed-precondition' })
  assert.equal(checkout.length, 0)
})

test('switching to live blocks both new and resumed preview checkout', async () => {
  const { scope, create, order, call, checkout } = await previewFixture()
  const { orderId, orderSecret } = await order('create', create)
  const key = { ...scope, orderId, orderSecret }
  await order('saveContact', { ...key, answers: buyer })
  const toggle = sandbox => call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox })
  await toggle(false)
  await assert.rejects(order('startPayment', key), { code: 'failed-precondition' })
  assert.equal(checkout.length, 0)
  await toggle(true)
  await order('startPayment', key)
  await toggle(false)
  await assert.rejects(order('startPayment', key), { code: 'failed-precondition' })
  assert.equal(checkout.length, 1)
})

test('checkout preserves a folder-nested event path and refuses a stale top-level return address', async () => {
  const { add, order, sessions, checkout } = fixture()
  await add(acctA)
  const draft = await order('create', {
    postId: 'paid', tickets: [{ quantity: 1 }], requestId: '00000000-0000-0000-0000-000000000001',
    eventUrl: 'https://registration.example.com/conference/events/community/?campaign=example#tickets',
  })
  const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
  await order('saveContact', { ...key, answers: buyer })
  const payment = await order('startPayment', key)
  const expected = `https://registration.example.com/conference/events/community/registration/${draft.orderId}/confirmation/`
  assert.equal(payment.returnUrl, expected)
  assert.equal(checkout[0].payload.return_url, expected)
  sessions.get(checkout[0].id).return_url = `https://registration.example.com/register/${draft.orderId}/confirmation/`
  await assert.rejects(order('startPayment', key), { code: 'failed-precondition', message: /outdated return address/ })
})

test('seats are held for 15 minutes, then go back on sale without any cleanup job', async () => {
  const { docs, add, order, start, clock, stored } = fixture()
  await add(acctA)
  setEvent(docs, { maxTickets: 2 })
  const outcomes = await Promise.allSettled([start('paid', [{ quantity: 2 }]), start('paid', [{ quantity: 2 }], '000000000002')])
  const { value: first } = outcomes.find(result => result.status === 'fulfilled')
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'resource-exhausted')
  const key = { orderId: first.orderId, orderSecret: first.orderSecret }
  clock.offset = 14 * 60 * 1000
  await assert.rejects(start('paid', [{ quantity: 1 }], '000000000003'), { code: 'resource-exhausted' })
  clock.offset = 16 * 60 * 1000
  assert.equal((await order('read', key)).status, 'expired')
  await assert.rejects(order('saveContact', { ...key, answers: buyer }), { code: 'failed-precondition' })
  const next = await start('paid', [{ quantity: 2 }], '000000000004')
  assert.equal(Object.keys(stored('sandbox-inventory/paid').holds).length, 1)
  assert.equal((await order('cancel', { orderId: next.orderId, orderSecret: next.orderSecret })).status, 'expired')
  assert.equal((await start('paid', [{ quantity: 2 }], '000000000005')).status, 'draft')
})

test('the hold extends once for checkout; expiry frees seats and bank payments keep them', async () => {
  const { docs, add, order, start, stripeEvent, clock, stored, inbox } = fixture()
  await add(acctA)
  setEvent(docs, { maxTickets: 1 })
  const begin = async (suffix) => {
    const draft = await start('paid', [{ quantity: 1 }], suffix)
    const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
    await order('saveContact', { ...key, answers: buyer })
    await order('startPayment', key)
    return key
  }
  const first = await begin('000000000001')
  clock.offset = 45 * 60 * 1000
  assert.equal((await order('read', first)).status, 'draft')
  await assert.rejects(start('paid', [{ quantity: 1 }], '000000000002'), { code: 'resource-exhausted' })
  await stripeEvent(0, { type: 'checkout.session.expired', status: 'expired', payment_status: 'unpaid' })
  assert.equal((await order('read', first)).status, 'expired')
  assert.equal(stored(`event-orders/${first.orderId}`).answers, null)
  const second = await begin('000000000003')
  await stripeEvent(1, { status: 'complete', payment_status: 'unpaid' })
  clock.offset = 5 * 24 * 60 * 60 * 1000
  assert.equal((await order('read', second)).status, 'processing')
  assert.equal(inbox(second.orderId), undefined)
  await assert.rejects(start('paid', [{ quantity: 1 }], '000000000004'), { code: 'resource-exhausted' })
  await stripeEvent(1, { type: 'checkout.session.async_payment_failed', status: 'complete', payment_status: 'unpaid' })
  assert.equal((await order('read', second)).status, 'expired')
  assert.equal((await start('paid', [{ quantity: 1 }], '000000000005')).status, 'draft')
})

test('a late paid webhook cannot sell the same seat twice', async () => {
  const { docs, add, order, start, stripeEvent, clock, stored, inbox } = fixture()
  await add(acctA)
  setEvent(docs, { maxTickets: 1 })
  const first = await start('paid', [{ quantity: 1 }])
  const key = { orderId: first.orderId, orderSecret: first.orderSecret }
  await order('saveContact', { ...key, answers: buyer })
  await order('startPayment', key)
  assert.equal(stored(`event-orders/${first.orderId}`).expiresAt, null)
  clock.offset = 2 * 60 * 60 * 1000
  await assert.rejects(start('paid', [{ quantity: 1 }], '000000000002'), { code: 'resource-exhausted' })
  await stripeEvent(0, paidComplete)
  assert.equal(inbox(first.orderId).paymentStatus, 'paid')
  assert.equal(stored('sandbox-inventory/paid').counts.single, 1)
  assert.equal(Object.keys(stored('sandbox-inventory/paid').holds).length, 0)
  assert.ok(stored(`event-orders/${first.orderId}`).expiresAt > 0)
  await assert.rejects(start('paid', [{ quantity: 1 }], '000000000003'), { code: 'resource-exhausted' })
})

test('the confirmation page can confirm directly with Stripe, and a paid order cannot be cancelled', async () => {
  const { add, order, start, sessions, inbox, eventMail, stripeEvent } = fixture()
  await add(acctA)
  const draft = await start('paid', [{ quantity: 1 }])
  const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
  await order('saveContact', { ...key, answers: buyer })
  await order('startPayment', key)
  Object.assign(sessions.get('cs_event_1'), paidComplete)
  assert.equal((await order('cancel', key)).status, 'confirmed')
  assert.equal((await order('read', key)).status, 'confirmed')
  await stripeEvent(0, paidComplete)
  assert.equal(inbox(draft.orderId).paymentStatus, 'paid')
  assert.equal(eventMail.length, 1)
})

test('sandbox orders are marked, use separate ticket counts, and keep their mode', async () => {
  const { docs, call, add, order, start, stripeEvent, checkout, inbox, stored, eventMail } = fixture()
  await add(acctA, { live: liveA })
  setEvent(docs, { pricingMode: 'tiered', tiers })
  const pay = async (suffix) => {
    const draft = await start('paid', [{ tierId: 'basic', quantity: 1 }, { tierId: 'vip', quantity: 1 }], suffix)
    const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
    await order('saveContact', { ...key, answers: buyer })
    return { ...key, payment: await order('startPayment', key) }
  }
  const sandbox = await pay('000000000001')
  await call('saveOrgStripeConnection', { connectionId: 'one', label: 'one', sandbox: false })
  const live = await pay('000000000002')
  assert.equal(sandbox.payment.publishableKey, 'pk_test_first')
  assert.equal(live.payment.publishableKey, 'pk_live_first')
  assert.equal(checkout[0].payload.line_items.length, 1, 'free tickets are not sent to Stripe')
  await stripeEvent(1, { ...paidComplete, secret: acctA.secret })
  assert.equal(inbox(live.orderId), undefined, 'a sandbox payment cannot confirm a live order')
  await stripeEvent(1, { ...paidComplete, secret: liveA.webhookSecret, livemode: true })
  await stripeEvent(0, paidComplete)
  assert.equal(inbox(live.orderId).sandbox, undefined)
  assert.equal(inbox(sandbox.orderId).sandbox, true)
  assert.equal(stored('inventory/paid').counts.vip, 1)
  assert.equal(stored('sandbox-inventory/paid').counts.vip, 1)
  assert.match(eventMail.at(-1).subject, /^\[Sandbox\]/)
})

test('an order of only free tiers skips payment but still uses its ticket limit', async () => {
  const { docs, add, order, start, checkout, inbox, stored } = fixture()
  await add(acctA, { live: liveA, sandbox: false })
  setEvent(docs, { pricingMode: 'tiered', tiers })
  const draft = await start('paid', [{ tierId: 'basic', quantity: 4 }])
  const key = { orderId: draft.orderId, orderSecret: draft.orderSecret }
  assert.deepEqual([...draft.steps], ['contact', 'confirmation'])
  await order('saveContact', { ...key, answers: buyer })
  assert.equal((await order('complete', key)).status, 'confirmed')
  assert.equal(checkout.length, 0)
  assert.equal(inbox(draft.orderId).payment, undefined)
  assert.equal(stored('inventory/paid').counts.basic, 4)
  await assert.rejects(start('paid', [{ tierId: 'basic', quantity: 2 }], '000000000002'), { message: 'Only 1 left for Basic.' })
})

test('live checkout and recurring invoices queue one buyer receipt per payment without changing access on invoices', async () => {
  const { docs, add, call, hook, effects } = fixture()
  await add(acctA, { live: liveA, sandbox: false })
  await call('setRestrictedStripeConnection', { siteId: 'site', connectionId: 'one' })
  const metadata = { orgId: 'org', siteId: 'site', audienceUserId: 'free', ruleId: 'plan', paymentConnectionId: 'one', stripePriceTitle: 'Annual access' }
  const args = { query: { orgId: 'org', connectionId: 'one' }, secret: liveA.webhookSecret, livemode: true }
  const checkout = { id: 'cs_1', amount_total: 1250, currency: 'usd', customer_details: buyer, mode: 'subscription', invoice: 'in_1' }
  const receipts = () => [...docs.entries()].filter(([key]) => key.startsWith('cms-private-payment-receipts/')).map(([, value]) => value)
  await hook({ ...args, metadata, session: checkout, paymentStatus: 'unpaid' })
  assert.equal(receipts().length, 0)
  await hook({ ...args, metadata, session: checkout })
  assert.equal(receipts().length, 1)
  const prior = effects.length
  const invoice = id => hook({ ...args, type: 'invoice.payment_succeeded', session: {
    id, object: 'invoice', status: 'paid', amount_paid: 1250, currency: 'usd', customer_email: buyer.email,
    parent: { subscription_details: { metadata } },
  } })
  await invoice('in_1')
  await invoice('in_2')
  await invoice('in_2')
  assert.equal(effects.length, prior)
  assert.equal(receipts().length, 2)
  assert.equal(receipts()[1].description, 'Annual access')
  assert.equal(receipts()[1].recipient, buyer.email)
  await hook({ ...args, metadata, session: { ...checkout, mode: 'payment', invoice: null, id: 'cs_single' } })
  assert.equal(receipts().length, 3)
})
