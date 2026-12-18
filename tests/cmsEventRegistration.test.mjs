import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { renderTemplateAsync } from '@edgedev/template-engine'
import { eventFormPreviewSelection, eventFormSource, eventRegistrationDefaults, eventRegistrationProblem } from '../lib/cmsEventRegistration.mjs'
import { registrationControlFields } from '../lib/cmsEventFormMarkup.mjs'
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
  assert.equal(eventRegistrationProblem(post), '')
  assert.match(eventRegistrationProblem({ ...post, restrictionRuleId: 'members-only' }), /restricted/)
  post.eventRegistration.fields.push(fields[0])
  assert.match(eventRegistrationProblem(post), /unique/)
})

test('typed events validate against the explicitly designated published form', async () => {
  const post = { postTypeId: 'events', event: {}, eventRegistration: { mode: 'free' } }
  const ordinary = { templateVersion: 2, template: '<form class="cms-form"><input type="email" name="Email address"><button type="submit">Send</button></form>' }
  const block = { ...ordinary, eventRegistrationForm: { version: 1, source: eventFormSource(ordinary), fields: [{ id: 'email-address', name: 'Email address', label: 'Email address', type: 'email', required: true }] } }
  const page = { postContent: [ordinary, block] }
  assert.match(eventRegistrationProblem(post), /Publish a detail layout/)
  assert.match(eventRegistrationProblem(post, { postContent: [ordinary] }), /Publish a detail layout/)
  assert.equal(eventRegistrationProblem(post, page), '')
  const html = await renderTemplateAsync(block.template, block.values, {}, { templateVersion: 2, schema: block.schema })
  assert.match(html, /type="email" name="Email address"/)
  assert.match(eventRegistrationProblem(post, { postContent: [block, block] }), /only one/)
  assert.equal(eventRegistrationProblem(post, { content: [block] }), eventRegistrationProblem(post))

  const legacyFields = [{ id: 'legacy', type: 'text', label: 'Old field' }]
  post.eventRegistration.fields = legacyFields
  assert.equal(eventRegistrationProblem(post), '')
  assert.match(eventRegistrationProblem(post, { postContent: [{ ...block, values: { email: 'changed' } }] }), /form changed/)
  block.eventRegistrationForm.fields = []
  assert.match(eventRegistrationProblem(post, page), /1–20/)
  assert.deepEqual(post.eventRegistration.fields, legacyFields)
})

test('standard form control names map to stable intake IDs and hidden honeypots are ignored', () => {
  const control = (attrs, props = {}) => ({
    tagName: 'INPUT',
    getAttribute: key => attrs[key] ?? null,
    matches: () => false,
    closest: () => null,
    ...props,
  })
  const email = control({ name: 'Email Address', type: 'email', 'data-cms-required': 'true' })
  const honey = control({ name: 'company' }, { closest: () => ({}) })
  assert.deepEqual(registrationControlFields([honey, email]), [{ id: 'email-address', name: 'Email Address', label: 'Email Address', type: 'email', required: true, options: [] }])
  assert.throws(() => registrationControlFields([email, control({ name: 'email_address'.replace('_', '-') })]), /unique/)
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

test('registration preview selects only the marked form and distinguishes missing and unpublished layouts', () => {
  const ordinary = { id: 'contact', template: '<form></form>' }
  const form = { id: 'signup', template: '<form><input name="email"></form>' }
  form.eventRegistrationForm = { version: 1, source: eventFormSource(form), fields: [] }
  assert.match(eventFormPreviewSelection([ordinary], []).problem, /No form/)
  assert.match(eventFormPreviewSelection([form, form], []).problem, /only one/)
  assert.equal(eventFormPreviewSelection([ordinary, form], []).unpublished, true)
  assert.deepEqual(eventFormPreviewSelection([ordinary, form], [form]), { block: form, count: 1, problem: '', unpublished: false })
  assert.match(eventFormPreviewSelection([{ ...form, values: { label: 'changed' } }], [form]).problem, /has changed/)
})

for (const component of ['postEditorPanels', 'postEventFields', 'postEventSettings', 'eventRegistrationFields', 'eventRegistrationPreview', 'posts', 'typedPosts', 'site']) {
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
