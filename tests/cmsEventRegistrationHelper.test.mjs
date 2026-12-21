import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CMS_EVENT_REGISTRATION_EXAMPLE, mountCmsEventRegistration } from '../lib/cmsEventRegistrationHelper.mjs'

test('the Block Editor and both MCP contract copies share the same HTML example', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const path of ['../docs/data-contracts/cms-blocks/README.md', '../../functions/agent-contracts/blocks.md'])
    assert.ok(read(path).includes(CMS_EVENT_REGISTRATION_EXAMPLE), path)
  assert.match(read('../components/cms/blockEditor.vue'), /\{\{ CMS_EVENT_REGISTRATION_EXAMPLE \}\}/)
  const guide = read('../functions/agentGuide/cms-agent-guide.md')
  assert.match(guide, /## Event registration helper/)
  assert.equal(read('../../functions/agentGuide/cms-agent-guide.md'), guide)
})

const fixture = () => {
  const listeners = new Map()
  const nodes = {
    form: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) },
    preview: {}, external: { tagName: 'A' }, message: {}, submit: {}, total: {},
    tickets: { replaceChildren(...items) { this.items = items } },
    ticket: { content: { cloneNode() {
      const parts = { label: {}, price: {}, quantity: { tagName: 'INPUT' } }
      return { parts, querySelector: selector => parts[selector.slice(23, -1)] }
    } } },
  }
  const root = { querySelector: selector => nodes[selector.slice(23, -1)] }
  return { nodes, listeners, root }
}

test('author-designed registration markup sends only tier IDs and quantities and enforces the order limit', async () => {
  const { nodes, root, listeners } = fixture()
  let submitted
  const cleanup = mountCmsEventRegistration(root, {
    event: { mode: 'paid', tiered: true, currency: 'usd', tickets: [
      { id: 'general', label: 'General', amount: 0, limit: 20 },
      { id: 'vip', label: 'VIP', amount: 20.49, limit: 10 },
    ] },
    locale: 'en-US',
    startOrder: async (tickets) => { submitted = tickets },
  })
  const [{ parts: general }, { parts: vip }] = nodes.tickets.items
  assert.equal(general.label.textContent, 'General')
  assert.equal(vip.price.textContent, '$20.49')
  assert.equal(nodes.submit.disabled, true)
  general.quantity.value = '20'
  vip.quantity.value = '1'
  listeners.get('input')()
  assert.equal(nodes.submit.disabled, true)
  await listeners.get('submit')({ preventDefault() {} })
  assert.equal(submitted, undefined)
  general.quantity.value = '2'
  listeners.get('input')()
  assert.equal(nodes.total.textContent, '$20.49')
  await listeners.get('submit')({ preventDefault() {} })
  assert.deepEqual(submitted, [{ tierId: 'general', quantity: 2 }, { tierId: 'vip', quantity: 1 }])
  cleanup()
  assert.equal(listeners.size, 0)
  assert.equal(root.hidden, true)
})

test('preview is inert and an unsupported external destination stays hidden', () => {
  const { nodes, listeners, root } = fixture()
  mountCmsEventRegistration(root, { preview: true })
  assert.equal(root.hidden, undefined)
  assert.equal(listeners.size, 0)
  mountCmsEventRegistration(root, { event: { mode: 'external', url: 'mailto:test@example.com' } })
  assert.equal(root.hidden, true)
  mountCmsEventRegistration(root, { event: { mode: 'external', url: 'https://example.com/tickets' } })
  assert.equal(root.hidden, false)
  assert.equal(nodes.external.href, 'https://example.com/tickets')
  assert.equal(nodes.form.hidden, true)
})
