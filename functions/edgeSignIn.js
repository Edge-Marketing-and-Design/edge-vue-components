const { createEmailSignIn, validOrgId } = require('./emailSignInService')

function configuredOrigins() {
  const raw = process.env.EDGE_SIGN_IN_ORIGIN_ORGS?.trim()
  if (!raw)
    return {}
  const settings = JSON.parse(raw)
  if (!settings || typeof settings !== 'object' || Array.isArray(settings))
    throw new Error('EDGE_SIGN_IN_ORIGIN_ORGS must map website origins to organization IDs.')
  for (const [key, orgId] of Object.entries(settings)) {
    const url = new URL(key)
    const loopback = process.env.FUNCTIONS_EMULATOR === 'true'
      && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.origin !== key || (!loopback && url.protocol !== 'https:') || !validOrgId(orgId))
      throw new Error('EDGE_SIGN_IN_ORIGIN_ORGS requires exact HTTPS origins and valid organization IDs.')
  }
  return settings
}

module.exports = createEmailSignIn({
  originOrganizations: configuredOrigins(),
  senderName: process.env.EDGE_SIGN_IN_FROM_NAME?.trim() || 'Site sign-in',
})
