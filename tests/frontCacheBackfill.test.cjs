const test = require('node:test')
const assert = require('node:assert/strict')
const { replayPublicMirror } = require('../functions/kv/frontCachePublication')
const { options, planBackfill } = require('../scripts/backfill-front-cache.cjs')

test('public replay reuses current snapshots and established public handlers', async () => {
  for (const [documentPath, key, name] of [
    ['organizations/org/sites/site/published/page', 'pages:org:site:page', 'onPublishedPageWritten'],
    ['organizations/org/sites/site/published_posts/post', 'posts:org:site:post', 'onPostWritten'],
    ['organizations/org/themes/theme', 'themes:org:theme', 'onThemeWritten'],
  ]) {
    const snapshot = { exists: true, data: () => ({ name: 'Current public value' }) }
    let call
    const result = await replayPublicMirror({
      db: { doc: () => ({ get: async () => snapshot }) },
      key,
      documentPath,
      eventId: 'job-1',
      loadHandlers: () => ({ [name]: { run: async (event) => { call = event } } }),
    })
    assert.equal(result.status, 'replayed')
    assert.equal(call.params.orgId, 'org')
    assert.equal(call.data.after, snapshot)
    assert.equal(call.data.before, snapshot, 'Equal theme snapshots avoid artificial version bumps')
    assert.equal(call.id, 'front-cache-backfill-job-1')
  }
})

test('draft/private or mismatched replay targets fail before reads or handler invocation', async () => {
  for (const [documentPath, key] of [
    ['organizations/org/sites/site/pages/page', 'pages:org:site:page'],
    ['organizations/org/sites/site/posts/post', 'posts:org:site:post'],
    ['organizations/org/users/user', 'users:org:user'],
    ['organizations/org/sites/site/published/page', 'pages:other:site:page'],
    ['organizations/org/themes/theme', 'themes:org:different'],
  ]) {
    await assert.rejects(replayPublicMirror({
      db: { doc: () => assert.fail('Must not read') },
      documentPath,
      key,
      eventId: 'job-1',
      loadHandlers: () => assert.fail('Must not load handlers'),
    }), /Invalid public mirror replay/)
  }
})

test('deleted sources do not create receipts and mirror failures propagate for retry', async () => {
  const input = { key: 'pages:org:site:page', documentPath: 'organizations/org/sites/site/published/page', eventId: 'job-1' }
  assert.equal((await replayPublicMirror({
    ...input,
    db: { doc: () => ({ get: async () => ({ exists: false }) }) },
    loadHandlers: () => assert.fail('Deleted source'),
  })).status, 'source-missing')
  await assert.rejects(replayPublicMirror({
    ...input,
    db: { doc: () => ({ get: async () => ({ exists: true }) }) },
    loadHandlers: () => ({ onPublishedPageWritten: { run: async () => { throw new Error('Retry mirror') } } }),
  }), /Retry mirror/)
})

test('backfill defaults to dry-run; production writes require explicit scope and confirmation', () => {
  assert.equal(options(['--project', 'emd-cms', '--sites-file', 'sites.json']).apply, false)
  assert.throws(() => options(['--project', 'emd-cms', '--sites-file', 'sites.json', '--apply']), /production/)
  assert.throws(() => options(['--project', 'emd-cms', '--sites-file', 'sites.json', '--all']), /Unknown/)
  assert.equal(options(['--project', 'emd-cms', '--sites-file', 'sites.json', '--apply', '--production']).apply, true)
})

test('backfill plans only published records and deduplicates shared themes', async () => {
  const reads = []
  const plan = await planBackfill(['sites:org:one', 'sites:org:two'], {
    readSite: async (path) => {
      reads.push(path)
      return { fields: { theme: { stringValue: 'shared' } } }
    },
    list: async (parent, collection) => {
      assert.ok(['published', 'published_posts'].includes(collection))
      return [{ name: `${parent}/${collection}/entry`, updateTime: '2026-12-02T00:00:00Z' }]
    },
  })
  assert.equal(plan.records.length, 5)
  assert.equal(plan.records.filter(record => record.key.startsWith('themes:')).length, 1)
  assert.ok(reads.every(path => path.includes('/published-site-settings/')))
  await assert.rejects(planBackfill(['sites:org:../bad'], {}), /explicit list/)
})
