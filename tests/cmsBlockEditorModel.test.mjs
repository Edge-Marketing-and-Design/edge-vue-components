import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { safeParseTagConfig } from '../lib/cmsTagConfig.js'

const loadBlockEditorModel = () => {
  const source = readFileSync(new URL('../composables/useCmsBlockEditorModel.js', import.meta.url), 'utf8')
    .replaceAll('export const ', 'const ')
  // eslint-disable-next-line no-new-func
  return new Function(`${source}; return { orderCmsBlockEditorMeta, buildCmsBlockEditorDraftValues, unwrapPreparedPostTemplate };`)()
}

const { orderCmsBlockEditorMeta, buildCmsBlockEditorDraftValues, unwrapPreparedPostTemplate } = loadBlockEditorModel()

test('legacy block controls only include fields referenced by the current template', () => {
  const meta = {
    header: { type: 'text' },
    image: { type: 'image' },
  }

  const result = orderCmsBlockEditorMeta({
    meta,
    orderedFields: ['header'],
  })

  assert.deepEqual(result, [{ field: 'header', meta: meta.header }])
  assert.equal(meta.image.type, 'image')
})

test('v2 block controls include every current input and preserve template ordering', () => {
  const meta = {
    summary: { type: 'richtext' },
    header: { type: 'text' },
  }

  const result = orderCmsBlockEditorMeta({
    meta,
    orderedFields: ['header'],
    includeUnreferenced: true,
  })

  assert.deepEqual(result.map(entry => entry.field), ['header', 'summary'])
})

test('removed legacy tags and v2 inputs keep their saved instance values', () => {
  const result = buildCmsBlockEditorDraftValues({
    schemaDefaults: { header: 'Default header' },
    legacyValues: { legacyDefault: 'Legacy default' },
    blockValues: { header: 'Block header' },
    instanceValues: {
      header: 'Entered header',
      removedImage: 'https://example.com/entered-image.jpg',
    },
  })

  assert.deepEqual(result, {
    header: 'Entered header',
    legacyDefault: 'Legacy default',
    removedImage: 'https://example.com/entered-image.jpg',
  })
})

test('a custom post entry orders fields as the block template does, not by schema key order', async () => {
  const { preparePostTypePage } = await import('../lib/cmsPostTypes.js')
  const template = '<div>{{ richtext(body) }}<h2>{{ songTitle }}</h2>{{{#if {"cond":"item.button1Text"} }}}<a href="{{ button1Url }}">{{ button1Text }}</a>{{{/if}}}<img src="{{ item.featuredImage }}"></div>'
  // Stored schema keys in a different order from the template.
  const schema = { button1Text: { type: 'text' }, songTitle: { type: 'text' }, button1Url: { type: 'text' }, body: { type: 'richtext' } }
  const page = { post: true, postType: { enabled: true }, postContent: [{ id: 'article', useForCustomPost: true, templateVersion: 2, template, schema, dataSources: {}, values: {} }] }
  const prepared = preparePostTypePage(page, 'stories').postContent[0].template
  assert.match(prepared, /post\.songTitle/)
  const unwrapped = unwrapPreparedPostTemplate(prepared)
  assert.doesNotMatch(unwrapped, /post\./)
  assert.match(unwrapped, /item\.featuredImage/, 'block-level item references are kept')
  assert.equal(unwrapPreparedPostTemplate(template), template, 'an ordinary block template is unchanged')
  const order = [...unwrapped.matchAll(/\{\{\s*(?:richtext\()?(\w+)/g)].map(match => match[1]).filter(name => name in schema)
  assert.deepEqual([...new Set(order)], ['body', 'songTitle', 'button1Url', 'button1Text'])
})

const blockSource = readFileSync(new URL('../components/cms/block.vue', import.meta.url), 'utf8')
const findFields = runInNewContext(`
  ${blockSource.slice(blockSource.indexOf('function findMatchingBrace('), blockSource.indexOf('const BLOCK_EDITOR_IGNORED_TAG_TYPES ='))}
  ${blockSource.slice(blockSource.indexOf('const expressionMatchesTemplateV2Field ='), blockSource.indexOf('const modelValue ='))}
  extractTemplateV2FieldsInOrder
`, { safeParseTagConfig })

test('a named current-post source orders Field Notes inputs by the placed template', () => {
  const template = `{{#for entry in source("currentPost")}}
    {{{#if {"cond":"item.leadImage"} }}}<img src="{{ item.leadImage }}" alt="{{ default(item.leadImageAlt, item.title) }}">{{{/if}}}
    <figcaption>{{ item.leadImageCaption }}</figcaption>
    <div>{{ richtext(item.lead) }}</div><div>{{ richtext(item.body) }}</div>
  {{/for}}`
  const fields = ['body', 'leadImage', 'leadImageAlt', 'lead', 'leadImageCaption']
  const dataSources = { currentPost: { type: 'collection', path: 'posts', queryItems: { name: '{routeLastSegment}' } } }
  const ordered = findFields(unwrapPreparedPostTemplate(template, dataSources, fields), fields)
  assert.deepEqual(Array.from(ordered), ['leadImage', 'leadImageAlt', 'leadImageCaption', 'lead', 'body'])
})

test('earliest references order inputs across interpolation and directive forms', () => {
  const template = '{{ summary }}{{{#renderBlocks {"field":"articleLayout"} }}}{{{#text {"field":"summary"} }}}'
  assert.deepEqual(Array.from(findFields(template, ['articleLayout', 'summary'])), ['summary', 'articleLayout'])
})
