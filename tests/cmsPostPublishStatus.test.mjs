import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../components/cms/posts.vue', import.meta.url), 'utf8')
const typedSource = await readFile(new URL('../components/cms/typedPosts.vue', import.meta.url), 'utf8')

const sourceBetween = (start, end) => {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from, `Missing post editor source: ${start}`)
  return source.slice(from, to)
}

const postDocComparableSource = sourceBetween('const postDocComparable =', 'const eventEndAtMs =')
const hasPublishDiffSource = sourceBetween('const hasPublishDiff =', 'const getPublishState =')

const createPublishDiff = (libraryContent) => {
  const publishedPosts = { value: {} }
  const edgeFirebase = { data: { drafts: {} } }
  const collectionKey = { value: 'drafts' }
  const stableSerialize = value => JSON.stringify(value)
  const normalizePostType = value => value === 'event' ? 'event' : 'post'
  const eventComparable = value => value || {}
  const resolveSyncedPostDoc = doc => ({
    ...doc,
    content: doc.content.map(block => block.blockId
      ? { ...block, content: libraryContent }
      : block),
  })
  const hasPublishDiff = runInNewContext(
    `${postDocComparableSource}\n${hasPublishDiffSource}\nhasPublishDiff`,
    { publishedPosts, edgeFirebase, collectionKey, stableSerialize, normalizePostType, eventComparable, resolveSyncedPostDoc },
  )

  return { hasPublishDiff, publishedPosts, edgeFirebase }
}

test('published post matches the resolved draft that Publish Now writes', () => {
  const { hasPublishDiff, publishedPosts, edgeFirebase } = createPublishDiff('library version 2')
  const draft = {
    docId: 'post-1',
    name: 'post-1',
    title: 'A post',
    blurb: 'Preview',
    content: [{ id: 'block-1', blockId: 'library-block', content: 'library version 1' }],
  }
  edgeFirebase.data.drafts['post-1'] = draft
  publishedPosts.value['post-1'] = {
    ...draft,
    content: [{ ...draft.content[0], content: 'library version 2' }],
  }

  assert.equal(hasPublishDiff('post-1'), false)
  assert.equal(hasPublishDiff('post-1', { ...draft, blurb: 'Edited preview' }), true)
})

test('the two manual publish actions omit both schedule fields', () => {
  const publishActions = sourceBetween('const publishPost =', 'const schedulePostPublish =')
  assert.equal((publishActions.match(/delete publishedPost\.publishAt\n/g) || []).length, 2)
  assert.equal((publishActions.match(/delete publishedPost\.publishAtTimezone\n/g) || []).length, 2)
})

test('typed Publish Now uses the current time and updates the same live post', async () => {
  const writes = []
  const sourcePost = { value: { docId: 'workshop', event: {}, eventRegistration: { mode: 'free', maxTickets: 10 }, publishAtError: 'old error' } }
  const publishOpen = { value: true }
  const schedule = { value: '2099-01-01T12:30' }
  const start = typedSource.indexOf('const publish =')
  const publish = runInNewContext(`${typedSource.slice(start, typedSource.indexOf('const unpublish', start))}\npublish`, {
    run: action => action(), sourcePost, publishOpen, schedule, localDateInput: value => value,
    props: { definition: { id: 'workshops' }, site: 'site' },
    edgeGlobal: { edgeState: { currentOrganization: 'org' } },
    publishedPages: { value: { workshops: { postType: { enabled: true, event: true } } } },
    eventType: { value: true }, unsaved: { value: false },
    buildTypedPost: ({ post }) => ({ ...post, publishAt: 'scheduled', publishAtTimezone: 'UTC' }),
    withPostProjection: value => value, validateTypedPostMetadata: () => {},
    eventRegistrationProblem: () => '', postEventPublishProblem: () => '',
    base: { value: 'site' }, path: { value: 'drafts' },
    edgeFirebase: {
      storeDoc: async (...args) => { writes.push(args); return { success: true } },
      changeDoc: async (...args) => { writes.push(args); return { success: true } },
    },
  })
  const before = Date.now()
  await publish()
  const [[collection, live], [draftPath, id, draft]] = writes
  assert.equal(collection, 'site/published_posts')
  assert.equal(live.docId, 'workshop')
  assert.equal(live.eventRegistration.maxTickets, 10)
  assert.ok(Date.parse(live.publishedAt) >= before && Date.parse(live.publishedAt) <= Date.now())
  assert.equal(live.publishAt, undefined)
  assert.equal(live.publishAtError, undefined)
  assert.equal(draftPath, 'drafts')
  assert.equal(id, 'workshop')
  assert.equal(draft.publishedAt, live.publishedAt)
  assert.equal(publishOpen.value, false)
})

test('typed publication badge ignores schedule errors and object key order, but detects registration edits', () => {
  const sourcePost = { value: { docId: 'workshop', publishAtError: '', eventRegistration: { mode: 'free', maxTickets: 10, fields: [{ id: 'email', type: 'email' }] } } }
  const published = { value: { eventRegistration: { fields: [{ type: 'email', id: 'email' }], maxTickets: 10, mode: 'free' } } }
  const start = typedSource.indexOf('const orderedPostKeys =')
  const status = runInNewContext(`${typedSource.slice(start, typedSource.indexOf('const publicationStatus', start))}\nstatus`, {
    computed: getter => getter, sourcePost, published,
    props: { definition: { id: 'workshops' } }, publishedPages: { value: { workshops: {} } },
    buildTypedPost: ({ post }) => post,
  })
  assert.equal(status(), 'Published')
  sourcePost.value.eventRegistration.maxTickets = 11
  assert.equal(status(), 'Published (Unpublished Changes)')
})
