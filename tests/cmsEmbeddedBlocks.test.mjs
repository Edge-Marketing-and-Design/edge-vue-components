import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeEmbeddedBlock, encodeEmbeddedBlock, prepareEmbeddedBlock, serializeEmbeddedBlock } from '../lib/cmsEmbeddedBlocks.mjs'

const sample = () => ({ docId: 'example-table', name: 'Example Table', templateVersion: 2, template: '<table><tbody>{{#for row in rows}}<tr><td>{{ row.text }}</td></tr>{{/for}}</tbody></table>', schema: { rows: { type: 'array', value: [{ text: 'Original' }], schema: { text: { type: 'text' } } } }, values: {}, dataSources: {} })
test('snapshot preserves independent array values and template while filling defaults', () => {
  const original = sample()
  const copy = decodeEmbeddedBlock(encodeEmbeddedBlock(original))
  assert.equal(copy.blockId, original.docId)
  assert.deepEqual(copy.values.rows, [{ text: 'Original' }])
  copy.values.rows[0].text = 'Edited'
  assert.equal(original.schema.rows.value[0].text, 'Original')
  assert.equal(decodeEmbeddedBlock(encodeEmbeddedBlock(copy)).values.rows[0].text, 'Edited')
  assert.equal(copy.template, original.template)
})
test('unsupported snapshots fail visibly rather than guessing a definition', () => {
  for (const encoded of ['%', '{}', encodeURIComponent('{"version":99}'), 'x'.repeat(128 * 1024 * 9 + 1)])
    assert.throws(() => decodeEmbeddedBlock(encoded), /visible content has been preserved/)
})
test('static embeds reject recursive, dynamic, synced, and overriding blocks', () => {
  for (const override of [{ templateVersion: 1 }, { synced: true }, { isOverrideBlock: true }, { dataSources: { posts: {} } }, { template: '<script>alert(1)</script>' }, { template: '{{{#renderBlocks {"field":"item"}}}}' }, { values: { body: '<div data-cms-embedded-block="1">Nested</div>' } }])
    assert.throws(() => prepareEmbeddedBlock({ ...sample(), ...override }))
  assert.throws(() => prepareEmbeddedBlock({ ...sample(), values: { body: 'x'.repeat(128 * 1024) } }), /too large/)
})
test('serialized payload cannot break out of its HTML attribute', () => {
  const block = { ...sample(), name: '\"><img src=x onerror=alert(1)>' }
  const html = serializeEmbeddedBlock(block, '<p>Visible content</p>')
  assert.ok(!html.includes('<img'))
  assert.ok(html.endsWith('<p>Visible content</p></div>'))
  const encoded = html.match(/data-cms-block="([^"]+)"/)[1]
  assert.equal(decodeEmbeddedBlock(encoded.replaceAll('&amp;', '&')).name, block.name)
})
