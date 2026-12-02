// Public mirror replay only. Dry-run unless --apply --production is explicit.
const fs = require('node:fs')
const { createHash, randomUUID } = require('node:crypto')
const { DeployCloud } = require('./function-deploy-cloud.cjs')

const hash = value => createHash('sha256').update(value).digest('hex')
const validSite = value => /^sites:[\w-]{1,160}:[\w-]{1,160}$/.test(value || '')

function options(args) {
  const result = { apply: false, production: false, runId: randomUUID() }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--apply')
      result.apply = true
    else if (arg === '--production')
      result.production = true
    else if (arg === '--project')
      result.project = args[++index]
    else if (arg === '--sites-file')
      result.sitesFile = args[++index]
    else if (arg === '--run-id')
      result.runId = args[++index]
    else throw new Error('Unknown public backfill argument')
  }
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(result.project || '') || !result.sitesFile
    || !/^[\w.-]{1,100}$/.test(result.runId) || (result.apply && !result.production)
    || process.env.FIRESTORE_EMULATOR_HOST)
    throw new Error('Use --project ID --sites-file JSON [--run-id ID] [--apply --production], without emulator settings')
  return result
}

async function planBackfill(siteKeys, { readSite, list }) {
  if (!Array.isArray(siteKeys) || !siteKeys.length || siteKeys.length > 50 || siteKeys.some(key => !validSite(key)))
    throw new Error('Provide an explicit list of at most 50 full site keys')
  const records = new Map()
  const sites = [...new Set(siteKeys)]
  for (const siteKey of sites) {
    const [, orgId, siteId] = siteKey.split(':')
    const settings = await readSite(`organizations/${orgId}/published-site-settings/${siteId}`)
    if (!settings)
      throw new Error(`Published settings missing for ${siteKey}`)
    for (const [collection, prefix] of [['published', 'pages'], ['published_posts', 'posts']]) {
      for (const doc of await list(`organizations/${orgId}/sites/${siteId}`, collection)) {
        const id = doc.name.split('/').pop()
        if (!/^[\w-]{1,160}$/.test(id))
          throw new Error('Unsupported public document identity')
        const key = `${prefix}:${orgId}:${siteId}:${id}`
        records.set(key, { key, documentPath: `organizations/${orgId}/sites/${siteId}/${collection}/${id}`, updateTime: doc.updateTime })
      }
    }
    const themeId = settings.fields?.theme?.stringValue
    if (themeId) {
      if (!/^[\w-]{1,160}$/.test(themeId))
        throw new Error('Unsupported theme identity')
      const key = `themes:${orgId}:${themeId}`
      records.set(key, { key, documentPath: `organizations/${orgId}/themes/${themeId}` })
    }
    if (records.size > 4000)
      throw new Error('Public backfill exceeds the 4000-record safety limit; split the scope')
  }
  return { sites, records: [...records.values()] }
}

async function main(args = process.argv.slice(2)) {
  const config = options(args)
  const cloud = new DeployCloud({ projectId: config.project })
  const base = `https://firestore.googleapis.com/v1/projects/${config.project}/databases/(default)/documents`
  const list = async (parent, collection) => {
    const docs = []
    let cursor
    for (;;) {
      const result = await cloud.request(`${base}/${parent}:runQuery`, {
        method: 'POST',
        body: {
          structuredQuery: {
            from: [{ collectionId: collection }],
            select: { fields: [{ fieldPath: '__name__' }] },
            orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
            limit: 500,
            ...(cursor ? { startAt: { values: [{ referenceValue: cursor }], before: false } } : {}),
          },
        },
      })
      const batch = result.filter(row => row.document).map(row => row.document)
      docs.push(...batch)
      if (batch.length < 500)
        return docs
      cursor = batch[batch.length - 1].name
    }
  }
  const plan = await planBackfill(JSON.parse(fs.readFileSync(config.sitesFile, 'utf8')), {
    list,
    readSite: path => cloud.request(`${base}/${path}?mask.fieldPaths=theme`, { optional404: true }),
  })
  console.log(JSON.stringify({
    mode: config.apply ? 'apply' : 'dry-run',
    runId: config.runId,
    sites: plan.sites.length,
    records: plan.records.length,
    pages: plan.records.filter(row => row.key.startsWith('pages:')).length,
    posts: plan.records.filter(row => row.key.startsWith('posts:')).length,
    themes: plan.records.filter(row => row.key.startsWith('themes:')).length,
  }))
  if (!config.apply)
    return plan
  for (const record of plan.records) {
    const id = hash(`${config.runId}:${record.key}`)
    const string = stringValue => ({ stringValue })
    await cloud.request(`${base}:commit`, {
      method: 'POST',
      body: {
        writes: [{
          update: {
            name: `projects/${config.project}/databases/(default)/documents/topic-queue/front-cache-${id}`,
            fields: {
              topic: string('kv-mirror-retry'),
              minuteDelay: { integerValue: '0' },
              retry: { integerValue: '0' },
              payload: {
                mapValue: {
                  fields: {
                    op: string('replayPublicMirror'),
                    key: string(record.key),
                    documentPath: string(record.documentPath),
                    eventId: string(id),
                  },
                },
              },
            },
          },
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: 'timestamp', setToServerValue: 'REQUEST_TIME' }],
        }],
      },
    })
  }
  // Use the existing coalesced site writer, preserving any hostname cleanup hints.
  for (const siteKey of plan.sites) {
    const [, orgId, siteId] = siteKey.split(':')
    await cloud.request(`${base}/cms-site-resolution-pending/${hash(siteKey)}?updateMask.fieldPaths=orgId&updateMask.fieldPaths=siteId&updateMask.fieldPaths=generation&updateMask.fieldPaths=readyAt`, {
      method: 'PATCH',
      body: {
        fields: {
          orgId: { stringValue: orgId },
          siteId: { stringValue: siteId },
          generation: { stringValue: randomUUID() },
          readyAt: { integerValue: String(Date.now() + 3000) },
        },
      },
    })
  }
  console.log(`Queued ${plan.records.length} public mirror replay(s) and ${plan.sites.length} coalesced site reconciliation(s). No drafts or source documents changed.`)
  return plan
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
module.exports = { options, planBackfill }
