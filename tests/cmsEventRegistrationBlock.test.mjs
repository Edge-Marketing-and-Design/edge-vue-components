import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderTemplateAsync } from '@edgedev/template-engine'
import { canPlaceEventRegistration, createEventRegistrationBlock, isEventRegistrationPickerBlock } from '../lib/cmsEventRegistrationBlock.mjs'
import { preparePostTypePage } from '../lib/cmsPostTypes.js'
import { pickerTagOptions } from '../lib/cmsBlockTags.js'

test('the event registration picker entry belongs only to an event Detail layout', () => {
  const page = { post: true, postType: { enabled: true, event: true } }
  assert.equal(canPlaceEventRegistration(page, true), true)
  assert.equal(canPlaceEventRegistration(page, false), false)
  assert.equal(canPlaceEventRegistration({ ...page, postType: { enabled: true } }, true), false)
  assert.equal(canPlaceEventRegistration({ ...page, postType: { enabled: false, event: true } }, true), false)
})

test('the built-in preview has no working registration controls and matches the public override identity', async () => {
  const block = createEventRegistrationBlock()
  assert.equal(isEventRegistrationPickerBlock(block), true)
  assert.deepEqual(block.tags, ['Registration'])
  assert.equal(pickerTagOptions([], [block])[0].name, 'Quick Picks')
  assert.equal(block.name.replace(/[^a-z0-9]/gi, '').toLowerCase(), 'eventregistration')
  assert.equal(block.isOverrideBlock, true)
  const html = await renderTemplateAsync(block.template, block.values, block.meta, block)
  assert.match(html, /<select[^>]+disabled/)
  assert.match(html, /<button[^>]+disabled>Register/)
  assert.doesNotMatch(html, /<form|<script/)
  delete block.docId
  const prepared = preparePostTypePage({ post: true, postType: { enabled: true, event: true }, postContent: [{ ...block, id: 'reg' }] }, 'events')
  assert.equal(prepared.postContent[0].isOverrideBlock, true)
  assert.equal(prepared.postContent[0].blockId, undefined)
  assert.equal(prepared.postContent[0].template, block.template)
})

test('the picker exposes the built-in tag independently of the org list and does not add a library reference', () => {
  const picker = readFileSync(new URL('../components/cms/blockPicker.vue', import.meta.url), 'utf8')
  assert.match(picker, /allowEventRegistration && !tags.some\(tag => tag.name === EVENT_REGISTRATION_BLOCK_TAG\)/)
  assert.match(picker, /if \(isEventRegistrationPickerBlock\(block\)\)\s+delete blockModelData.docId\s+else\s+applyLibraryBlockIdentity/)
})
