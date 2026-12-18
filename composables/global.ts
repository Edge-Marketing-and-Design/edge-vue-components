import { isOrganizationDocument, organizationIdsForRoles } from './organizationStartup.mjs'

const route = useRoute()

const edgeState = reactive({
  currentOrganization: '',
  organizationDocPath: '',
  organizationSigningOut: false,
  organizations: [],
  changeTracker: {},
  user: null,
  userRoles: [],
  lastPaginatedDoc: null,
  subscribedStatus: null,
  showLeftPanel: {} as Record<string, boolean>,
  menuItems: [],
  isAdminCollections: [] as string[],
  redirectRoute: '',
  isEmulator: false,
  blockEditorTheme: '',
  blockEditorSite: '',
  cmsPageWithUnsavedChanges: null,
  devOverride: false,
})

const setOrganization = async (organization: string, edgeFirebase: any) => {
  if (organization) {
    edgeState.changeTracker = {}
    try {
      localStorage.setItem('organizationID', organization)
    }
    catch {
      // A blocked localStorage must not prevent selecting an organization.
    }
    edgeState.organizationDocPath = `organizations/${organization}`
    edgeState.currentOrganization = organization
    if (import.meta.env.VITE_FIREBASE_EMULATOR_FIRESTORE) {
      edgeState.isEmulator = true
    }
    await edgeFirebase.startUsersSnapshot(edgeState.organizationDocPath).catch((error: unknown) => {
      console.warn('Could not subscribe to organization users', error)
    })
  }
}

const showLeftPanel = (show: boolean) => {
  edgeState.showLeftPanel[route.path] = show
}

const getSubscribedStatus = (org: any) => {
  let isSubscribed = true
  let status = ''
  let description = ''
  let color = ''
  let icon = ''

  if (!org || !org.stripeSubscription) {
    isSubscribed = false
    status = 'Not Subscribed'
    description = 'No subscription found.'
    color = 'bg-red-900'
    icon = 'AlertCircle'
  }
  else {
    const subscription = org.stripeSubscription

    if (!subscription || subscription === 'canceled') {
      isSubscribed = false
      status = 'Canceled'
      description = 'The subscription has been canceled.'
      color = 'bg-red-600'
      icon = 'X'
    }
    else {
      switch (subscription) {
        case 'trialing':
          status = 'Trial'
          description = 'The subscription is currently in a trial period.'
          color = 'bg-green-600'
          icon = 'Check'
          break
        case 'active':
          status = 'Active'
          description = 'The subscription is in good standing.'
          color = 'bg-green-600'
          icon = 'Check'
          break
        case 'incomplete':
          status = 'Incomplete'
          description = 'A successful payment needs to be made within 23 hours to activate the subscription.'
          color = 'bg-amber-500'
          icon = 'Hourglass'
          break
        case 'incomplete_expired':
          status = 'Incomplete Expired'
          description = 'The initial payment on the subscription failed and no successful payment was made within 23 hours of creating the subscription.'
          color = 'bg-red-600'
          icon = 'AlertCircle'
          break
        case 'past_due':
          status = 'Past Due'
          description = 'Payment on the latest finalized invoice either failed or wasn’t attempted.'
          color = 'bg-red-600'
          icon = 'AlertCircle'
          break
        case 'unpaid':
          status = 'Unpaid'
          description = 'The latest invoice hasn’t been paid but the subscription remains in place.'
          color = 'bg-red-600'
          icon = 'AlertCircle'
          break
        case 'paused':
          status = 'Paused'
          description = 'The subscription has ended its trial period without a default payment method.'
          color = 'bg-amber-500'
          icon = 'PauseCircle'
          break
        default:
          status = 'Unknown'
          description = 'The subscription status is unknown.'
          color = 'bg-red-600'
          icon = 'AlertCircle'
          break
      }
    }
  }

  return {
    isSubscribed,
    status,
    description,
    color,
    icon,
  }
}

const isDarkMode = () => {
  if (window.matchMedia) {
    const darkMode = window.matchMedia('(prefers-color-scheme: dark)')
    return darkMode.matches
  }
  return false
}

