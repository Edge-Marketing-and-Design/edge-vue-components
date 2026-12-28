const { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } = require('node:crypto')
const { getAuth } = require('firebase-admin/auth')
const { defineSecret } = require('firebase-functions/params')
const { db, HttpsError, logger, onCall } = require('./config')
const { defaultTemplate, validateTemplate, renderTemplate, resolveContinueUrl } = require('./helpers/emailSignInTemplate')

const { domainName, ownedSite, read, sendEmail, settingsRef } = require('./helpers/emailDelivery')

async function siteBranding(orgId, site, defaults) {
  if (!site) return defaults
  let color = ''
  if (typeof site.theme === 'string' && validOrgId(site.theme)) {
    let theme = (await read(db.doc(`organizations/${orgId}/themes/${site.theme}`)))?.theme
    if (typeof theme === 'string') {
      try { theme = JSON.parse(theme) }
      catch { theme = null }
    }
    const primary = theme?.extend?.colors?.primary
    color = primary?.DEFAULT || primary
  }
  return {
    siteName: String(site.name || defaults.siteName).replace(/[\r\n]/g, ' ').slice(0, 100),
    siteLogo: /^https:\/\//i.test(site.logo || '') ? site.logo : '',
    siteColor: /^#[a-f0-9]{6}$/i.test(color) ? color : defaults.siteColor,
  }
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const linkLifetimeMs = 15 * 60 * 1000
const codeLifetimeMs = 5 * 60 * 1000
const maxCodeAttempts = 5
const normalizeEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : ''
const hash = value => createHash('sha256').update(value).digest('hex')

const validOrgId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const limits = () => db.collection('login-log-limits')

function hasOrgAdminRole(roles, orgId) {
  const scopes = ['-', `organizations-${orgId}`, `organizations-organizations-${orgId}`]
  return Object.values(roles || {}).some(role => String(role?.role || '').trim().toLowerCase() === 'admin'
    && scopes.includes(String(role?.collectionPath || '').trim()))
}

function createEmailSignIn({
  namespace = 'edge-sign-in',
  fixedOrgId = '',
  originOrganizations = {},
  origins = Object.keys(originOrganizations),
  senderName = 'Site sign-in',
  secretName = 'EDGE_SIGN_IN_CODE_SECRET',
  builtIn = defaultTemplate,
  enableDelivery = Boolean(origins.length),
} = {}) {
  const codeSecret = enableDelivery ? defineSecret(secretName) : null
  const templateRef = orgId => db.doc(`system/${namespace}-template:${orgId}`)
  const emailRef = (orgId, email) => limits().doc(`${namespace}-email-${hash(fixedOrgId ? email : `${orgId}:${email}`)}`)
  const orgForOrigin = origin => fixedOrgId || (
    Object.hasOwn(originOrganizations, origin) ? originOrganizations[origin] : ''
  )

  async function publishedOrigin(origin) {
    if (!origin || !/^https:\/\/[^/?#]+$/.test(origin)) return null
    let parsed
    try { parsed = new URL(origin) }
    catch { return null }
    if (parsed.origin !== origin || parsed.port || parsed.hostname.startsWith('www.www.')) return null
    const domain = domainName(parsed.hostname)
    if (!domain || domain.length > 245) return null
    const registry = await read(db.doc('domain-registry/' + domain))
    const orgId = registry?.orgId
    if (!validOrgId(orgId) || (fixedOrgId && orgId !== fixedOrgId)) return null
    const owner = await ownedSite(db, orgId, domain)
    if (!owner?.active) return null
    if (!origins.includes(origin)) {
      if (!registry.authEnabled || !owner.site.restrictedContent?.enabled || (await read(settingsRef(db, orgId)))?.provider !== 'cloudflare') return null
    }
    return { ...owner, orgId }
  }

  async function readTemplate(orgId) {
    const stored = (await templateRef(orgId).get()).data()
    return { ...builtIn, ...validateTemplate(stored || builtIn, builtIn) }
  }

  const template = onCall(async (request) => {
    const uid = request.auth?.uid
    if (!uid)
      throw new HttpsError('unauthenticated', 'Sign in to manage email templates.')
    if (request.data?.uid !== uid)
      throw new HttpsError('permission-denied', 'The requested user must match the signed-in user.')
    const orgId = request.data?.orgId
    const user = (await db.doc(`users/${uid}`).get()).data()
    if (!validOrgId(orgId) || (fixedOrgId && orgId !== fixedOrgId) || !hasOrgAdminRole(user?.roles, orgId))
      throw new HttpsError('permission-denied', 'Organization administrator access is required.')

    if (request.data.action === 'get')
      return readTemplate(orgId)
    if (request.data.action !== 'save')
      throw new HttpsError('invalid-argument', 'Choose a template action.')

    let fields
    try {
      fields = validateTemplate(request.data.template, builtIn)
    }
    catch (error) {
      throw new HttpsError('invalid-argument', error.message)
    }
    await templateRef(orgId).set({ ...fields, uid, last_updated: Date.now() })
    return { ...builtIn, ...fields }
  })

  async function reserveDelivery(orgId, email, ip) {
    const now = Date.now()
    const window = Math.floor(now / 3600000)
    const counters = [
      [emailRef(orgId, email), 5],
      [limits().doc(`${namespace}-ip-${hash(ip)}`), 30],
      [limits().doc(`${namespace}-global`), 300],
    ]
    return db.runTransaction(async (tx) => {
      const snapshots = await tx.getAll(...counters.map(([ref]) => ref))
      const counts = snapshots.map((snap) => {
        const data = snap.data()
        return data?.window === window ? data.count : 0
      })
      if (counters.some(([, limit], index) => counts[index] >= limit))
        return false
      counters.forEach(([ref], index) => tx.set(ref, {
        window,
        count: counts[index] + 1,
        expiresAt: new Date(now + 2 * 86400000),
      }, { merge: true }))
      return true
    })
  }

  async function findAccount(auth, email) {
    try {
      return await auth.getUserByEmail(email)
    }
    catch (error) {
      if (error.code !== 'auth/user-not-found')
        throw error
      return null
    }
  }

  async function isAudienceRegistration(orgId, stagedRef, staged, email, read = ref => ref.get()) {
    if (!staged || staged.isTemplate || staged.disabled || normalizeEmail(staged.meta?.email) !== email)
      return false
    const siteRolePrefix = `organizations-${orgId}-sites-`
    const paths = Object.entries(staged.roles || {})
      .filter(([path]) => path.startsWith(siteRolePrefix) && path.includes('-audience-users-'))
    if (fixedOrgId)
      return paths.length > 0
    for (const [path, role] of paths) {
      if (role?.role !== 'user')
        continue
      const relative = path.slice(siteRolePrefix.length)
      const separator = relative.lastIndexOf('-audience-users-')
      const siteId = relative.slice(0, separator)
      const audienceId = relative.slice(separator + '-audience-users-'.length)
      if (!validOrgId(siteId) || !validOrgId(audienceId))
        continue
      const ref = db.doc(`organizations/${orgId}/sites/${siteId}/audience-users/${audienceId}`)
      const audience = (await read(ref)).data()
      if (audience?.stagedUserId === stagedRef.id && normalizeEmail(audience.email) === email
        && !['paused', 'revoked'].includes(String(audience.status || '').trim().toLowerCase()))
        return true
    }
    return false
  }

  const registrationRef = code => typeof code === 'string' && /^[\w-]{1,128}$/.test(code) ? db.doc(`staged-users/${code}`) : null
  const needsFirebaseLink = account => account && (!account.emailVerified || account.multiFactor?.enrolledFactors?.length)

  async function resolveRegistration(orgId, email, code, account) {
    if (account && (await db.doc(`users/${account.uid}`).get()).exists)
      return ''
    if (!code && account) {
      const reservation = await db.doc(`private-restricted-registration-email-index/${encodeURIComponent(email)}`).get()
      code = reservation.data()?.docId
    }
    const ref = registrationRef(code)
    const staged = (await ref?.get())?.data()
    const authorized = await isAudienceRegistration(orgId, ref, staged, email)
    return authorized && (!staged.userId || staged.userId === account?.uid) ? code : ''
  }

  function getCodeSecret() {
    const secret = codeSecret.value()
    if (!secret || secret.length < 32)
      throw new HttpsError('unavailable', 'Sign-in codes are temporarily unavailable.')
    return secret
  }

  function digestCode(secret, linkDigest, code) {
    return createHmac('sha256', secret).update(`${namespace}-code:${linkDigest}:${code}`).digest('hex')
  }

  async function createLink(orgId, email, continueUrl, uid, registrationCode, secret) {
    const proof = randomBytes(32).toString('base64url')
    const code = secret ? String(randomInt(0, 1000000)).padStart(6, '0') : ''
    const digest = hash(proof)
    const now = Date.now()
    const link = new URL(continueUrl)
    const fragment = new URLSearchParams({ [namespace]: proof })
    if (link.hash)
      fragment.set('return-hash', link.hash)
    link.hash = fragment.toString()
    await emailRef(orgId, email).set({
      challenge: {
        digest,
        expires: now + linkLifetimeMs,
        uid,
        registrationCode,
        codeDigest: code ? digestCode(secret, digest, code) : null,
        codeExpires: code ? now + codeLifetimeMs : null,
        codeAttempts: 0,
      },
    }, { merge: true })
    return { link: link.href, code }
  }

  if (!enableDelivery)
    return { template }

  const send = onCall({ timeoutSeconds: 30, secrets: [codeSecret] }, async (request) => {
    const data = request.data || {}
    const email = normalizeEmail(data.email)
    const emulator = process.env.FUNCTIONS_EMULATOR === 'true'
    let origin
    try { origin = new URL(data.continueUrl).origin }
    catch { origin = '' }
    const published = await publishedOrigin(origin)
    const url = resolveContinueUrl(data.continueUrl, published ? [origin] : origins, emulator)
    const configuredOrgId = orgForOrigin(origin)
    const wrongOwner = published && configuredOrgId && published.orgId !== configuredOrgId
    const orgId = url && !wrongOwner && (configuredOrgId || published?.orgId)
    const owner = published?.orgId === orgId ? published : null
    if (email.length > 254 || !emailPattern.test(email))
      throw new HttpsError('invalid-argument', 'Enter a valid email address.')
    if (!url || !validOrgId(orgId))
      throw new HttpsError('invalid-argument', 'This page is outside the configured sign-in origins.', { reason: 'unsupported-origin' })

    if (emulator && !process.env.FIREBASE_AUTH_EMULATOR_HOST)
      throw new HttpsError('failed-precondition', 'Start the Auth emulator to test sign-in email delivery.')

    let step = 'rate limit'
    try {
      const supportsCode = data.includeCode === true
      const secret = supportsCode ? getCodeSecret() : null
      const accepted = supportsCode ? { success: true, supportsCode: true } : { success: true }
      if (!await reserveDelivery(orgId, email, request.rawRequest?.ip || 'unknown'))
        throw new HttpsError('resource-exhausted', 'Please wait before requesting another sign-in link.')
      step = 'account check'
      const auth = getAuth()
      const account = await findAccount(auth, email)
      if (account?.disabled)
        return accepted
      const registrationCode = await resolveRegistration(orgId, email, data.registrationCode, account)
      if (!account && !registrationCode)
        return accepted
      step = 'template load'
      const template = await readTemplate(orgId)
      step = 'link generation'
      const delivery = needsFirebaseLink(account)
        ? { link: await auth.generateSignInWithEmailLink(email, { url, handleCodeInApp: true }), code: '' }
        : await createLink(orgId, email, url, account?.uid || '', registrationCode, secret)
      if (!emulator) {
        step = 'mail delivery'
        const branding = await siteBranding(orgId, owner?.site, builtIn.sampleData)
        const message = renderTemplate(template, delivery.link, delivery.code, branding)
        await sendEmail(db, {
          orgId, site: owner?.site, siteId: owner?.siteId, to: [email], senderName, ...message,
        })
      }
      return emulator ? { ...accepted, emulatorLink: delivery.link, ...(delivery.code && { emulatorCode: delivery.code }) } : accepted
    }
    catch (error) {
      if (error instanceof HttpsError)
        throw error
      logger.warn('Email sign-in email failed', { step })
      throw new HttpsError('unavailable', 'Sign-in email delivery is temporarily unavailable.')
    }
  })

  const invalidLink = () => new HttpsError('failed-precondition', 'This sign-in link is expired, already used, or does not match that email. Request a new link or check the email address.')
  const invalidCode = () => new HttpsError('failed-precondition', 'This code is incorrect, expired, or already used. Check your email or request a new code.')
  const codeLimit = () => new HttpsError('resource-exhausted', 'Too many incorrect codes. Use the link in your email or request a new code.')
  const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  const matchesDigest = (expected, candidate) => validDigest(expected)
    && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(candidate, 'hex'))
  const codeAvailable = challenge => challenge?.codeExpires > Date.now() && validDigest(challenge.codeDigest)

  const redeem = onCall({ timeoutSeconds: 30, secrets: [codeSecret] }, async (request) => {
    if (process.env.FUNCTIONS_EMULATOR === 'true' && !process.env.FIREBASE_AUTH_EMULATOR_HOST)
      throw new HttpsError('failed-precondition', 'Start the Auth emulator to test sign-in link redemption.')
    const email = normalizeEmail(request.data?.email)
    const proof = request.data?.proof
    const code = request.data?.code
    const viaCode = code !== undefined
    const invalid = viaCode ? invalidCode : invalidLink
    const origin = request.rawRequest?.get?.('origin')
    const configuredOrgId = orgForOrigin(origin)
    const published = await publishedOrigin(origin)
    const orgId = configuredOrgId || published?.orgId
    if (!validOrgId(orgId) || (published && published.orgId !== orgId))
      throw invalid()
    if (email.length > 254 || !emailPattern.test(email))
      throw invalid()
    if (viaCode ? (proof !== undefined || typeof code !== 'string' || !/^\d{6}$/.test(code)) : (typeof proof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof)))
      throw invalid()

    try {
      const ref = emailRef(orgId, email)
      const challenge = (await ref.get()).data()?.challenge
      if (!(challenge?.expires > Date.now()) || !validDigest(challenge.digest))
        throw invalid()
      const candidate = viaCode ? digestCode(getCodeSecret(), challenge.digest, code) : hash(proof)
      if (viaCode) {
        const failed = await db.runTransaction(async (tx) => {
          const current = (await tx.get(ref)).data()?.challenge
          if (current?.digest !== challenge.digest || !codeAvailable(current))
            throw invalid()
          if (current.codeAttempts >= maxCodeAttempts)
            throw codeLimit()
          if (matchesDigest(current.codeDigest, candidate))
            return false
          tx.update(ref, { 'challenge.codeAttempts': current.codeAttempts + 1 })
          return true
        })
        if (failed)
          throw invalid()
      }
      else if (!matchesDigest(challenge.digest, candidate)) {
        throw invalid()
      }

      const auth = getAuth()
      let account = await findAccount(auth, email)
      if (account?.disabled || needsFirebaseLink(account) || (challenge.uid && challenge.uid !== account?.uid))
        throw invalid()
      if (request.auth?.uid && request.auth.uid !== account?.uid)
        throw new HttpsError('failed-precondition', 'Sign out of the current account before continuing.')

      const stagedRef = registrationRef(challenge.registrationCode)
      if (!account && !stagedRef)
        throw invalid()
      // Consume the shared request before creating an account or issuing a session.
      await db.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data()?.challenge
        if (current?.digest !== challenge.digest || !(current.expires > Date.now()))
          throw invalid()
        if (viaCode && !codeAvailable(current))
          throw invalid()
        if (viaCode && current.codeAttempts >= maxCodeAttempts)
          throw codeLimit()
        if (stagedRef) {
          const staged = (await tx.get(stagedRef)).data()
          if (!await isAudienceRegistration(orgId, stagedRef, staged, email, ref => tx.get(ref))
            || (staged.userId && staged.userId !== account?.uid))
            throw invalid()
        }
        tx.set(ref, { challenge: null }, { merge: true })
      })

      if (!account) {
        try {
          account = await auth.createUser({ email, emailVerified: true })
        }
        catch (error) {
          if (error.code !== 'auth/email-already-exists')
            throw error
          account = await findAccount(auth, email)
          if (!account || account.disabled || needsFirebaseLink(account))
            throw invalid()
        }
      }

      let registered = false
      if (stagedRef) {
        registered = await db.runTransaction(async (tx) => {
          const userRef = db.doc(`users/${account.uid}`)
          const [stagedSnap, profile] = await tx.getAll(stagedRef, userRef)
          const staged = stagedSnap.data()
          if (!await isAudienceRegistration(orgId, stagedRef, staged, email, ref => tx.get(ref))
            || (staged.userId && staged.userId !== account.uid))
            throw invalid()
          if (profile.exists && profile.data().stagedDocId !== stagedRef.id)
            throw invalid()
          if (staged.userId === account.uid)
            return !profile.exists
          tx.set(db.doc(`rule-helpers/${account.uid}`), {
            uid: account.uid,
            'edge-assignment-helper': { permissionType: 'roles' },
          }, { merge: true })
          tx.update(stagedRef, { uid: account.uid, userId: account.uid, last_updated: Date.now() })
          return true
        })
      }
      return { token: await auth.createCustomToken(account.uid), registered }
    }
    catch (error) {
      if (error instanceof HttpsError)
        throw error
      logger.warn('Email sign-in link redemption failed')
      throw new HttpsError('unavailable', 'Sign-in could not be completed. Request a new sign-in link.')
    }
  })

  return { template, send, redeem }
}

module.exports = { createEmailSignIn, validOrgId }
