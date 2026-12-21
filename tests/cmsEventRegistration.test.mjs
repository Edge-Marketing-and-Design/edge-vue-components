import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { eventRegistrationDefaults, eventRegistrationProblem, registrationFieldProblem, registrationStarterFields, ticketAmountMinor } from '../lib/cmsEventRegistration.mjs'
import { postEntryDetailsIssues } from '../lib/cmsPostEntryDetails.mjs'
import { friendlyInboxLabel, groupInbox, inboxSource, selectInboxFolder, summarizeInboxSubmission } from '../lib/cmsInbox.mjs'

test('inbox uses stable IDs and separates existing forms from each event', () => {
  const a = { action: 'Contact Form', data: { pageId: 'contact', blockId: 'one', url: 'https://example.com/contact' } }
  const b = { action: 'Contact Form', readAt: 'read', data: { pageId: 'contact', blockId: 'two', formSource: { name: 'Employment' } } }
  const c = { action: 'Event Registration', data: { eventPostId: 'openHouse', eventTitle: 'Open House' } }
  const legacy = { action: 'Contact Form', data: { url: 'https://old.example.com/jobs/?utm_source=old' } }
  const groups = groupInbox([a, a, b, c, legacy, { action: 'Contact Form' }, { action: 'Page View' }], { contact: { title: 'Contact Us' } }, {})
  assert.equal(groups.length, 5)
  assert.deepEqual(groups.map(row => [row.label, row.kind, row.total, row.unread]), [
    ['Contact Us', 'form', 2, 2],
    ['Employment', 'form', 1, 0],
    ['Jobs', 'form', 1, 1],
    ['Open House', 'event', 1, 1],
    ['Unknown form', 'form', 1, 1],
  ])
  assert.equal(inboxSource(a, { contact: { title: 'Inquiries' } }).key, inboxSource(a).key)
  assert.equal(inboxSource(legacy).key, inboxSource({ action: 'Contact Form', data: { url: '/jobs' } }).key)
})

test('inbox keeps a valid folder selected and never falls back to a combined view', () => {
  const event = { key: 'event:openHouse', kind: 'event' }
  const form = { key: 'contact', kind: 'form' }
  const unknown = { key: 'unknown-form', kind: 'form' }
  const folders = [event, form, unknown]
  assert.equal(selectInboxFolder(folders, '').key, 'contact')
  assert.equal(selectInboxFolder(folders, event.key), event)
  assert.equal(selectInboxFolder([event, unknown], 'deleted'), event)
  assert.equal(selectInboxFolder([unknown], ''), unknown)
  assert.equal(selectInboxFolder([], ''), null)
})

test('legacy external links remain valid and paid publish checks require a price and connection', () => {
  assert.equal(eventRegistrationDefaults(null, 'https://events.example.com').mode, 'external')
  const fields = [{ id: 'email', label: 'Email address', type: 'email', required: true }]
  const post = { type: 'event', eventRegistration: { mode: 'paid', fields, connectionId: 'default' } }
  assert.match(eventRegistrationProblem(post), /price/)
  post.eventRegistration.priceId = 'price_ticket'
  assert.match(eventRegistrationProblem(post), /price/)
  post.eventRegistration.amount = '25.00'
  assert.match(eventRegistrationProblem(post), /ticket limit/)
  post.eventRegistration.maxTickets = 100
  assert.equal(eventRegistrationProblem(post), '')
  assert.match(eventRegistrationProblem({ ...post, restrictionRuleId: 'members-only' }), /restricted/)
  post.eventRegistration.fields.push(fields[0])
  assert.match(eventRegistrationProblem(post), /unique/)
})

test('single price is the default and tiered pricing validates distinct named limits', () => {
  assert.equal(eventRegistrationDefaults(null).pricingMode, 'single')
  const tier = { id: 'student', label: 'Student', amount: '15.50', maxTickets: 10 }
  const post = { type: 'event', eventRegistration: { mode: 'paid', connectionId: 'one', pricingMode: 'tiered', fields: registrationStarterFields(), tiers: [tier] } }
  assert.equal(eventRegistrationProblem(post), '')
  post.eventRegistration.tiers.push({ ...tier, id: 'general' })
  assert.match(eventRegistrationProblem(post), /unique name/)
  post.eventRegistration.tiers[1].label = 'General'
  post.eventRegistration.tiers[1].maxTickets = 0
  assert.match(eventRegistrationProblem(post), /limit/)
  Object.assign(post.eventRegistration.tiers[1], { amount: '0', maxTickets: 5 })
  assert.equal(eventRegistrationProblem(post), '', 'a free tier is allowed')
  for (const amount of ['', '0.25']) {
    post.eventRegistration.tiers[1].amount = amount
    assert.match(eventRegistrationProblem(post), /0 for a free tier/)
  }
  Object.assign(post.eventRegistration, { pricingMode: 'single', amount: '0', maxTickets: 5 })
  assert.match(eventRegistrationProblem(post), /price per ticket/)
})

test('event ticket amounts convert exactly without accepting malformed prices or currencies', () => {
  assert.equal(ticketAmountMinor('19.99', 'usd'), 1999)
  assert.equal(ticketAmountMinor('25', 'cad'), 2500)
  assert.equal(ticketAmountMinor('.30', 'gbp'), 30)
  for (const amount of ['', '0', '0.49', '-1', '2.999', '1e2', '100000', '$25']) {
    assert.equal(ticketAmountMinor(amount, 'usd'), null)
  }
  assert.equal(ticketAmountMinor('25', 'xyz'), null)
})