const generateShortId = () => {
  return Math.random().toString(36).substr(2, 6)
}

const objHas = (obj: any, key: string): boolean => {
  if (obj === null || obj === undefined) {
    return false
  }
  return Object.prototype.hasOwnProperty.call(obj, key)
}

const getOrganizations = async (edgeFirebase: any) => {
  const { uid, loggedIn, roles } = edgeFirebase.user
  const ids = loggedIn ? organizationIdsForRoles(roles) : []
  const orgs = await Promise.all(ids.map(async (id) => {
    try {
      const cached = edgeFirebase.data?.[`organizations/${id}`]
      const org = isOrganizationDocument(cached, id) ? cached : await edgeFirebase.getDocData('organizations', id)
      if (!isOrganizationDocument(org, id))
        return null
      if (!isOrganizationDocument(cached, id) && edgeFirebase.user.loggedIn && edgeFirebase.user.uid === uid)
        edgeFirebase.startDocumentSnapshot('organizations', id).catch(() => {})
      return { ...org, name: org.name || 'Organization' }
    }
    catch {
      return null
    }
  }))
  if (edgeFirebase.user.uid === uid && edgeFirebase.user.loggedIn === loggedIn
    && ids.join('|') === (loggedIn ? organizationIdsForRoles(edgeFirebase.user.roles).join('|') : '')) {
    edgeState.organizations = orgs.filter(Boolean)
  }
}

const dupObject = (obj: any): any => {
  // console.log('Duplicating object:', obj)
  return JSON.parse(JSON.stringify(obj))
}

const currentOrganizationObject = computed(() => {
  const edgeFirebase: any = inject('edgeFirebase')
  if (edgeState.organizations.length > 0) {
    if (edgeState.currentOrganization && edgeFirebase?.data[`organizations/${edgeState.currentOrganization}`]) {
      return edgeFirebase?.data[`organizations/${edgeState.currentOrganization}`]
    }
  }
  return ''
})

