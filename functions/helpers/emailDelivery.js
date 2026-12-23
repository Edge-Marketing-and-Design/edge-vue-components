const domainPattern = /^(?=.{1,245}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const domainName = value => String(value || '').trim().toLowerCase().replace(/^www\./, '')
const siteDomains = site => (Array.isArray(site?.domains) ? site.domains : []).map(domainName).filter(d => domainPattern.test(d))
const settingsRef = (db, orgId) => db.doc(`system/email-delivery:${orgId}`)
const statusRef = (db, orgId, domain) => db.doc(`system/email-domain:${orgId}:${domain}`)
const read = async ref => (await ref.get()).data()
const displayName = name => String(name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 100)

async function cloudflare(path, body) {
  const token = process.env.CLOUDFLARE_PAGES_API_TOKEN
  if (!token || !process.env.CF_ACCOUNT_ID || process.env.FUNCTIONS_EMULATOR === 'true')
    throw new Error('Cloudflare email is unavailable in this environment.')
  const response = await fetch('https://api.cloudflare.com/client/v4' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  })
  const json = await response.json()
  if (!response.ok || !json.success || !json.result)
    throw new Error(`Cloudflare email request failed (HTTP ${response.status}, code ${json.errors?.[0]?.code || 'unknown'}).`)
  return json.result
}

async function ownedSite(db, orgId, domain) {
  if (typeof domain !== 'string' || !domainPattern.test(domain)) return null
  const entry = await read(db.doc('domain-registry/' + domain))
  if (!entry?.siteId || entry.sitePath !== `organizations/${orgId}/published-site-settings/${entry.siteId}`) return null
  const site = await read(db.doc(entry.sitePath))
  if (!siteDomains(site).includes(domain)) return null
  return { site, siteId: entry.siteId, zone: entry.dnsZoneName || domain, active: entry.connectionStatus === 'active' }
}

async function checkDomain(db, orgId, domain, provision = false) {
  const owner = await ownedSite(db, orgId, domain)
  if (!owner) return { status: 'unavailable', message: 'Choose a domain connected to a published site.' }
  const ref = statusRef(db, orgId, domain)
  const name = 'notify.' + domain
  const checkedAt = Date.now()
  let result
  try {
    if (!owner.active) throw new Error('Connect and verify the website domain first.')
    const zone = domainName(owner.zone)
    if (zone !== domain && !domain.endsWith('.' + zone)) throw new Error('Check the Cloudflare zone for this domain.')
    const zones = await cloudflare('/zones?name=' + encodeURIComponent(zone) + '&account.id=' + process.env.CF_ACCOUNT_ID)
    const match = zones.find(item => item.name === zone && item.status === 'active')
    if (!match) throw new Error('The domain needs an active zone in this Cloudflare account.')
    const base = '/zones/' + match.id + '/email/sending/subdomains'
    const list = await cloudflare(base)
    let row = list.find(item => item.name === name)
    if (!row && provision) {
      const preview = await cloudflare(base + '/preview', { name })
      if (preview.errors?.some(error => !error.code.endsWith('.missing')))
        throw new Error('Resolve conflicting email DNS records in Cloudflare first.')
      row = await cloudflare(base, { name, preview_enabled: false })
    }
    if (!row?.enabled || !row.tag) throw new Error('Email sending is not enabled for this domain.')
    const dns = await cloudflare(base + '/' + row.tag + '/dns/status')
    if (dns.errors?.some(error => !error.code.endsWith('.missing')))
      throw new Error('Resolve conflicting email DNS records in Cloudflare first.')
    result = dns.status === 'ready'
      ? { status: 'verified', message: '' }
      : { status: 'pending', message: 'Waiting for Cloudflare to verify the email DNS records.' }
  }
  catch (error) {
    result = { status: 'failed', message: error.message }
  }
  const record = { ...result, checkedAt, siteId: owner.siteId }
  await db.runTransaction(async tx => {
    if (((await tx.get(ref)).data()?.checkedAt || 0) <= checkedAt) tx.set(ref, record)
  })
  return record
}

