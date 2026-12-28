import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createConnectionClient, resolveConnectionKey } from '../src/agent-connections.js'
import { createAgentOperationClient } from '../src/agent-operations.js'

const token = `cmsas.${'a'.repeat(40)}.${'b'.repeat(43)}`
const setup = () => {
  let time = 1000000
  const requests = []
  let denied = false
  const client = createConnectionClient({
    endpoint: 'https://hub/connection',
    getConnectionKey: async () => 'private-connection',
    now: () => time,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push({ url, body })
      if (denied)
        return { status: 401, json: async () => ({ ok: false, code: 'unauthenticated', message: 'Connection revoked.' }) }
      return { status: 200, json: async () => body.action === 'organizations' ? ({ ok: true, organizations: [{ orgId: 'a' }] }) : ({ ok: true, token, sessionId: 'server-secret-handle', ...body, siteId: body.siteId || null, expiresAt: new Date(time + 900000).toISOString() }) }
    },
  })
  return {
    client,
    requests,
    advance: () => {
      time += 880000
    },
    deny: () => {
      denied = true
    },
  }
}

test('a connection file is reread for rotation and missing credentials fail closed', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cms-connection-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = path.join(root, 'credential')
  const config = { agentConnectionFile: file }
  assert.equal(await resolveConnectionKey({ config, env: {} }), null)
  await writeFile(file, ' first\n', { mode: 0o600 })
  assert.equal(await resolveConnectionKey({ config, env: {} }), 'first')
  await writeFile(file, 'second')
  assert.equal(await resolveConnectionKey({ config, env: {} }), 'second')
  assert.equal(await resolveConnectionKey({ config, env: { EDGE_CMS_AGENT_CONNECTION: 'env' } }), 'env')
})
test('sessions have independent opaque handles, never expose secrets, and refuse wrong org/site before requests', async () => {
  const { client, requests } = setup()
  const a = await client.open({ orgId: 'a', scope: 'site', siteId: 's' })
  const b = await client.open({ orgId: 'b', scope: 'site', siteId: 's' })
  assert.notEqual(a.sessionId, b.sessionId)
  assert.equal(a.token, undefined)
  assert.ok(!JSON.stringify(a).includes(token))
  const body = { orgId: 'a', action: 'check', operation: { type: 'page.update', siteId: 's' } }
  assert.equal((await client.credential(a.sessionId, body)).token, token)
  assert.equal((await client.credential(b.sessionId, body)).code, 'session-target-mismatch')
  assert.equal((await client.credential(a.sessionId, { ...body, operation: { type: 'page.update', siteId: 'other' } })).code, 'session-target-mismatch')
  assert.equal((await client.credential('', body)).code, 'session-required')
  assert.equal(requests.length, 2)
})
test('site settings and menus run in a site session, never an organization session; site.create stays organization-scoped', async () => {
  const env = setup()
  const site = await env.client.open({ orgId: 'a', scope: 'site', siteId: 's' })
  const org = await env.client.open({ orgId: 'a', scope: 'organization' })
  for (const type of ['site.update', 'site.settings', 'site.menus', 'site.syncedValues']) {
    const body = { orgId: 'a', action: 'check', operation: { type, siteId: 's' } }
    assert.equal((await env.client.credential(site.sessionId, body)).token, token, type)
    assert.equal((await env.client.credential(site.sessionId, { ...body, operation: { type, siteId: 'other' } })).code, 'session-target-mismatch', type)
    assert.equal((await env.client.credential(org.sessionId, body)).code, 'session-target-mismatch', type)
  }
  const create = { orgId: 'a', action: 'check', operation: { type: 'site.create', name: 'New' } }
  assert.equal((await env.client.credential(org.sessionId, create)).token, token)
  assert.equal((await env.client.credential(site.sessionId, create)).code, 'session-target-mismatch')
})
test('credentials refresh only for the original target, and a revoked connection blocks refresh', async () => {
  const env = setup()
  const session = await env.client.open({ orgId: 'a', scope: 'site', siteId: 's' })
  const body = { orgId: 'a', action: 'readiness', siteId: 's' }
  env.advance()
  assert.equal((await env.client.credential(session.sessionId, body)).ok, true)
  assert.deepEqual(env.requests[1].body, { action: 'session', orgId: 'a', scope: 'site', siteId: 's' })
  env.advance()
  env.deny()
  assert.equal((await env.client.credential(session.sessionId, body)).code, 'unauthenticated')
})
test('all operation actions use the requested handle; connection mode never falls back to a legacy key', async () => {
  const env = setup()
  const session = await env.client.open({ orgId: 'a', scope: 'site', siteId: 's' })
  const requests = []
  const operations = createAgentOperationClient({
    endpoint: 'https://hub/operation',
    connections: env.client,
    getKey: async () => assert.fail('no legacy fallback'),
    fetchImpl: async (url, init) => {
      requests.push(init)
      return { status: 200, json: async () => ({ ok: true }) }
    },
  })
  assert.equal((await operations.check('a', { type: 'page.update', siteId: 's' })).code, 'session-required')
  assert.equal((await operations.check('b', { type: 'page.update', siteId: 's' }, session.sessionId)).code, 'session-target-mismatch')
  await operations.check('a', { type: 'page.update', siteId: 's' }, session.sessionId)
  await operations.run('a', { type: 'page.update', siteId: 's' }, 'hash', session.sessionId)
  await operations.preview('a', 's', 'home', 'draft', true, { sessionId: session.sessionId })
  await operations.readiness('a', 's', session.sessionId)
  await operations.pages('a', 's', session.sessionId)
  await operations.page('a', 's', 'home', { sessionId: session.sessionId })
  await operations.posts('a', 's', { sessionId: session.sessionId })
  await operations.post('a', 's', 'p1', { sessionId: session.sessionId })
  await operations.check('a', { type: 'post.update', siteId: 's', postId: 'p1' }, session.sessionId)
  assert.equal((await operations.pages('a', 'other', session.sessionId)).code, 'session-target-mismatch')
  assert.equal((await operations.posts('a', 'other', { sessionId: session.sessionId })).code, 'session-target-mismatch')
  assert.equal((await operations.check('a', { type: 'post.create', siteId: 'other' }, session.sessionId)).code, 'session-target-mismatch')
  assert.deepEqual(requests.map(init => JSON.parse(init.body).action), ['check', 'run', 'preview', 'readiness', 'pages', 'page', 'posts', 'post', 'check'])
  assert.ok(requests.every(init => init.headers.authorization === `Bearer ${token}`))
})
test('missing credentials, invalid targets, server target mismatches and non-JSON responses are safe refusals', async () => {
  const noCredential = createConnectionClient({ endpoint: 'x', getConnectionKey: async () => null, fetchImpl: () => assert.fail('no request') })
  assert.equal((await noCredential.organizations()).code, 'no-agent-connection')
  const env = setup()
  assert.equal((await env.client.open({ orgId: 'a' })).code, 'invalid-target')
  assert.equal((await env.client.open({ orgId: 'a', scope: 'organization', siteId: 's' })).code, 'invalid-target')
  const mismatch = createConnectionClient({ endpoint: 'x', getConnectionKey: async () => 'secret', fetchImpl: async () => ({ status: 200, json: async () => ({ ok: true, orgId: 'wrong', token }) }) })
  assert.equal((await mismatch.open({ orgId: 'a', scope: 'site', siteId: 's' })).code, 'invalid-session')
  const badJson = createConnectionClient({
    endpoint: 'x',
    getConnectionKey: async () => 'secret',
    fetchImpl: async () => ({
      status: 500,
      json: async () => {
        throw new Error('secret')
      },
    }),
  })
  assert.equal((await badJson.organizations()).code, 'bad-response')
})
test('an organization session refuses page and post reads and post operations before any request', async () => {
  const env = setup()
  const session = await env.client.open({ orgId: 'a', scope: 'organization' })
  const before = env.requests.length
  assert.equal((await env.client.credential(session.sessionId, { orgId: 'a', action: 'pages', siteId: 's' })).code, 'session-target-mismatch')
  assert.equal((await env.client.credential(session.sessionId, { orgId: 'a', action: 'page', siteId: 's', pageId: 'home' })).code, 'session-target-mismatch')
  assert.equal((await env.client.credential(session.sessionId, { orgId: 'a', action: 'posts', siteId: 's' })).code, 'session-target-mismatch')
  assert.equal((await env.client.credential(session.sessionId, { orgId: 'a', action: 'post', siteId: 's', postId: 'p1' })).code, 'session-target-mismatch')
  assert.equal((await env.client.credential(session.sessionId, { orgId: 'a', action: 'check', operation: { type: 'post.create', siteId: 's' } })).code, 'session-target-mismatch')
  assert.equal(env.requests.length, before)
})