const edgeRules = {
  forms: (value: any) => {
    if (!value.length) {
      return 'You must setup at least one form.'
    }
    return true
  },
  submits: (value: any) => {
    if (!value.length) {
      return 'You must setup at least one submit.'
    }
    return true
  },
  gptFunctionName: (value: string) => {
    const pattern = /^[a-zA-Z0-9_-]{1,64}$/
    return pattern.test(value) || 'The function name must be 1-64 characters and can only contain letters, numbers, underscores, and dashes.'
  },
  endpoint: (value: string) => {
    const urlPattern = /^https?:\/\/(?!:\/\/)([a-zA-Z0-9]+\.)?[a-zA-Z0-9][a-zA-Z0-9-]+(\.[a-zA-Z]{2,6})?(:\d{1,5})?(\/[^\s]*)?$/i
    if (!urlPattern.test(value)) {
      return `"${value}" is not a valid URL. The URL must include the protocol (http or https) and the path.`
    }
    return true
  },
  domains: (value: string) => {
    const domainPattern = /^https?:\/\/(?!:\/\/)([a-zA-Z0-9]+\.)?[a-zA-Z0-9][a-zA-Z0-9-]+(\.[a-zA-Z]{2,6})?(:\d{1,5})?$/i
    const localhostPattern = /^https?:\/\/localhost(:\d{1,5})?$/i
    const ipAddressPattern = /^https?:\/\/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d{1,5})?$/
    const domains = value.split(',')
    for (const domain of domains) {
      if (
        !domainPattern.test(domain)
              && !localhostPattern.test(domain)
              && !ipAddressPattern.test(domain)
      ) {
        return `"${domain}" is not a valid domain or IP address. The domain or IP address must include the protocol (http or https).`
      }
    }
    return true
  },
  required: (value: any) => {
    if (typeof value === 'string' && !value) {
      return 'This field is required.'
    }
    else if (Array.isArray(value) && value.length === 0) {
      return 'This field is required.'
    }
    else if (typeof value === 'object' && value !== null && Object.keys(value).length === 0) {
      return 'This field is required.'
    }
    else if (typeof value === 'boolean' && !value) {
      return 'This field is required.'
    }
    return true
  },
  email: (value: string) => {
    const pattern = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
    return pattern.test(value) || 'Invalid e-mail.'
  },
  emailOrField: (value: string) => {
    const pattern = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
    return pattern.test(value) || (value.startsWith('{{') && value.endsWith('}}')) || `Invalid e-mail or field. If you want to use a field, it must be wrapped in double curly braces, e.g. {{${value}}}`
  },
  toEmails: (value: string) => {
    const pattern = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
    const emails = value.split(',')
    for (const email of emails) {
      if (!pattern.test(email)) {
        return `"${email}" is not a valid email address`
      }
    }
    return true
  },
  emailsOrFields: (value: string) => {
    const pattern = /^(([^<>()[\]\\.,;:\s@"]+(\.[^<>()[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
    const emails = value.split(',')
    for (const email of emails) {
      if (!pattern.test(email) && !(email.startsWith('{{') && email.endsWith('}}'))) {
        return `"${email}" is not a valid email address or field. If you want to use a field, it must be wrapped in double curly braces, e.g. {{${email}}}`
      }
    }
    return true
  },
  password: (value: string) => {
    const pattern = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,}$/
    return pattern.test(value) || 'Password must have at least 8 characters, including uppercase and lowercase letters, numbers, and a special character'
  },
}

const edgeLogOut = async (edgeFirebase: any) => {
  edgeState.organizationSigningOut = true
  edgeState.currentOrganization = ''
  edgeState.organizationDocPath = ''
  edgeState.organizations = []
  edgeState.changeTracker = {}
  edgeState.user = null
  nextTick(async () => {
    await edgeFirebase.logOut()
    window.location.reload()
  })
}

const orgUserRoles = (orgId: string) => {
  orgId = orgId.replaceAll('/', '-')
  const orgPath = `organizations-${orgId}`
  const newData = JSON.parse(JSON.stringify(edgeState.userRoles))

  for (let i = 0; i < newData.length; i++) {
    const roles = newData[i].roles
    for (let j = 0; j < roles.length; j++) {
      const role = roles[j]
      role.collectionPath = role.collectionPath.replace(/organizationDocPath/g, orgPath)
    }
  }

  return newData
}

interface UserRoleType {
  name: string
  roles: { collectionPath: string; role: string }[]
}

interface RoleType {
  collectionPath: string
  role: string
}

const getRoleName = (roles: RoleType[], orgId: string) => {
  const userRoles: UserRoleType[] = orgUserRoles(orgId)
  for (const user of userRoles) {
    let match = true
    for (const userRole of user.roles) {
      if (!roles.some(role => role.collectionPath === userRole.collectionPath && role.role === userRole.role)) {
        match = false
        break
      }
    }
    if (match) {
      return user.name
    }
  }
  return 'Unknown'
}

const isAdminGlobal = (edgeFirebase: any) => computed(() => {
  const rootRole = edgeFirebase?.user?.roles.find((role: any) =>
    role.collectionPath === '-' && role.role === 'admin',
  )
  if (rootRole)
    return true

  const roleCompares = dupObject(edgeState.isAdminCollections)
  roleCompares.push(`organizations-${edgeState.currentOrganization}`)
  console.log('roles compare')
  console.log(roleCompares)
  for (const compare of roleCompares) {
    const orgRole = edgeFirebase?.user?.roles.find((role: any) =>
      role.collectionPath === compare.replaceAll('/', '-'),
    )
    if (orgRole && orgRole.role === 'admin') {
      return true
    }
  }
  return false
})

interface MenuItem {
  to: string
  icon?: string
  submenu?: SubMenuItem[]
}

interface SubMenuItem {
  to: string
  icon?: string
}

interface BestMatch {
  icon: string
  len: number
}

const iconFromMenu = (route: { path: string }): string => {
  const normalize = (p: string): string => {
    if (!p)
      return '/'
    const cleaned = p.replace(/\/+$/, '')
    return cleaned.length ? cleaned : '/'
  }

  const current = normalize(route.path)
  let best: BestMatch = { icon: 'LayoutDashboard', len: -1 }

  for (const item of (edgeState.menuItems || []) as MenuItem[]) {
    const parentTo = normalize(item.to)

    // 1) Exact submenu match first (wins even if sub.to === item.to)
    if (Array.isArray(item.submenu)) {
      for (const sub of item.submenu) {
        const subTo = normalize(sub.to)
        if (subTo === current) {
          return sub.icon || item.icon || 'LayoutDashboard'
        }
        // Track most specific submenu prefix match
        if (current.startsWith(subTo) && subTo.length > best.len) {
          best = { icon: sub.icon || item.icon || 'LayoutDashboard', len: subTo.length }
        }
      }
    }

    // 2) Exact parent match (only if no exact submenu already returned)
    if (parentTo === current) {
      return item.icon || 'LayoutDashboard'
    }

    // 3) Track most specific parent prefix match
    if (current.startsWith(parentTo) && parentTo.length > best.len) {
      best = { icon: item.icon || 'LayoutDashboard', len: parentTo.length }
    }
  }

  // 4) Fallback
  return best.icon
}
const toBool = (v: any): boolean => v === true || v === 'true' || v === 1 || v === '1'
const devOverrideEnabled = (): boolean => {
  return edgeState.devOverride === true
}

const syncDevOverride = () => {
  edgeState.devOverride = devOverrideEnabled()
}

const allowMenuItem = (item: any, isAdmin: boolean) => {
  const isDev = devOverrideEnabled()
  const adminOnly = toBool(item.adminOnly)
  const devOnly = toBool(item.devOnly)
  // console.log('allowMenuItem', { item, isAdmin, isDev, adminOnly, devOnly })
  const override = toBool(item.override)
  if (item.override !== undefined)
    return override
  if (adminOnly && !isAdmin)
    return false
  if (devOnly && !isDev)
    return false
  return true
}

const resolveCmsCollectionTokens = (input: any, currentSite: any = '', tokenContext: any = {}) => {
  const orgId = String(edgeState.currentOrganization || '')
  const siteId = String(currentSite || '')
  const routeLastSegment = String(tokenContext?.routeLastSegment || '')
  const pageId = String(tokenContext?.pageId || '')
  const postId = String(tokenContext?.postId || '')

  const replaceTokens = (raw: string) => {
    let resolved = raw
    if (orgId && resolved.includes('{orgId}'))
      resolved = resolved.replaceAll('{orgId}', orgId)
    if (siteId && resolved.includes('{siteId}'))
      resolved = resolved.replaceAll('{siteId}', siteId)
    if (routeLastSegment && resolved.includes('{routeLastSegment}'))
      resolved = resolved.replaceAll('{routeLastSegment}', routeLastSegment)
    if (pageId && resolved.includes('{pageId}'))
      resolved = resolved.replaceAll('{pageId}', pageId)
    if (postId && resolved.includes('{postId}'))
      resolved = resolved.replaceAll('{postId}', postId)
    return resolved
  }

  const walk = (value: any): any => {
    if (typeof value === 'string')
      return replaceTokens(value)
    if (Array.isArray(value))
      return value.map(item => walk(item))
    if (value && typeof value === 'object') {
      const out: Record<string, any> = {}
      for (const [key, child] of Object.entries(value))
        out[key] = walk(child)
      return out
    }
    return value
  }

  return walk(input)
}

const prepareCmsMetaForRuntime = (meta: any, currentSite: any = '', tokenContext: any = {}) => {
  const cloned = dupObject(meta || {})
  for (const field in cloned) {
    const cfg = cloned[field]
    if (!cfg || typeof cfg !== 'object')
      continue

    delete cfg.canonicalLookup

    if (cfg.queryItems && typeof cfg.queryItems === 'object')
      cfg.queryItems = resolveCmsCollectionTokens(cfg.queryItems, currentSite, tokenContext)

    if (typeof cfg.apiQuery === 'string')
      cfg.apiQuery = resolveCmsCollectionTokens(cfg.apiQuery, currentSite, tokenContext)

    if (!cfg.collection || typeof cfg.collection !== 'object')
      continue

    if (Array.isArray(cfg.collection.query))
      cfg.collection.query = resolveCmsCollectionTokens(cfg.collection.query, currentSite, tokenContext)

    if (typeof cfg.collection.uniqueKey === 'string')
      cfg.collection.uniqueKey = resolveCmsCollectionTokens(cfg.collection.uniqueKey, currentSite, tokenContext)

    if (cfg.collection.canonicalLookup && typeof cfg.collection.canonicalLookup === 'object' && typeof cfg.collection.canonicalLookup.key === 'string') {
      cfg.collection.canonicalLookup = {
        ...cfg.collection.canonicalLookup,
        key: resolveCmsCollectionTokens(cfg.collection.canonicalLookup.key, currentSite, tokenContext),
      }
    }
  }
  return cloned
}

// Loads each collection-backed field in `meta` into `value` through the
// cms-collectionData callable, which reads the records the public site shows
// (the KV mirror, with its query rules) under the editor's read rights.
const cmsCollectionData = async (edgeFirebase: any, value: any, meta: any, currentSite: any = '') => {
  const sources: Record<string, any> = {}
  for (const key in meta) {
    if (!meta[key]?.collection)
      continue
    const cfg = dupObject(meta[key])
    if (Array.isArray(cfg.collection.query))
      cfg.collection.query = resolveCmsCollectionTokens(cfg.collection.query, currentSite)
    if (typeof cfg.collection.uniqueKey === 'string')
      cfg.collection.uniqueKey = resolveCmsCollectionTokens(cfg.collection.uniqueKey, currentSite)
    if (cfg.collection.canonicalLookup?.key)
      cfg.collection.canonicalLookup.key = resolveCmsCollectionTokens(cfg.collection.canonicalLookup.key, currentSite)
    if (cfg.queryItems)
      cfg.queryItems = resolveCmsCollectionTokens(cfg.queryItems, currentSite)
    sources[key] = cfg
  }
  if (!Object.keys(sources).length)
    return value
  const response: any = await edgeFirebase.runFunction('cms-collectionData', {
    orgId: String(edgeState.currentOrganization || ''),
    siteId: String(currentSite || ''),
    sources,
  })
  const result = response?.data || response || {}
  for (const key of Object.keys(sources))
    value[key] = Array.isArray(result.values?.[key]) ? result.values[key] : []
  for (const source of result.sources || []) {
    if (source?.problem)
      console.warn('[cms] Data Source not loaded:', source.name, source.problem)
  }
  return value
}

const getImage = (file: any, type: string) => {
  const variants = Array.isArray(file?.cloudflareImageVariants)
    ? file.cloudflareImageVariants.filter((variant: any) => typeof variant === 'string' && variant.length)
    : []
  if (variants.length) {
    const normalizedType = (type || '').trim().toLowerCase()
    if (normalizedType) {
      const match = variants.find((variant: string) => variant.toLowerCase().endsWith(`/${normalizedType}`))
      if (match) {
        return match
      }
      const flexibleVariant = String(type || '').trim()
      const baseVariant = variants.find((variant: string) => variant.includes('imagedelivery.net/')) || variants[0]
      if (flexibleVariant && baseVariant && !/[/?#]/.test(flexibleVariant)) {
        return baseVariant.replace(/\/[^/]*$/, `/${flexibleVariant}`)
      }
    }
    return variants[0]
  }
  return file?.r2Url || ''
}

export const edgeGlobal = {
  edgeState,
  setOrganization,
  showLeftPanel,
  getSubscribedStatus,
  isDarkMode,
  generateShortId,
  objHas,
  getOrganizations,
  dupObject,
  currentOrganizationObject,
  edgeRules,
  edgeLogOut,
  orgUserRoles,
  getRoleName,
  isAdminGlobal,
  iconFromMenu,
  prepareCmsMetaForRuntime,
  cmsCollectionData,
  allowMenuItem,
  syncDevOverride,
  getImage,
}