async function provisionSite(db, orgId, siteId) {
  const settings = await read(settingsRef(db, orgId))
  if (settings?.provider !== 'cloudflare') return
  const site = await read(db.doc(`organizations/${orgId}/published-site-settings/${siteId}`))
  const domain = siteDomains(site)[0]
  if (!domain || site.useOrganizationEmail) return
  const previous = await read(statusRef(db, orgId, domain))
  if (previous?.siteId === siteId && previous.status === 'verified' && Date.now() - previous.checkedAt < 86400000) return
  return checkDomain(db, orgId, domain, true)
}

async function resolveSender(db, orgId, site = null, siteId = '') {
  const config = await read(settingsRef(db, orgId))
  if (config?.provider !== 'cloudflare') return null
  const siteDomain = site?.useOrganizationEmail ? '' : siteDomains(site)[0]
  for (const domain of new Set([siteDomain, config.domain])) {
    if (!domain) continue
    const owner = await ownedSite(db, orgId, domain)
    if (!owner?.active) continue
    const useSite = siteDomain === domain && siteId === owner.siteId
    if (!useSite && domain !== config.domain) continue
    let state = await read(statusRef(db, orgId, domain))
    if (state?.siteId !== owner.siteId) continue
    const ttl = state.status === 'verified' ? 86400000 : 300000
    if (Date.now() - state.checkedAt > ttl)
      state = await checkDomain(db, orgId, domain)
    if (state.status === 'verified') {
      const from = useSite ? 'no-reply@notify.' + domain : config.fromAddress
      return { address: from, name: displayName(useSite && site.name || config.fromName) }
    }
  }
  return null
}

async function sendCloudflare(from, { to, subject, text, html, replyTo }) {
  if (to.length > 50) {
    for (let i = 0; i < to.length; i += 50)
      await sendCloudflare(from, { to: to.slice(i, i + 50), subject, text, html, replyTo })
    return { provider: 'cloudflare', status: 202 }
  }
  const result = await cloudflare('/accounts/' + process.env.CF_ACCOUNT_ID + '/email/sending/send', {
    from, to, subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}),
  })
  const accepted = new Set([...(result.delivered || []), ...(result.queued || [])].map(email => email.toLowerCase()))
  if (to.some(email => !accepted.has(email.toLowerCase())))
    throw new Error('Cloudflare did not accept all recipients. Check email activity before retrying.')
  return { provider: 'cloudflare', status: 202 }
}

async function sendEmail(db, { orgId, siteId, site, senderName, ...message }) {
  if (siteId && !site) site = await read(db.doc(`organizations/${orgId}/published-site-settings/${siteId}`))
  const sender = await resolveSender(db, orgId, site, siteId)
  // Select one transport before submitting. A timeout can follow a successful send.
  if (sender) return sendCloudflare(sender, message)
  const { SENDGRID_API_KEY, SENDGRID_FROM_EMAIL } = process.env
  if (!SENDGRID_API_KEY || !SENDGRID_FROM_EMAIL) throw new Error('No verified email sender is available.')
  const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + SENDGRID_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: message.to.map(email => ({ email })) }],
      from: { email: SENDGRID_FROM_EMAIL, name: senderName },
      ...(message.replyTo ? { reply_to: { email: message.replyTo } } : {}),
      subject: message.subject,
      content: [{ type: 'text/plain', value: message.text }, { type: 'text/html', value: message.html }],
      tracking_settings: { click_tracking: { enable: false, enable_text: false }, open_tracking: { enable: false } },
    }),
  })
  if (!response.ok) throw new Error('SendGrid rejected email (HTTP ' + response.status + ').')
  return { provider: 'sendgrid', status: response.status }
}

module.exports = { checkDomain, domainName, ownedSite, provisionSite, read, resolveSender, sendCloudflare, sendEmail, settingsRef, siteDomains, statusRef }
