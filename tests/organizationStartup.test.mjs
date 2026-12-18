import assert from 'node:assert/strict'
import test from 'node:test'
import { selectStartupOrganization } from '../composables/organizationStartup.mjs'

const member = id => ({ collectionPath: `organizations-${id}-sites`, role: 'editor' })
const root = { collectionPath: '-', role: 'admin' }
const document = id => ({ docId: id, name: id })

test('restores a valid saved membership without reading every organization', async () => {
  const calls = []
  const result = await selectStartupOrganization({
    roles: [member('first'), member('saved'), member('third')],
    storedId: 'saved',
    loadOrganization: async (id) => {
      calls.push(id)
      return document(id)
    },
  })
  assert.deepEqual(result, { status: 'selected', id: 'saved' })
  assert.deepEqual(calls, ['saved'])
})

test('skips deleted and denied memberships without checking duplicate roles or site counts', async () => {
  const calls = []
  const result = await selectStartupOrganization({
    roles: [member('deleted'), member('deleted'), member('denied'), member('mule')],
    storedId: 'deleted',
    loadOrganization: async (id) => {
      calls.push(id)
      if (id === 'deleted')
        throw new Error('Missing document')
      if (id === 'denied')
        return { success: false, message: 'Permission Denied' }
      return { ...document(id), sites: [] }
    },
  })
  assert.deepEqual(result, { status: 'selected', id: 'mule' })
  assert.deepEqual(calls, ['deleted', 'denied', 'mule'])
})

test('ignores a saved org outside membership, including in single-org mode', async () => {
  const calls = []
  const result = await selectStartupOrganization({
    roles: [root, member('clearwater')],
    singleOrg: true,
    storedId: 'other',
    loadOrganization: async (id) => {
      calls.push(id)
      return document(id)
    },
  })
  assert.deepEqual(result, { status: 'selected', id: 'clearwater' })
  assert.deepEqual(calls, ['clearwater'])
})

test('root-only admins can restore a saved org or open the picker without a saved org', async () => {
  const roles = [root]
  assert.deepEqual(await selectStartupOrganization({ roles, storedId: 'saved', loadOrganization: document }), {
    status: 'selected',
    id: 'saved',
  })
  assert.deepEqual(await selectStartupOrganization({ roles, loadOrganization: () => null }), { status: 'choose' })
  assert.deepEqual(await selectStartupOrganization({ roles, storedId: 'missing', loadOrganization: () => null }), { status: 'choose' })
})

test('non-admin root role and users without valid memberships do not get an org', async () => {
  const result = await selectStartupOrganization({
    roles: [{ collectionPath: '-', role: 'viewer' }],
    storedId: 'not-a-membership',
    loadOrganization: () => assert.fail('should not read the saved org'),
  })
  assert.deepEqual(result, { status: 'unavailable' })
})

test('discards an organization read when login or the active selection changes', async () => {
  let sameSession = true
  const result = await selectStartupOrganization({
    roles: [member('first')],
    stillCurrent: () => sameSession,
    loadOrganization: async (id) => {
      sameSession = false
      return document(id)
    },
  })
  assert.deepEqual(result, { status: 'cancelled' })
})
