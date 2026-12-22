import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { getCmsRowLayoutLabel } from '../lib/cmsRowLayouts.js'

test('page layout comparisons use the same row labels as the layout picker', () => {
  const source = readFileSync(new URL('../components/cms/page.vue', import.meta.url), 'utf8')
  assert.match(source, /import\s*\{[^}]*\bgetCmsRowLayoutLabel\b[^}]*\}\s*from ['"]\.\.\/\.\.\/lib\/cmsRowLayouts['"]/)
  const declaration = source.slice(source.indexOf('const getRowColumnLayoutLabel ='), source.indexOf('const buildLayoutRowMap ='))
  const label = runInNewContext(`${declaration}; getRowColumnLayoutLabel`, { getCmsRowLayoutLabel })
  assert.equal(label({ columns: [{ span: 4 }, { span: 2 }] }), 'Large left, slim right')
  assert.equal(label({ columns: [{ span: 2 }, { span: 2 }, { span: 2 }] }), '2 / 2 / 2')
  assert.equal(label({ columns: [{}, {}] }), '2 columns')
})
