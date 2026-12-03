const { digest, readConfiguration } = require('./cmsFrontCacheProtocol')

const REGISTRATIONS = 'cms-cache-routing-sites'
const routingEmulator = (env = process.env) => env.FUNCTIONS_EMULATOR === 'true' || Boolean(env.FIRESTORE_EMULATOR_HOST)
const routingEnabled = (env = process.env) => !routingEmulator(env) && env.CMS_CACHE_ROUTING_ENABLED === 'true'

function routingConfiguration(env = process.env) {
  const enabled = routingEnabled(env)
  const project = String(env.CLOUDFLARE_PAGES_PROJECT || '')
  const worker = String(env.CMS_CACHE_WORKER || '')
  if (enabled && (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(project) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(worker)))
    throw new Error('Cache routing requires a Pages project and cache Worker name.')
  return { enabled, project, worker }
}

function automaticDestination(siteKey, project, env) {
  return readConfiguration({
    ...env,
    CMS_FRONT_CACHE_CONFIG: JSON.stringify({
      destinations: [{
        id: `route-${digest(`${project}:${siteKey}`).slice(0, 48)}`,
        siteKey,
        endpointEnv: 'HUB_INVALIDATION_URL',
        secretEnv: 'HUB_INVALIDATION_SECRET',
        mode: 'active',
        bootstrapId: 'routing-v1',
        readers: { collection: 'collection-receipt' },
      }],
    }),
  }).destinations[0]
}

async function registerRoutingSite(db, siteKey, env = process.env) {
  const config = routingConfiguration(env)
  const explicit = readConfiguration(env).destinations.filter(item => item.siteKey === siteKey)
  if (explicit.length || !config.enabled)
    return
  const destination = automaticDestination(siteKey, config.project, env)
  // No URLs, credentials or published content are copied from site documents.
  await db.doc(`${REGISTRATIONS}/${digest(siteKey)}`).set({ siteKey, project: config.project, destinationId: destination.id })
}

async function readRoutingDestinations(db, env = process.env) {
  const config = readConfiguration(env)
  const sites = await db.collection(REGISTRATIONS).get()
  for (const snapshot of sites.docs) {
    const site = snapshot.data()
    if (!/^sites:[\w-]+:[\w-]+$/.test(site?.siteKey || '') || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(site.project || ''))
      continue
    // Retain registered streams while routing is disabled so final purges and
    // ordinary ordered delivery can finish. Explicit operator entries win.
    if (config.destinations.some(item => item.siteKey === site.siteKey))
      continue
    const destination = automaticDestination(site.siteKey, site.project, env)
    if (destination.id !== site.destinationId)
      throw new Error('Invalid cache routing registration.')
    config.destinations.push(destination)
  }
  return config
}

module.exports = { routingEmulator, routingEnabled, routingConfiguration, registerRoutingSite, readRoutingDestinations, REGISTRATIONS }
