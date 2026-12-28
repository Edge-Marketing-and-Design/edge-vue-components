const { db, HttpsError, onCall, onDocumentCreated, onDocumentWritten } = require('./config')
const { checkDomain, defaultSettings, deliverySettings, ownedSite, provisionSite, read, resolveSender, sendCloudflare, settingsRef, siteDomains, statusRef } = require('./helpers/emailDelivery')

// Only Hubs that opt in at their Functions entry point install this trigger.
exports.createOrganizationEmailDefault = () => onDocumentCreated({
  document: 'organizations/{orgId}',
  retry: true,
}, async (event) => {
  if (!event.data?.exists)
    return
  const orgRef = event.data.ref
  const configRef = settingsRef(db, event.params.orgId)
  await db.runTransaction(async (tx) => {
    const [org, settings] = await Promise.all([tx.get(orgRef), tx.get(configRef)])
    if (!org.exists || settings.exists)
      return
    const config = defaultSettings(org.data(), 'cloudflare')
    tx.set(configRef, config)
    tx.update(orgRef, { emailDelivery: config })
  })
})

exports.createSiteEmailSetup = () => onDocumentWritten({
  document: 'organizations/{orgId}/sites/{siteId}',
}, async (event) => {
  if (!event.data?.after?.exists) return
  await provisionSite(db, event.params.orgId, event.params.siteId)
})

exports.manage = onCall({ timeoutSeconds: 90 }, async (request) => {
  const { orgId, siteId, action, settings, recipient } = request.data || {}
  const uid = request.auth?.uid
  if (!uid)
    throw new HttpsError('unauthenticated', 'Sign in to manage email delivery.')
  if (request.data?.uid !== uid || !/^[\w-]{1,128}$/.test(orgId || '') || (siteId && !/^[\w-]{1,128}$/.test(siteId)))
    throw new HttpsError('permission-denied', 'Super administrator access is required.')
  if (!['get', 'check', 'test', 'save'].includes(action) || (siteId && action === 'save'))
    throw new HttpsError('invalid-argument', 'Choose an email delivery action.')
  const user = await read(db.doc('users/' + uid))
  if (!Object.values(user?.roles || {}).some(role => role?.role === 'admin' && role.collectionPath === '-'))
    throw new HttpsError('permission-denied', 'Super administrator access is required.')

  const orgRef = db.doc('organizations/' + orgId)
  const org = await read(orgRef)
  if (!org) throw new HttpsError('not-found', 'Organization unavailable.')
  const ref = settingsRef(db, orgId)
  let config = await deliverySettings(db, orgId)
  const site = siteId ? await read(orgRef.collection('published-site-settings').doc(siteId)) : null
  const domains = siteId ? siteDomains(site) : []
  if (!siteId) {
    const published = await db.collection('organizations/' + orgId + '/published-site-settings').select('domains').get()
    const unique = new Set(published.docs.flatMap(doc => siteDomains(doc.data())))
    domains.push(...Array.from(unique).sort())
  }

  if (action === 'save' && !siteId) {
    const { provider, domain, fromAddress, fromName } = settings || {}
    if (!['sendgrid', 'cloudflare'].includes(provider))
      throw new HttpsError('invalid-argument', 'Select a delivery provider.')
    if (provider === 'cloudflare') {
      if (!domains.includes(domain) || !await ownedSite(db, orgId, domain))
        throw new HttpsError('invalid-argument', 'Choose a published domain belonging to this organization.')
      if (!/^[a-z0-9][a-z0-9_+-]{0,63}$/i.test(String(fromAddress).split('@')[0])
        || fromAddress !== String(fromAddress).split('@')[0] + '@notify.' + domain
        || typeof fromName !== 'string' || !fromName.trim() || /[\r\n]/.test(fromName) || fromName.length > 100)
        throw new HttpsError('invalid-argument', 'Enter a sender name and a valid address on the selected notify domain.')
      config = { provider, domain, fromAddress, fromName: fromName.trim() }
    }
    else config = { ...config, provider }
    const batch = db.batch()
    batch.set(ref, config)
    batch.update(orgRef, { emailDelivery: config })
    await batch.commit()
  }
  const enabled = config.provider === 'cloudflare'
  const inherited = siteId && (site?.useOrganizationEmail || !domains.length)
  const domain = siteId && !inherited ? domains[0] : config.domain
  if (enabled && domain && (action === 'check' || action === 'save'))
    await checkDomain(db, orgId, domain, true)
  const current = enabled ? await resolveSender(db, orgId, site, siteId) : null
  let state = { status: enabled ? 'unconfigured' : 'disabled' }
  if (enabled && domain)
    state = await read(statusRef(db, orgId, domain)) || { status: 'unconfigured' }
  if (state.status === 'verified' && !current?.address.endsWith('@notify.' + domain))
    state = { status: 'unavailable', message: 'Check the published domain and its connection status.' }
  if (action === 'test') {
    const email = typeof recipient === 'string' ? recipient.trim() : ''
    if (email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email))
      throw new HttpsError('invalid-argument', 'Enter one valid recipient email address.')
    if (!current)
      throw new HttpsError('failed-precondition', 'Connect a Cloudflare sender domain before sending a test email.')
    try {
      await sendCloudflare(current, { to: [email], subject: 'Email delivery test', text: 'This test confirms email delivery from ' + current.address + '.' })
    }
    catch (error) {
      throw new HttpsError('unavailable', error.message)
    }
  }
  return { config, domains, domain, state, sender: current, inherited: Boolean(inherited) }
})