test('events sharing a post type can require different questions', () => {
  const event = { postTypeId: 'events', event: {} }
  const dinner = { ...event, eventRegistration: { mode: 'free', fields: registrationStarterFields(), maxTickets: 40 } }
  const workshop = { ...event, eventRegistration: { mode: 'free', fields: registrationStarterFields(), maxTickets: 12 } }
  dinner.eventRegistration.fields.push({ id: 'meal', label: 'Meal preference', type: 'select', options: ['Vegetarian', 'Other'] })
  assert.equal(eventRegistrationProblem(dinner), '')
  assert.equal(eventRegistrationProblem(workshop), '')
  assert.equal(workshop.eventRegistration.fields[0].scope, 'order')
  assert.deepEqual(workshop.eventRegistration.fields.map(field => field.id), ['name', 'email'])
  assert.match(eventRegistrationProblem({ ...event, eventRegistration: { mode: 'free' } }), /Add 1–20 fields/)
})

test('free events require a whole-number capacity and no Stripe account or price', () => {
  const event = { type: 'event', eventRegistration: { mode: 'free', fields: registrationStarterFields() } }
  for (const maxTickets of [undefined, null, 0, -1, 1.5, '10', 100001]) {
    event.eventRegistration.maxTickets = maxTickets
    assert.match(eventRegistrationProblem(event), /total ticket limit/)
  }
  event.eventRegistration.maxTickets = 1
  assert.equal(eventRegistrationProblem(event), '')
})

test('dropdown fields require usable unique choices and starter fields are independent', () => {
  const select = { type: 'select', label: 'Session', options: ['Morning', 'Afternoon'] }
  assert.equal(registrationFieldProblem(select), '')
  assert.match(registrationFieldProblem({ ...select, options: [] }), /unique choices/)
  assert.match(registrationFieldProblem({ ...select, options: ['Morning', ' Morning '] }), /unique choices/)
  assert.notEqual(registrationStarterFields()[0], registrationStarterFields()[0])
  assert.equal(registrationFieldProblem({ ...select, scope: 'attendee' }), '')
  assert.match(registrationFieldProblem({ ...select, scope: 'unknown' }), /per order or per attendee/)
})

test('inbox prettifies route-like names and picks useful answers without leaking route metadata', () => {
  assert.equal(friendlyInboxLabel('contact-us'), 'Contact Us')
  assert.equal(friendlyInboxLabel('social-media/management'), 'Social Media / Management')
  assert.equal(friendlyInboxLabel('Intake FAQ'), 'Intake FAQ')
  assert.deepEqual(summarizeInboxSubmission([
    { key: 'first_name', value: 'Demo' },
    { key: 'last-name', value: 'Attendee' },
    { key: 'email_address', value: 'attendee@example.com' },
    { key: 'url', value: '/events/' },
    { key: 'diet', label: 'Dietary requirements', value: 'Vegetarian' },
    { key: 'attend_friday', label: 'Attend Friday', value: true },
  ]), {
    sender: 'Demo Attendee',
    preview: [
      { label: 'email_address', value: 'attendee@example.com' },
      { label: 'Dietary requirements', value: 'Vegetarian' },
      { label: 'Attend Friday', value: 'Yes' },
    ],
  })
  assert.equal(summarizeInboxSubmission([{ key: 'email', value: 'other@example.com' }]).sender, 'other@example.com')
})

for (const component of ['postEditorPanels', 'postEventFields', 'postEventSettings', 'eventRegistrationFields', 'posts', 'typedPosts', 'site']) {
  test(`${component} compiles with the registration and inbox controls`, () => {
    const filename = new URL(`../components/cms/${component}.vue`, import.meta.url)
    const { descriptor, errors } = parse(readFileSync(filename, 'utf8'), { filename: filename.pathname })
    assert.deepEqual(errors, [])
    const options = { id: `registration-${component}` }
    const script = compileScript(descriptor, options)
    const template = compileTemplate({ ...options, filename: filename.pathname, source: descriptor.template.content, compilerOptions: { bindingMetadata: script.bindings } })
    assert.deepEqual(template.errors, [])
  })
}

test('site navigation exposes post-type tabs but not a generic or legacy posts list', () => {
  const site = readFileSync(new URL('../components/cms/site.vue', import.meta.url), 'utf8')
  assert.match(site, /v-if="canViewPostsTab && customPostTypes\.length"/)
  assert.match(site, /v-for="type in customPostTypes"/)
  assert.doesNotMatch(site, /Legacy posts|setViewMode\('posts'\)|<edge-cms-posts\s+mode="list"/)
})

test('entry details require a title and a valid unique slug, but not preview text', () => {
  assert.deepEqual(postEntryDetailsIssues({ title: '   ', name: '' }), { title: 'Enter a title.', name: 'Enter a URL slug.' })
  const post = { docId: 'one', title: 'QA Entry', name: 'qa-entry' }
  assert.deepEqual(postEntryDetailsIssues(post, [post]), {})
  assert.match(postEntryDetailsIssues(post, [{ ...post, docId: 'two' }]).name, /already used/)
  assert.match(postEntryDetailsIssues({ ...post, name: 'not a slug' }).name, /URL slug/)
  assert.match(postEntryDetailsIssues({ ...post, blurb: 'x'.repeat(251) }).blurb, /250/)
})
