// Run with NODE_PATH pointing at a jsdom installation; no Hub dependency changes.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
const { JSDOM } = createRequire(import.meta.url)('jsdom')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'DOMParser', 'getComputedStyle']) globalThis[key] = key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[key]
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
globalThis.innerHeight = 800
globalThis.innerWidth = 1200
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = clearTimeout
const rect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 })
dom.window.Range.prototype.getBoundingClientRect = rect
dom.window.Range.prototype.getClientRects = () => []
const { Editor } = await import('@tiptap/vue-3')
const { default: StarterKit } = await import('@tiptap/starter-kit')
const { default: createDOMPurify } = await import('dompurify')
const { NodeSelection } = await import('@tiptap/pm/state')
const { renderTemplateAsync } = await import('@edgedev/template-engine')
const { applyEmbeddedBlock, createEmbeddedBlockNode } = await import('../../lib/cmsEmbeddedBlockNode.mjs')
const { decodeEmbeddedBlock, embeddedHtmlOptions, serializeEmbeddedBlock } = await import('../../lib/cmsEmbeddedBlocks.mjs')
const purifier = createDOMPurify(dom.window)
const sanitize = html => purifier.sanitize(html, embeddedHtmlOptions)
const sample = { blockId: 'example-table', name: 'Example Table', templateVersion: 2, template: '<table><caption>{{ caption }}</caption><tbody>{{#for row in rows}}<tr><th scope="row">{{ row.label }}</th><td>{{ row.value }}</td></tr>{{/for}}</tbody></table>', schema: { caption: { type: 'text', value: 'Comparison' }, rows: { type: 'array', value: [] } }, values: { caption: 'Comparison', rows: [{ label: 'First', value: 'A & B' }, { label: 'Second', value: '<img src=x onerror=alert(1)>' }] } }
const render = block => renderTemplateAsync(block.template, block.values, {}, { templateVersion: 2 })
const makeEditor = content => new Editor({ extensions: [StarterKit, createEmbeddedBlockNode({ sanitizeHtml: sanitize })], content })
const session = editor => ({ bookmark: editor.state.selection.getBookmark(), document: editor.state.doc })

test('three real table instances survive editor load/save and source round trips with surrounding prose', async () => {
  const html = await render(sample)
  let content = `<p>Before.</p>${serializeEmbeddedBlock(sample, html)}<p>Between one.</p>${serializeEmbeddedBlock(sample, html)}<p>Between two.</p>${serializeEmbeddedBlock(sample, html)}<p>After.</p>`
  for (let i = 0; i < 3; i++) {
    const editor = makeEditor(content)
    assert.equal(editor.getJSON().content.filter(node => node.type === 'cmsEmbeddedBlock').length, 3)
    content = editor.getHTML()
    const parsed = new DOMParser().parseFromString(content, 'text/html')
    assert.equal(parsed.querySelectorAll('table').length, 3)
    assert.equal(parsed.querySelectorAll('tbody tr').length, 6)
    assert.equal(parsed.querySelectorAll('img').length, 0)
    assert.deepEqual([...parsed.querySelectorAll('p')].map(p => p.textContent), ['Before.', 'Between one.', 'Between two.', 'After.'])
    for (const node of parsed.querySelectorAll('[data-cms-embedded-block]')) assert.deepEqual(decodeEmbeddedBlock(node.getAttribute('data-cms-block')).values, sample.values)
    editor.destroy()
  }
})
test('editing row values replaces just the selected block; undo restores its snapshot and markup', async () => {
  const original = serializeEmbeddedBlock(sample, await render(sample))
  const editor = makeEditor(`<p>Before.</p>${original}<p>After.</p>`)
  let position
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'cmsEmbeddedBlock')
      position = pos
  })
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)))
  const changed = structuredClone(sample)
  changed.values.rows[0].value = 'Updated'
  applyEmbeddedBlock(editor, session(editor), changed, await render(changed))
  assert.match(editor.getHTML(), /Updated/)
  assert.equal(editor.getJSON().content.filter(node => node.type === 'cmsEmbeddedBlock').length, 1)
  assert.equal(editor.commands.undo(), true)
  assert.doesNotMatch(editor.getHTML(), /Updated/)
  assert.match(editor.getHTML(), /A &amp; B/)
  editor.destroy()
})
test('stale edit sessions cannot overwrite concurrent prose changes', async () => {
  const editor = makeEditor('<p>Original</p>')
  const oldSession = session(editor)
  editor.commands.insertContent('More words')
  assert.throws(() => applyEmbeddedBlock(editor, oldSession, sample, '<p>Table</p>'), /article changed/)
  assert.match(editor.getText(), /More words/)
  editor.destroy()
})
test('malformed snapshots preserve sanitized visible table content on reopen', () => {
  const editor = makeEditor('<div data-cms-embedded-block="1" data-cms-block="%"><table><tr><td>Keep me</td></tr></table><script>alert(1)</script><img src=x onerror="alert(1)"></div>')
  assert.match(editor.getHTML(), /Keep me/)
  assert.doesNotMatch(editor.getHTML(), /<script|onerror/)
  assert.throws(() => decodeEmbeddedBlock(editor.getJSON().content[0].attrs.payload), /invalid/)
  editor.destroy()
})
test('insertion limits fail before changing the article', async () => {
  const original = serializeEmbeddedBlock(sample, await render(sample))
  const editor = makeEditor(`${original.repeat(50)}<p>End</p>`)
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
  const before = editor.getHTML()
  assert.throws(() => applyEmbeddedBlock(editor, session(editor), sample, '<p>Table</p>'), /up to 50/)
  assert.equal(editor.getHTML(), before)
  editor.destroy()
  const large = makeEditor(`<p>${'x'.repeat(750 * 1024)}</p>`)
  assert.throws(() => applyEmbeddedBlock(large, session(large), sample, '<p>Table</p>'), /too large/)
  assert.equal(large.getJSON().content.some(node => node.type === 'cmsEmbeddedBlock'), false)
  large.destroy()
})
