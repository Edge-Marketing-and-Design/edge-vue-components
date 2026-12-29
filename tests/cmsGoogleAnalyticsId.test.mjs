import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildSiteReadiness, buildThemeSettingsPayload, googleAnalyticsIdProblem, isMissingGoogleAnalytics, normalizeAnalyticsEvents, normalizeSiteDomainSettings, siteSettingsDefaults, siteSettingsProblems, sitesSharingGoogleAnalytics } from '../lib/cmsOperations.js'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const site = read('../components/cms/site.vue')
const slice = (start, end) => {
  const from = site.indexOf(start)
  const to = site.indexOf(end, from + 1)
  assert.ok(from >= 0 && to > from, `${start} is in site.vue`)
  return site.slice(from, to)
}
const analyticsCodes = facts => buildSiteReadiness(facts).items.filter(item => item.code.startsWith('site.analytics')).map(item => `${item.severity} ${item.code}`)

test('only GA4 measurement IDs pass; empty is allowed and padding is ignored', () => {
  for (const value of ['', undefined, null, 'G-ABC123DEF4', '  G-ABC123DEF4 '])
    assert.equal(googleAnalyticsIdProblem(value), '', String(value))
  assert.match(googleAnalyticsIdProblem('UA-12345-1'), /Universal Analytics/)
  assert.match(googleAnalyticsIdProblem('GTM-ABC123'), /Tag Manager/)
  for (const value of ['g-abc123def4', 'ABC123DEF4', 'G-XXXXXXX', 'G-', 'G-ABC 123', '123456789'])
    assert.match(googleAnalyticsIdProblem(value), /not a GA4 measurement ID/, value)
})

test('an ID is missing only on a real domain with no recorded choice', () => {
  assert.equal(isMissingGoogleAnalytics({ domains: ['example.com'] }), true)
  assert.equal(isMissingGoogleAnalytics({ domains: ['localhost:3000', 'shop.example.com'] }), true)
  assert.equal(isMissingGoogleAnalytics({ domains: ['example.com'], trackingGoogleAnalytics: 'G-ABC123DEF4' }), false)
  assert.equal(isMissingGoogleAnalytics({ domains: ['example.com'], trackingGoogleAnalyticsOff: true }), false)
  for (const domains of [undefined, [], ['example.test'], ['localhost:3000'], ['app.localhost'], ['127.0.0.1:3000']])
    assert.equal(isMissingGoogleAnalytics({ domains }), false, JSON.stringify(domains))
})

test('sharing names the other sites, not this one or the templates site', () => {
  const id = 'G-ABC123DEF4'
  const sites = { a: { name: 'A', trackingGoogleAnalytics: id }, b: { name: 'B', trackingGoogleAnalytics: ` ${id}` }, c: { name: 'C', trackingGoogleAnalytics: 'G-OTHER12345' }, d: { name: 'D' }, templates: { trackingGoogleAnalytics: id } }
  assert.deepEqual(sitesSharingGoogleAnalytics(sites.a, sites, 'a'), ['B'])
  assert.deepEqual(sitesSharingGoogleAnalytics(sites.d, sites, 'd'), [], 'empty IDs are not shared')
})

test('readiness reports missing, malformed and shared IDs without blocking', () => {
  assert.deepEqual(analyticsCodes({ site: { domains: ['example.com'] } }), ['warning site.analytics-missing'])
  assert.deepEqual(analyticsCodes({ site: { domains: ['example.test'] } }), [])
  assert.deepEqual(analyticsCodes({ site: { domains: ['example.com'], trackingGoogleAnalytics: 'UA-1-1' } }), ['warning site.analytics-id'])
  const shared = { domains: ['example.com'], trackingGoogleAnalytics: 'G-ABC123DEF4' }
  assert.deepEqual(analyticsCodes({ siteId: 'a', site: shared, sites: { a: shared, b: { name: 'B', ...shared } } }), ['info site.analytics-shared'])
  assert.deepEqual(analyticsCodes({ templates: true, site: { domains: ['example.com'] } }), [])
})

test('site.settings refuses a malformed ID and leaves other settings alone', () => {
  assert.deepEqual(siteSettingsProblems({ trackingGoogleAnalytics: 'UA-1-1' }).map(problem => problem.code), ['site.analytics-id'])
  assert.deepEqual(siteSettingsProblems({ trackingGoogleAnalytics: 'G-ABC123DEF4' }), [])
  assert.deepEqual(siteSettingsProblems({ trackingGoogleAnalytics: '' }), [])
  assert.deepEqual(siteSettingsProblems({ contactPhone: '555' }), [])
})

test('a theme never gives a new site its Analytics ID or its opt-out', () => {
  const theme = { defaultSiteSettings: { ...siteSettingsDefaults(), trackingGoogleAnalytics: 'G-ABC123DEF4', trackingGoogleAnalyticsOff: true, trackingFacebookPixel: '123' } }
  assert.deepEqual(buildThemeSettingsPayload(theme, siteSettingsDefaults()), { trackingFacebookPixel: '123' })
  assert.match(read('../components/cms/themeEditor.vue'), /:show-google-analytics-id="false"/)
})

test('the opt-out is an unpublished change; missing equals off; discard restores it', async () => {
  const published = {}
  const draft = { trackingGoogleAnalyticsOff: false }
  const writes = []
  const context = {
    console: { log: () => {} },
    computed: fn => ({ get value() { return fn() } }),
    edgeFirebase: {
      data: { 'organizations/org/published-site-settings': { site: published } },
      changeDoc: async (path, id, data) => writes.push(data),
      storeDoc: async (path, data) => writes.push(data),
    },
    edgeGlobal: { edgeState: { organizationDocPath: 'organizations/org' } },
    props: { site: 'site' },
    siteData: { value: draft },
    publishedSiteSettings: { value: published },
    createSiteSettingsDefaults: siteSettingsDefaults,
    normalizeAnalyticsEvents,
    normalizeSiteDomainSettings,
    contactSpamDiffValue: value => value.contactSpam || {},
    areEqualNormalized: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  }
  const isSiteDiff = runInNewContext(`${slice('const isSiteDiff = computed(', 'const SITE_SETTINGS_DIFF_FIELDS =')}\n;isSiteDiff`, context)
  const details = runInNewContext(`${slice('const SITE_SETTINGS_DIFF_FIELDS =', 'const publishSiteSettings = async')}\n;siteSettingsDiffDetails`, context)
  assert.equal(isSiteDiff.value, false)
  assert.equal(details.value.length, 0)
  draft.trackingGoogleAnalyticsOff = true
  assert.equal(isSiteDiff.value, true)
  assert.deepEqual([...details.value].map(item => item.key), ['trackingGoogleAnalyticsOff'])

  const discard = runInNewContext(`${slice('const discardSiteSettings = async', 'const unPublishSite = async')}\n;discardSiteSettings`, context)
  await discard()
  assert.ok(writes.some(data => data.trackingGoogleAnalyticsOff === false))
})
