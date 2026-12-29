<script setup lang="js">
import { CheckCircle2, CircleAlert, Eye, Loader2, RefreshCw } from 'lucide-vue-next'
import { googleAnalyticsIdProblem, isMissingGoogleAnalytics, normalizeAnalyticsEvents, normalizeSiteDomainSettings, sitesSharingGoogleAnalytics } from '../../lib/cmsOperations'

const props = defineProps({
  splashTheme: { type: [Object, String], default: null },
  sitemapPages: { type: Object, default: () => ({}) },
  showSitemaps: {
    type: Boolean,
    default: false,
  },
  settings: {
    type: Object,
    required: true,
  },
  themeOptions: {
    type: Array,
    default: () => [],
  },
  userOptions: {
    type: Array,
    default: () => [],
  },
  hasUsers: {
    type: Boolean,
    default: false,
  },
  showUsers: {
    type: Boolean,
    default: false,
  },
  showThemeFields: {
    type: Boolean,
    default: true,
  },
  isAdmin: {
    type: Boolean,
    default: false,
  },
  siteReviewEnabled: { type: Boolean, default: undefined },
  siteReviewBusy: Boolean,
  siteReviewError: { type: String, default: '' },
  enableMediaPicker: {
    type: Boolean,
    default: false,
  },
  siteId: {
    type: String,
    default: '',
  },
  organizationSites: {
    type: Object,
    default: () => ({}),
  },
  // Off for theme defaults: an Analytics ID belongs to one site.
  showGoogleAnalyticsId: {
    type: Boolean,
    default: true,
  },
  domainError: {
    type: String,
    default: '',
  },
  settingsOpen: {
    type: Boolean,
    default: true,
  },
  contactSpamOnly: {
    type: Boolean,
    default: false,
  },
  plainBrandingFields: {
    type: Boolean,
    default: false,
  },
  editableContactSpamContexts: {
    type: Boolean,
    default: false,
  },
  themeContactSpamDefaults: {
    type: Object,
    default: null,
  },
  contactSpamHasPersistedValue: {
    type: Boolean,
    default: true,
  },
  contactSpamTargetType: {
    type: String,
    default: 'site',
  },
  contactSpamTargetId: {
    type: String,
    default: '',
  },
  showContactSpamContextPush: {
    type: Boolean,
    default: false,
  },
  contactSpamContextPushLoading: {
    type: Boolean,
    default: false,
  },
  contactSpamContextPushMessage: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['pushContactSpamContexts', 'update:siteReviewEnabled'])
const edgeFirebase = inject('edgeFirebase')
const { createContactSpamDefaults, createDefaults: createSiteSettingsDefaults } = useSiteSettingsTemplate()

const state = reactive({
  logoPickerOpen: false,
  logoLightPickerOpen: false,
  brandLogoDarkPickerOpen: false,
  brandLogoLightPickerOpen: false,
  faviconPickerOpen: false,
  appIconPickerOpen: false,
  iconPreviewOpen: false,
  contactSpamInstruction: '',
  contactSpamGenerating: false,
  contactSpamError: '',
  contactSpamHydratedFromFallback: false,
  contactSpamUserEdited: false,
  contactSpamHydrationKey: '',
})

const chooseAppIconFromPreview = async () => {
  state.iconPreviewOpen = false
  await nextTick()
  state.appIconPickerOpen = true
}

const CONTACT_SPAM_THRESHOLD_BY_LABEL = {
  lenient: 0.9,
  normal: 0.75,
  strict: 0.6,
}

const siteSettingsDefaults = createSiteSettingsDefaults()

const contactSpamStrictnessItems = [
  { value: 'lenient', label: 'Lenient' },
  { value: 'normal', label: 'Normal' },
  { value: 'strict', label: 'Strict' },
]

const contactSpamModeItems = [
  { value: 'block', label: 'Block' },
  { value: 'flag', label: 'Flag' },
]

const brandingFields = [
  { key: 'logo', label: 'Dark logo URL', placeholder: 'https://...' },
  { key: 'logoLight', label: 'Light logo URL', placeholder: 'https://...' },
  { key: 'favicon', label: 'Favicon URL', placeholder: 'https://...' },
  { key: 'appIcon', label: 'App icon URL', placeholder: 'https://...' },
]

const brandFields = [
  { key: 'brandLogoDark', label: 'Dark brand logo URL', placeholder: 'https://...' },
  { key: 'brandLogoLight', label: 'Light brand logo URL', placeholder: 'https://...' },
]

const showAppearanceTab = computed(() => props.showThemeFields)
const activeSettingsTab = ref('general')
const showSitemapsTab = computed(() => props.showSitemaps)
watch(showSitemapsTab, (visible) => {
  if (!visible && activeSettingsTab.value === 'sitemaps')
    activeSettingsTab.value = 'seo'
})

const normalizeContactSpamSettings = (value, fallback = createContactSpamDefaults()) => {
  const source = (value && typeof value === 'object' && !Array.isArray(value)) ? value : {}
  const fallbackSource = (fallback && typeof fallback === 'object' && !Array.isArray(fallback))
    ? fallback
    : createContactSpamDefaults()
  const defaults = createContactSpamDefaults()
  const threshold = Number(source.blockThreshold ?? fallbackSource.blockThreshold ?? defaults.blockThreshold)
  const mode = ['block', 'flag'].includes(source.mode)
    ? source.mode
    : (['block', 'flag'].includes(fallbackSource.mode) ? fallbackSource.mode : defaults.mode)
  return {
    enabled: source.enabled ?? fallbackSource.enabled ?? defaults.enabled,
    mode,
    blockThreshold: Number.isFinite(threshold) ? threshold : defaults.blockThreshold,
    allowedInquiryContext: String(source.allowedInquiryContext ?? fallbackSource.allowedInquiryContext ?? defaults.allowedInquiryContext),
    blockedInquiryContext: String(source.blockedInquiryContext ?? fallbackSource.blockedInquiryContext ?? defaults.blockedInquiryContext),
  }
}

const getContactSpamFallback = () => normalizeContactSpamSettings(props.themeContactSpamDefaults)
const isContactSpamSettingsObject = value => !!(value && typeof value === 'object' && !Array.isArray(value))
const serializeContactSpamSettings = value => JSON.stringify(normalizeContactSpamSettings(value))

const markContactSpamEdited = () => {
  state.contactSpamHydratedFromFallback = false
  state.contactSpamUserEdited = true
}

const assignContactSpamSettings = (next) => {
  const current = props.settings.contactSpam
  if (isContactSpamSettingsObject(current)) {
    if (serializeContactSpamSettings(current) !== serializeContactSpamSettings(next))
      Object.assign(current, next)
    return current
  }
  Reflect.set(props.settings, 'contactSpam', next)
  return props.settings.contactSpam
}

const ensureContactSpamSettings = () => {
  if (!props.settings || typeof props.settings !== 'object')
    return normalizeContactSpamSettings()
  const current = props.settings.contactSpam
  const hasPersistedOrEditedSettings = isContactSpamSettingsObject(current) && (props.contactSpamHasPersistedValue || state.contactSpamUserEdited)
  const shouldUseFallback = !hasPersistedOrEditedSettings || state.contactSpamHydratedFromFallback
  const next = shouldUseFallback
    ? normalizeContactSpamSettings({}, getContactSpamFallback())
    : normalizeContactSpamSettings(current, getContactSpamFallback())
  const hydrationKey = JSON.stringify({
    persisted: props.contactSpamHasPersistedValue,
    edited: state.contactSpamUserEdited,
    fallback: shouldUseFallback,
    next,
  })
  if (state.contactSpamHydrationKey === hydrationKey && isContactSpamSettingsObject(current))
    return current

  state.contactSpamHydrationKey = hydrationKey
  state.contactSpamHydratedFromFallback = shouldUseFallback
  return assignContactSpamSettings(next)
}

const contactSpamSettings = computed(() => {
  if (isContactSpamSettingsObject(props.settings?.contactSpam))
    return props.settings.contactSpam
  return normalizeContactSpamSettings({}, getContactSpamFallback())
})

const contactSpamStrictness = computed({
  get: () => {
    const threshold = Number(contactSpamSettings.value?.blockThreshold)
    if (threshold >= 0.85)
      return 'lenient'
    if (threshold <= 0.65)
      return 'strict'
    return 'normal'
  },
  set: (value) => {
    const key = String(value || 'normal')
    markContactSpamEdited()
    ensureContactSpamSettings().blockThreshold = CONTACT_SPAM_THRESHOLD_BY_LABEL[key] ?? CONTACT_SPAM_THRESHOLD_BY_LABEL.normal
  },
})

const contactSpamMode = computed({
  get: () => contactSpamSettings.value?.mode || 'block',
  set: (value) => {
    const mode = value === 'flag' ? 'flag' : 'block'
    markContactSpamEdited()
    ensureContactSpamSettings().mode = mode
  },
})

const updateContactSpamContexts = async () => {
  const instruction = String(state.contactSpamInstruction || '').trim()
  if (!instruction) {
    state.contactSpamError = 'Enter instructions for how AI should adjust the contexts.'
    return
  }
  if (!edgeFirebase?.runFunction) {
    state.contactSpamError = 'Cloud Functions are not available.'
    return
  }
  const orgId = String(edgeGlobal?.edgeState?.currentOrganization || '').trim()
  if (!orgId) {
    state.contactSpamError = 'Organization is not loaded.'
    return
  }

  state.contactSpamGenerating = true
  state.contactSpamError = ''
  try {
    const current = ensureContactSpamSettings()
    const response = await edgeFirebase.runFunction('cms-updateContactSpamContexts', {
      uid: edgeFirebase.user?.uid,
      orgId,
      targetType: props.contactSpamTargetType,
      targetId: props.contactSpamTargetId || props.siteId || '',
      instruction,
      contactSpam: current,
    }, { timeout: 120000 })
    const result = response?.data || {}
    markContactSpamEdited()
    current.allowedInquiryContext = String(result.allowedInquiryContext || current.allowedInquiryContext || '')
    current.blockedInquiryContext = String(result.blockedInquiryContext || current.blockedInquiryContext || '')
    state.contactSpamInstruction = ''
  }
  catch (error) {
    state.contactSpamError = error?.message || 'Unable to update contact spam contexts.'
  }
  finally {
    state.contactSpamGenerating = false
  }
}

const pushContactSpamContexts = () => {
  emit('pushContactSpamContexts', {
    allowedInquiryContext: contactSpamSettings.value.allowedInquiryContext,
    blockedInquiryContext: contactSpamSettings.value.blockedInquiryContext,
  })
}

const themeOptionsMap = computed(() => {
  const map = new Map()
  for (const option of props.themeOptions) {
    if (option?.value)
      map.set(option.value, option)
  }
  return map
})

const isLightName = (value) => {
  if (!value)
    return false
  return String(value).toLowerCase().includes('light')
}

const previewBackgroundClass = value => (isLightName(value) ? 'bg-neutral-900/90' : 'bg-neutral-100')

const themeItemsForAllowed = (allowed, current) => {
  const base = props.themeOptions || []
  const allowedList = Array.isArray(allowed) ? allowed.filter(Boolean) : []
  if (allowedList.length) {
    const allowedSet = new Set(allowedList)
    const filtered = base.filter(option => allowedSet.has(option.value))
    if (current && !allowedSet.has(current)) {
      const currentOption = themeOptionsMap.value.get(current)
      if (currentOption)
        filtered.push(currentOption)
    }
    return filtered
  }

  if (current) {
    const currentOption = themeOptionsMap.value.get(current)
    return currentOption ? [currentOption] : []
  }

  return []
}

const menuPositionOptions = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
]

const domainError = computed(() => String(props.domainError || '').trim())
const serverPagesProject = ref('')
const domainRegistry = ref({})
const loadingDomainRegistry = ref(false)
const domainLookupError = ref('')
const domainRegistryInFlight = new Set()
const hasLoadedDomainRegistry = ref(false)
const retryingDomainSync = reactive({})
const retryingWebAnalytics = ref(false)
const pagesProject = computed(() => String(serverPagesProject.value || '').trim())
const pagesDomain = computed(() => (pagesProject.value ? `${pagesProject.value}.pages.dev` : '(CLOUDFLARE_PAGES_PROJECT).pages.dev'))
const forwardApexEnabled = computed({
  get: () => props.settings?.forwardApex !== false,
  set: (value) => {
    props.settings.forwardApex = !!value
  },
})
const trackingConsentEnabled = computed({
  get: () => props.settings?.trackingConsentEnabled !== false,
  set: (value) => {
    Reflect.set(props.settings, 'trackingConsentEnabled', !!value)
  },
})
const trackingConsentMessage = computed({
  get: () => {
    const value = String(props.settings?.trackingConsentMessage || '').trim()
    return value || siteSettingsDefaults.trackingConsentMessage
  },
  set: (value) => {
    Reflect.set(props.settings, 'trackingConsentMessage', String(value || ''))
  },
})

const hasGoogleAnalyticsId = computed(() => !!String(props.settings?.trackingGoogleAnalytics || '').trim())
const googleAnalyticsProblem = computed(() => googleAnalyticsIdProblem(props.settings?.trackingGoogleAnalytics))
const googleAnalyticsMissing = computed(() => isMissingGoogleAnalytics(props.settings))
const googleAnalyticsSharedWith = computed(() => sitesSharingGoogleAnalytics(props.settings, props.organizationSites, props.siteId))
const googleAnalyticsOff = computed({
  get: () => props.settings?.trackingGoogleAnalyticsOff === true,
  set: (value) => {
    Reflect.set(props.settings, 'trackingGoogleAnalyticsOff', !!value)
  },
})
const analyticsEvents = computed(() => normalizeAnalyticsEvents(props.settings?.analyticsEvents))
// Turning the master switch off keeps the category values; nothing is sent
// while it is off.
const analyticsEventSwitch = key => computed({
  get: () => analyticsEvents.value[key],
  set: (value) => {
    Reflect.set(props.settings, 'analyticsEvents', { ...analyticsEvents.value, [key]: !!value })
  },
})
const analyticsEventsEnabled = analyticsEventSwitch('enabled')
const analyticsEventForms = analyticsEventSwitch('forms')
const analyticsEventContactClicks = analyticsEventSwitch('contactClicks')
const analyticsEventAccountSignUps = analyticsEventSwitch('accountSignUps')
const analyticsEventShares = analyticsEventSwitch('shares')
const analyticsEventCategoriesDisabled = computed(() => !analyticsEventsEnabled.value || (props.showGoogleAnalyticsId && !hasGoogleAnalyticsId.value))

const normalizeDomain = (value) => {
  if (!value)
    return ''
  let normalized = String(value).trim().toLowerCase()
  if (!normalized)
    return ''
  if (normalized.includes('://')) {
    try {
      normalized = new URL(normalized).host
    }
    catch {
      normalized = normalized.split('://').pop() || normalized
    }
  }
  normalized = normalized.split('/')[0] || ''
  if (normalized.includes(':') && !normalized.startsWith('[')) {
    normalized = normalized.split(':')[0] || ''
  }
  return normalized.replace(/\.+$/g, '')
}

const isIpv4Address = (value) => {
  const parts = String(value || '').split('.')
  if (parts.length !== 4)
    return false
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part))
      return false
    const num = Number(part)
    return num >= 0 && num <= 255
  })
}

const isIpv6Address = (value) => {
  const normalized = String(value || '').toLowerCase()
  if (!normalized.includes(':'))
    return false
  return /^[0-9a-f:]+$/.test(normalized)
}

const isIpAddress = value => isIpv4Address(value) || isIpv6Address(value)

const shouldDisplayDomainDnsRecords = (domain) => {
  if (!domain)
    return false
  if (domain.includes('localhost'))
    return false
  if (isIpAddress(domain))
    return false
  if (domain.endsWith('.dev'))
    return false
  return true
}

const getCloudflareApexDomain = (domain) => {
  if (!domain)
    return ''
  if (domain.startsWith('www.'))
    return domain.slice(4)
  return domain
}

const getCloudflarePagesDomain = (domain) => {
  if (!domain)
    return ''
  if (domain.startsWith('www.'))
    return domain
  return `www.${domain}`
}

const updateSiteDomains = (domains) => {
  Object.assign(props.settings, normalizeSiteDomainSettings({ ...props.settings, domains }))
}

const normalizedDomains = computed(() => normalizeSiteDomainSettings(props.settings).domains)

const dnsEligibleDomains = computed(() => normalizedDomains.value.filter(shouldDisplayDomainDnsRecords))
const NO_CANONICAL_DOMAIN_VALUE = '__no_forward__'
const canonicalDomainOptions = computed(() => [
  { value: NO_CANONICAL_DOMAIN_VALUE, label: 'No forward' },
  ...dnsEligibleDomains.value.map(domain => ({
    value: domain,
    label: props.settings?.forwardApex !== false && !domain.startsWith('www.')
      ? `${domain} (serves at www.${domain})`
      : domain,
  })),
])
const showCanonicalDomain = computed(() => dnsEligibleDomains.value.length > 1)
const updateCanonicalDomain = (value) => {
  const nextValue = value === NO_CANONICAL_DOMAIN_VALUE ? '' : normalizeDomain(value)
  if (props.settings?.canonicalDomain !== nextValue)
    Reflect.set(props.settings, 'canonicalDomain', nextValue)
}

const normalizeCanonicalDomain = () => {
  if (!dnsEligibleDomains.value.length)
    return
  const hasSavedValue = Object.prototype.hasOwnProperty.call(props.settings || {}, 'canonicalDomain')
  const current = normalizeSiteDomainSettings(props.settings).canonicalDomain || ''
  if (hasSavedValue && current === '')
    return
  if (!dnsEligibleDomains.value.includes(current))
    Reflect.set(props.settings, 'canonicalDomain', dnsEligibleDomains.value[0] || '')
  else if (props.settings.canonicalDomain !== current)
    Reflect.set(props.settings, 'canonicalDomain', current)
}

const organizationId = computed(() => String(edgeGlobal?.edgeState?.currentOrganization || '').trim())
const shouldShowDomainRegistryLoading = computed(() => {
  if (!normalizedDomains.value.length)
    return false
  return loadingDomainRegistry.value || !hasLoadedDomainRegistry.value
})
const DOMAIN_REGISTRY_POLL_MS = 15000
let domainRegistryPollCount = 0
let domainRegistryPollTimer = null

const buildFallbackDomainEntry = (domain) => {
  const apexDomain = getCloudflareApexDomain(domain)
  const wwwDomain = getCloudflarePagesDomain(apexDomain)
  const target = pagesDomain.value
  const hasTarget = !!String(target || '').trim()
  return {
    domain,
    apexDomain,
    wwwDomain,
    apexAttempted: false,
    apexAdded: false,
    dnsSyncAttempted: false,
    dnsSyncSucceeded: false,
    dnsSyncError: '',
    apexError: '',
    dnsGuidance: 'We will try to update DNS automatically after publishing. If not, add the records below with your DNS provider.',
    dnsRecords: {
      target,
      www: {
        type: 'CNAME',
        name: 'www',
        host: wwwDomain,
        value: target,
        enabled: hasTarget,
      },
      apex: {
        type: 'CNAME',
        name: '@',
        host: apexDomain,
        value: target,
        enabled: false,
      },
    },
  }
}

const domainDnsEntries = computed(() => {
  return dnsEligibleDomains.value.map((domain) => {
    const fallback = buildFallbackDomainEntry(domain)
    const value = domainRegistry.value?.[domain] || {}
    const dnsRecords = {
      ...fallback.dnsRecords,
      ...(value.dnsRecords || {}),
      www: {
        ...fallback.dnsRecords.www,
        ...(value?.dnsRecords?.www || {}),
      },
      apex: {
        ...fallback.dnsRecords.apex,
        ...(value?.dnsRecords?.apex || {}),
      },
    }
    const apexAdded = value?.apexAdded === true
    const dnsSyncSucceeded = value?.dnsSyncSucceeded === true
    const dnsSyncAttempted = value?.dnsSyncAttempted === true
    const dnsSyncError = String(value?.dnsSyncError || '').trim()
    return {
      ...fallback,
      ...value,
      dnsRecords,
      apexAdded,
      apexAttempted: value?.apexAttempted === true,
      apexError: String(value?.apexError || '').trim(),
      dnsSyncAttempted,
      dnsSyncSucceeded,
      dnsSyncError,
      dnsGuidance: String(value?.dnsGuidance || '').trim()
        || (dnsSyncSucceeded ? '' : fallback.dnsGuidance),
    }
  })
})

const domainRetryTarget = computed(() => {
  const errored = domainDnsEntries.value.find(entry =>
    String(entry?.dnsSyncError || entry?.wwwError || entry?.apexError || '').trim(),
  )
  return errored?.domain || domainDnsEntries.value[0]?.domain || ''
})

const isRetryingDomainSync = domain => Boolean(retryingDomainSync[normalizeDomain(domain)])

const parseFunctionError = (error, fallback = 'Request failed.') => {
  const message = String(
    error?.message
    || error?.details?.message
    || error?.details
    || fallback,
  ).trim()
  return message || fallback
}

const fetchDomainRegistry = async (options = {}) => {
  const { background = false } = options
  const lookupKey = `${props.siteId}:${organizationId.value}:${normalizedDomains.value.join('|')}`
  if (!edgeFirebase?.runFunction || domainRegistryInFlight.has(lookupKey))
    return
  domainRegistryInFlight.add(lookupKey)
  const domains = normalizedDomains.value
  if (!background)
    loadingDomainRegistry.value = true
  try {
    const response = await edgeFirebase.runFunction('cms-getCloudflarePagesProject', {
      orgId: organizationId.value,
      siteId: props.siteId || '',
      domains,
    })
    if (lookupKey !== `${props.siteId}:${organizationId.value}:${normalizedDomains.value.join('|')}`)
      return
    domainLookupError.value = ''
    serverPagesProject.value = String(response?.data?.project || '').trim()
    const nextRegistry = response?.data?.domainRegistry
    if (domains.length && nextRegistry && typeof nextRegistry === 'object')
      domainRegistry.value = nextRegistry
    else
      domainRegistry.value = {}
    hasLoadedDomainRegistry.value = true
  }
  catch {
    if (lookupKey !== `${props.siteId}:${organizationId.value}:${normalizedDomains.value.join('|')}`)
      return
    domainLookupError.value = 'Unable to check domain status. Check again or reopen these settings.'
    hasLoadedDomainRegistry.value = true
  }
  finally {
    domainRegistryInFlight.delete(lookupKey)
    if (!background)
      loadingDomainRegistry.value = false
  }
}

const retryDomainSync = async (domain) => {
  const normalizedDomain = normalizeDomain(domain)
  const orgId = organizationId.value
  const siteId = String(props.siteId || '').trim()
  const uid = String(edgeFirebase?.user?.uid || '').trim()
  if (!normalizedDomain || !orgId || !siteId || !uid)
    return

  retryingDomainSync[normalizedDomain] = true
  try {
    const response = await edgeFirebase.runFunction('cms-retrySiteDomainSync', {
      uid,
      orgId,
      siteId,
      domain: normalizedDomain,
    })
    const allClear = response?.data?.allClear === true
    edgeFirebase?.toast?.success?.(
      allClear
        ? `Domain connection verified for ${normalizedDomain}.`
        : `Checked ${normalizedDomain}. Review its connection status below.`,
    )
    await fetchDomainRegistry()
    startDomainRegistryPolling()
  }
  catch (error) {
    edgeFirebase?.toast?.error?.(parseFunctionError(error, 'Unable to retry DNS sync.'))
  }
  finally {
    retryingDomainSync[normalizedDomain] = false
  }
}

const retryWebAnalytics = async () => {
  const orgId = organizationId.value
  const siteId = String(props.siteId || '').trim()
  const uid = String(edgeFirebase?.user?.uid || '').trim()
  if (!orgId || !siteId || !uid)
    return
  retryingWebAnalytics.value = true
  try {
    await edgeFirebase.runFunction('siteWebAnalytics-retrySiteWebAnalytics', { uid, orgId, siteId }, { timeout: 300000 })
    edgeFirebase?.toast?.success?.('Cloudflare Web Analytics synchronization completed.')
    await fetchDomainRegistry()
  }
  catch (error) {
    edgeFirebase?.toast?.error?.(parseFunctionError(error, 'Unable to synchronize Cloudflare Web Analytics.'))
  }
  finally {
    retryingWebAnalytics.value = false
  }
}

const stopDomainRegistryPolling = () => {
  if (domainRegistryPollTimer) {
    clearInterval(domainRegistryPollTimer)
    domainRegistryPollTimer = null
  }
}

const startDomainRegistryPolling = () => {
  stopDomainRegistryPolling()
  if (!props.settingsOpen)
    return
  if (!normalizedDomains.value.length)
    return
  domainRegistryPollCount = 0
  domainRegistryPollTimer = setInterval(async () => {
    await fetchDomainRegistry({ background: true })
    domainRegistryPollCount++
    if (domainRegistryPollCount >= 10 || (domainRegistryPollCount >= 2 && domainDnsEntries.value.every(entry => entry.connectionStatus === 'active')))
      stopDomainRegistryPolling()
  }, DOMAIN_REGISTRY_POLL_MS)
}

watch(() => `${props.siteId}:${organizationId.value}:${normalizedDomains.value.join('|')}`, async () => {
  hasLoadedDomainRegistry.value = false
  await fetchDomainRegistry()
  startDomainRegistryPolling()
})

watch(() => props.settingsOpen, async (open) => {
  if (open) {
    hasLoadedDomainRegistry.value = false
    await fetchDomainRegistry()
    startDomainRegistryPolling()
  }
  else {
    stopDomainRegistryPolling()
  }
}, { immediate: true })

onBeforeUnmount(() => {
  stopDomainRegistryPolling()
})

watch(() => props.settings?.forwardApex, (value) => {
  if (value === undefined)
    props.settings.forwardApex = true
}, { immediate: true })

watch(() => `${normalizedDomains.value.join('|')}:${String(props.settings?.canonicalDomain ?? '__missing__')}`, () => {
  normalizeCanonicalDomain()
}, { immediate: true })

watch(() => [
  props.settings,
  props.contactSpamHasPersistedValue,
  JSON.stringify(props.themeContactSpamDefaults || null),
], () => {
  ensureContactSpamSettings()
}, { immediate: true })
</script>

<template>
  <div v-if="props.contactSpamOnly" class="space-y-4">
    <edge-cms-boolean-card
      v-model="contactSpamSettings.enabled"
      name="contactSpamEnabled"
      label="Contact Spam Classifier"
      class="w-full"
      checked-label="Enabled"
      unchecked-label="Disabled"
      @update:model-value="markContactSpamEdited"
    >
      Check contact form messages against the allowed and blocked context before accepting them.
    </edge-cms-boolean-card>
    <edge-shad-select
      v-model="contactSpamMode"
      name="contactSpamMode"
      label="When Spam Is Detected"
      class="w-full"
      :items="contactSpamModeItems"
      item-title="label"
      item-value="value"
      description="Block rejects spam submissions. Flag allows the submission but marks it for review."
    />
    <edge-shad-select
      v-model="contactSpamStrictness"
      name="contactSpamStrictness"
      label="Strictness"
      class="w-full"
      :items="contactSpamStrictnessItems"
      item-title="label"
      item-value="value"
      :description="`Saved block threshold: ${contactSpamSettings.blockThreshold}`"
    />
    <edge-shad-textarea
      v-model="state.contactSpamInstruction"
      name="contactSpamInstruction"
      label="AI Context Instructions"
      placeholder="Tell AI how to adjust the allowed and blocked contact form context for this site."
      class="min-h-[88px]"
      :disabled="state.contactSpamGenerating"
    />
    <div class="flex items-center gap-3">
      <edge-shad-button
        type="button"
        :disabled="state.contactSpamGenerating || !state.contactSpamInstruction.trim()"
        @click="updateContactSpamContexts"
      >
        <Loader2 v-if="state.contactSpamGenerating" class="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
        Update Context
      </edge-shad-button>
      <p v-if="state.contactSpamError" class="text-sm text-destructive">
        {{ state.contactSpamError }}
      </p>
    </div>
    <p v-if="!props.editableContactSpamContexts" class="text-sm text-muted-foreground">
      Allowed and blocked contexts are generated by AI and cannot be edited directly. Describe the change above, to update the contexts.
    </p>
    <p v-else class="text-sm text-muted-foreground">
      Edit the contexts directly, or describe a change above to have AI update them.
    </p>
    <div v-if="props.showContactSpamContextPush" class="rounded-md border border-amber-200 bg-amber-50 p-3 space-y-2 text-sm text-amber-900">
      <div>
        Copy only the allowed and blocked contexts to every site settings document and every published site settings document.
      </div>
      <edge-shad-button
        type="button"
        variant="outline"
        class="bg-white"
        :disabled="props.contactSpamContextPushLoading"
        @click="pushContactSpamContexts"
      >
        <Loader2 v-if="props.contactSpamContextPushLoading" class="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
        Push Contexts to Sites
      </edge-shad-button>
      <p v-if="props.contactSpamContextPushMessage" class="text-xs">
        {{ props.contactSpamContextPushMessage }}
      </p>
    </div>
    <div class="space-y-2">
      <label for="contactSpamAllowedInquiryContextOnly" class="text-sm font-medium text-foreground">Allowed Inquiry Context</label>
      <textarea
        id="contactSpamAllowedInquiryContextOnly"
        v-model="contactSpamSettings.allowedInquiryContext"
        :readonly="!props.editableContactSpamContexts"
        class="w-full min-h-[140px] rounded-md border border-input bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
        @input="markContactSpamEdited"
      />
    </div>
    <div class="space-y-2">
      <label for="contactSpamBlockedInquiryContextOnly" class="text-sm font-medium text-foreground">Blocked Inquiry Context</label>
      <textarea
        id="contactSpamBlockedInquiryContextOnly"
        v-model="contactSpamSettings.blockedInquiryContext"
        :readonly="!props.editableContactSpamContexts"
        class="w-full min-h-[140px] rounded-md border border-input bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
        @input="markContactSpamEdited"
      />
    </div>
  </div>
  <Tabs v-else v-model="activeSettingsTab" class="w-full" default-value="general">
    <TabsList aria-label="Site settings sections" class="cms-site-settings-tabs mt-3 grid h-auto w-full gap-1 rounded-md border border-border bg-slate-100 p-1 dark:bg-slate-900" style="grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr))">
      <TabsTrigger value="general" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        General
      </TabsTrigger>
      <TabsTrigger value="domains" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Domains
      </TabsTrigger>
      <TabsTrigger v-if="showAppearanceTab" value="appearance" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Appearance
      </TabsTrigger>
      <TabsTrigger value="branding" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Branding
      </TabsTrigger>
      <TabsTrigger value="splash-screen" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Splash Screen
      </TabsTrigger>
      <TabsTrigger value="seo" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        SEO
      </TabsTrigger>
      <TabsTrigger v-if="showSitemapsTab" value="sitemaps" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Sitemaps
      </TabsTrigger>
      <TabsTrigger value="tracking" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Tracking
      </TabsTrigger>
      <TabsTrigger value="contact-spam" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Spam
      </TabsTrigger>
      <TabsTrigger value="social" class="min-h-9 w-full min-w-0 whitespace-normal rounded-sm px-3 py-2 text-sm leading-snug text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground data-[state=active]:bg-slate-800 data-[state=active]:text-white data-[state=active]:shadow-sm dark:data-[state=active]:bg-slate-100 dark:data-[state=active]:text-slate-900">
        Socials
      </TabsTrigger>
    </TabsList>
    <TabsContent value="general" class="pt-4 space-y-4">
      <edge-shad-input
        v-model="props.settings.name"
        name="name"
        label="Name"
        placeholder="Enter name"
        class="w-full"
      />
      <edge-shad-input
        v-model="props.settings.contactEmail"
        name="contactEmail"
        label="Contact Email"
        placeholder="name@example.com"
        class="w-full"
      />
      <edge-shad-input
        v-model="props.settings.contactPhone"
        name="contactPhone"
        type="tel"
        label="Contact Phone"
        placeholder="(555) 555-5555"
        :mask-options="{ mask: '(###) ###-####' }"
        class="w-full"
      />
      <edge-shad-select-tags
        v-if="props.showUsers && props.hasUsers && props.isAdmin"
        v-model="props.settings.users"
        :items="props.userOptions"
        name="users"
        label="Users"
        item-title="label"
        item-value="value"
        placeholder="Select users"
        class="w-full"
        :multiple="true"
        :allow-additions="false"
      />
      <edge-cms-boolean-card
        v-if="props.isAdmin"
        v-model="props.settings.showMembersTab"
        name="showMembersTab"
        label="Show Members Tab"
        class="w-full"
        checked-label="Visible"
        unchecked-label="Hidden"
      >
        Show or hide the Members tab for this site.
      </edge-cms-boolean-card>
      <p v-else-if="props.showUsers" class="text-sm text-muted-foreground">
        No organization users available for this site.
      </p>
      <template v-if="props.isAdmin && props.siteReviewEnabled !== undefined">
        <edge-cms-boolean-card
          :key="props.siteReviewError || 'site-review-mode'"
          :model-value="props.siteReviewEnabled"
          :disabled="props.siteReviewBusy"
          name="hubSiteReviewMode"
          label="Put site in review mode"
          class="w-full"
          @update:model-value="emit('update:siteReviewEnabled', $event)"
        >
          Show Site Review in the site header and Review in the page preview. This applies immediately in the Hub and does not publish the site.
        </edge-cms-boolean-card>
      </template>
      <p v-if="props.isAdmin && props.siteReviewError" role="alert" class="text-sm text-destructive">
        {{ props.siteReviewError }}
      </p>
    </TabsContent>
    <TabsContent value="domains" class="pt-4 space-y-4">
      <edge-shad-tags
        :model-value="props.settings.domains"
        @update:model-value="updateSiteDomains"
        name="domains"
        label="Domains"
        placeholder="example.com (www is managed automatically)"
        class="w-full"
      />
      <p class="text-xs text-muted-foreground">
        Enter the domain without www. Both versions are connected automatically. Other subdomains are kept as entered.
      </p>
      <edge-shad-select
        v-if="showCanonicalDomain"
        :model-value="normalizeDomain(props.settings.canonicalDomain) || NO_CANONICAL_DOMAIN_VALUE"
        name="canonicalDomain"
        label="Forward all sites to"
        class="w-full"
        :items="canonicalDomainOptions"
        item-title="label"
        item-value="value"
        description="Redirect every other configured domain to this canonical domain. Choose No forward to let each domain serve the site."
        @update:model-value="updateCanonicalDomain"
      />
      <div class="rounded-lg border border-border/60 bg-muted/40 p-4 space-y-3">
        <edge-cms-boolean-card
          v-model="forwardApexEnabled"
          name="forwardApex"
          label="Forward Apex (non-www) domains to www"
          class="w-full"
          checked-label="Forwarding On"
          unchecked-label="Forwarding Off"
        >
          Use a single canonical host (www) to avoid duplicate URLs and consolidate SEO signals.
        </edge-cms-boolean-card>
        <p class="text-xs text-amber-700 dark:text-amber-300">
          Warning: if your DNS provider already redirects www to non-www, this can create a redirect loop.
        </p>
      </div>
      <Alert v-if="domainError" variant="destructive">
        <CircleAlert class="h-4 w-4" />
        <div class="flex items-start justify-between gap-3">
          <AlertTitle>Domain error</AlertTitle>
          <edge-shad-button
            v-if="domainRetryTarget"
            type="button"
            size="sm"
            variant="outline"
            class="h-8 gap-2 border-red-200 bg-white/80 text-red-700 hover:bg-red-50"
            :disabled="isRetryingDomainSync(domainRetryTarget)"
            @click="retryDomainSync(domainRetryTarget)"
          >
            <Loader2 v-if="isRetryingDomainSync(domainRetryTarget)" class="h-3.5 w-3.5 animate-spin" />
            <RefreshCw v-else class="h-3.5 w-3.5" />
            Check again
          </edge-shad-button>
        </div>
        <AlertDescription class="text-sm">
          {{ domainError }}
        </AlertDescription>
      </Alert>
      <div class="rounded-lg border border-border/60 bg-muted/40 p-4 space-y-3">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold text-foreground">
            Domain DNS records
          </div>
          <div class="text-xs text-muted-foreground">
            Target: <span class="font-mono">{{ pagesDomain }}</span>
          </div>
        </div>
        <div class="flex items-center justify-between gap-3">
          <p class="text-sm text-muted-foreground">
            Cloudflare Web Analytics is enabled automatically for eligible proxied domains.
          </p>
          <edge-shad-button
            type="button"
            size="sm"
            variant="outline"
            class="h-8 gap-2"
            :disabled="retryingWebAnalytics"
            @click="retryWebAnalytics"
          >
            <Loader2 v-if="retryingWebAnalytics" class="h-3.5 w-3.5 animate-spin" />
            <RefreshCw v-else class="h-3.5 w-3.5" />
            Sync Analytics
          </edge-shad-button>
        </div>
        <p class="text-sm text-muted-foreground">
          Records are listed for each domain.
        </p>
        <p v-if="domainLookupError" class="text-sm text-red-700" role="alert">{{ domainLookupError }}</p>
        <p v-if="shouldShowDomainRegistryLoading" class="text-xs text-muted-foreground">
          Waiting for latest domain sync results...
        </p>
        <div v-if="!domainDnsEntries.length" class="text-sm text-muted-foreground italic">
          Add at least one valid domain to see DNS records.
        </div>
        <div
          v-for="entry in domainDnsEntries"
          :key="entry.domain"
          class="rounded-md border border-border/50 bg-background/70 p-3 space-y-3"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="text-sm font-semibold text-foreground font-mono">
              {{ entry.domain }}
            </div>
            <div class="flex items-center gap-2 text-xs">
              <span
                v-if="entry.webAnalytics?.status"
                class="inline-flex items-center gap-1 rounded px-2 py-1"
                :class="entry.webAnalytics.status === 'enabled'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'"
              >
                Analytics: {{ entry.webAnalytics.status }}
              </span>
              <span
                v-if="entry.dnsSyncSucceeded"
                class="inline-flex items-center gap-1 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2 py-1"
              >
                <CheckCircle2 class="h-3 w-3" aria-hidden="true" />
                DNS updated automatically
              </span>
              <span
                v-else
                class="inline-flex items-center gap-1 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2 py-1"
              >
                <CircleAlert class="h-3 w-3" aria-hidden="true" />
                Manual DNS needed
              </span>
              <edge-shad-button
                v-if="entry.dnsEligible"
                type="button"
                size="sm"
                variant="outline"
                class="h-7 gap-1.5 px-2 text-[11px]"
                :disabled="isRetryingDomainSync(entry.domain)"
                @click="retryDomainSync(entry.domain)"
              >
                <Loader2 v-if="isRetryingDomainSync(entry.domain)" class="h-3 w-3 animate-spin" />
                <RefreshCw v-else class="h-3 w-3" />
                Retry
              </edge-shad-button>
            </div>
          </div>
          <div class="rounded border p-3 text-sm" :class="entry.connectionStatus === 'failed' || entry.connectionError ? 'border-red-300 bg-red-50 text-red-800' : entry.connectionStatus === 'active' ? 'border-green-300 bg-green-50 text-green-800' : entry.connectionStatus === 'pending' ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-border bg-muted text-muted-foreground'" role="status">
            <p class="font-semibold">{{ entry.connectionStatus === 'failed' || entry.connectionError ? 'Domain connection needs attention' : entry.connectionStatus === 'active' ? 'Domain active' : entry.connectionStatus === 'pending' ? 'Awaiting Cloudflare verification' : 'Domain verification status unavailable' }}</p>
            <p>www: {{ entry.wwwStatus || 'unknown' }} · Root: {{ entry.apexStatus || 'unknown' }}</p>
            <p v-if="entry.connectionError || entry.wwwError || entry.apexError" class="break-words">{{ entry.connectionError || entry.wwwError || entry.apexError }}</p>
            <p v-if="entry.connectionCheckedAt" class="mt-1 text-xs">Last checked {{ new Date(entry.connectionCheckedAt).toLocaleString() }}</p>
          </div>
          <div class="space-y-2 text-sm">
            <div class="grid grid-cols-[70px_1fr] gap-3">
              <div class="text-muted-foreground">
                CNAME
              </div>
              <div class="font-mono">
                {{ entry?.dnsRecords?.www?.name || 'www' }} → {{ entry?.dnsRecords?.www?.value || pagesDomain }}
              </div>
            </div>
            <div class="grid grid-cols-[70px_1fr] gap-3">
              <div class="text-muted-foreground">
                CNAME
              </div>
              <div class="font-mono">
                {{ entry?.dnsRecords?.apex?.name || '@' }} → {{ entry?.dnsRecords?.apex?.value || pagesDomain }}
              </div>
            </div>
          </div>
          <p v-if="entry.dnsSyncError" class="text-xs text-amber-700 dark:text-amber-300">
            {{ entry.dnsSyncError }}
          </p>
          <p v-if="!entry.apexAdded" class="text-xs text-muted-foreground">
            To use {{ entry.apexDomain }}, set up forwarding from {{ entry.apexDomain }} to {{ entry.wwwDomain }} with your DNS provider.
          </p>
          <p v-if="entry.dnsGuidance" class="text-xs text-muted-foreground">
            {{ entry.dnsGuidance }}
          </p>
        </div>
      </div>
    </TabsContent>
    <TabsContent v-if="showAppearanceTab" value="appearance" class="pt-4 space-y-4">
      <edge-shad-select-tags
        v-if="props.showThemeFields && props.isAdmin"
        :model-value="Array.isArray(props.settings.allowedThemes) ? props.settings.allowedThemes : []"
        name="allowedThemes"
        label="Allowed Themes"
        placeholder="Select allowed themes"
        class="w-full"
        :items="props.themeOptions"
        item-title="label"
        item-value="value"
        @update:model-value="(value) => {
          const normalized = Array.isArray(value) ? value : []
          props.settings.allowedThemes = normalized
          if (normalized.length && !normalized.includes(props.settings.theme)) {
            props.settings.theme = normalized[0] || ''
          }
        }"
      />
      <edge-shad-select
        v-if="props.showThemeFields"
        :model-value="props.settings.theme || ''"
        name="theme"
        label="Theme"
        placeholder="Select a theme"
        class="w-full"
        :items="themeItemsForAllowed(props.settings.allowedThemes, props.settings.theme)"
        item-title="label"
        item-value="value"
        @update:model-value="value => (props.settings.theme = value || '')"
      />
      <!-- <edge-shad-select
        :model-value="props.settings.menuPosition || ''"
        name="menuPosition"
        label="Menu Position"
        placeholder="Select menu position"
        class="w-full"
        :items="menuPositionOptions"
        item-title="label"
        item-value="value"
        @update:model-value="value => (props.settings.menuPosition = value || '')"
      /> -->
    </TabsContent>
    <TabsContent value="branding" class="pt-4 space-y-4">
      <div class="flex items-center justify-between gap-3">
        <p class="text-xs text-muted-foreground">Site logos, favicon and installed-app artwork.</p>
        <edge-shad-button type="button" variant="outline" size="sm" class="shrink-0 gap-1.5" @click="state.iconPreviewOpen = true">
          <Eye class="h-3.5 w-3.5" />
          Preview icons
        </edge-shad-button>
      </div>
      <p class="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        For favicons and app icons, upload a high-resolution original, ideally at least 512 pixels on its longest side. This provides detail for the smaller generated sizes. Square artwork works best, but is not required. Avoid tiny, pre-sized favicons.
      </p>
      <Dialog v-model:open="state.iconPreviewOpen">
        <edge-cms-branding-icon-preview
          v-if="state.iconPreviewOpen"
          :settings="props.settings"
          :can-choose-app-icon="props.enableMediaPicker && Boolean(props.siteId) && !props.plainBrandingFields"
          @choose-app-icon="chooseAppIconFromPreview"
        />
      </Dialog>

      <template v-if="props.plainBrandingFields">
        <div
          v-for="field in brandingFields"
          :key="field.key"
          class="space-y-2"
        >
          <label :for="`plain-${field.key}`" class="text-sm font-medium text-foreground">
            {{ field.label }}
          </label>
          <input
            :id="`plain-${field.key}`"
            v-model="props.settings[field.key]"
            type="url"
            :placeholder="field.placeholder"
            class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
        </div>
        <div v-if="props.isAdmin" class="space-y-4 border border-dashed rounded-lg p-4">
          <div class="text-sm font-semibold text-foreground">
            Umbrella Brand
          </div>
          <div
            v-for="field in brandFields"
            :key="field.key"
            class="space-y-2"
          >
            <label :for="`plain-${field.key}`" class="text-sm font-medium text-foreground">
              {{ field.label }}
            </label>
            <input
              :id="`plain-${field.key}`"
              v-model="props.settings[field.key]"
              type="url"
              :placeholder="field.placeholder"
              class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
          </div>
        </div>
      </template>
      <template v-else>
        <div v-if="props.enableMediaPicker && props.siteId" class="space-y-2">
          <label class="text-sm font-medium text-foreground flex items-center justify-between">
            Dark logo
            <edge-shad-button
              type="button"
              variant="link"
              class="px-0 h-auto text-sm"
              @click="state.logoPickerOpen = true"
            >
              Select logo
            </edge-shad-button>
          </label>
          <div class="flex items-center gap-4">
            <div v-if="props.settings.logo" class="flex items-center gap-3">
              <img
                :src="props.settings.logo"
                alt="Logo preview"
                class="max-h-16 max-w-[220px] h-auto w-auto rounded-md border border-border object-contain" :class="[previewBackgroundClass(props.settings.logo)]"
              >
              <edge-shad-button
                type="button"
                variant="ghost"
                class="h-8"
                @click="props.settings.logo = ''"
              >
                Remove
              </edge-shad-button>
            </div>
            <span v-else class="text-sm text-muted-foreground italic">No logo selected</span>
          </div>
          <Dialog v-model:open="state.logoPickerOpen">
            <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
              <DialogHeader>
                <DialogTitle>Select Dark Logo</DialogTitle>
                <DialogDescription />
              </DialogHeader>
              <edge-cms-media-manager
                :site="props.siteId"
                :select-mode="true"
                :default-tags="['Logos']"
                @select="(url) => {
                  props.settings.logo = url
                  state.logoPickerOpen = false
                }"
              />
            </DialogContent>
          </Dialog>
        </div>
        <edge-shad-input
          v-else
          v-model="props.settings.logo"
          name="logo"
          label="Dark logo URL"
          placeholder="https://..."
          class="w-full"
        />
        <div v-if="props.enableMediaPicker && props.siteId" class="space-y-2">
          <label class="text-sm font-medium text-foreground flex items-center justify-between">
            Light logo
            <edge-shad-button
              type="button"
              variant="link"
              class="px-0 h-auto text-sm"
              @click="state.logoLightPickerOpen = true"
            >
              Select logo
            </edge-shad-button>
          </label>
          <div class="flex items-center gap-4">
            <div v-if="props.settings.logoLight" class="flex items-center gap-3">
              <img
                :src="props.settings.logoLight"
                alt="Light logo preview"
                class="max-h-16 max-w-[220px] h-auto w-auto rounded-md border border-border object-contain" :class="[previewBackgroundClass(props.settings.logoLight)]"
              >
              <edge-shad-button
                type="button"
                variant="ghost"
                class="h-8"
                @click="props.settings.logoLight = ''"
              >
                Remove
              </edge-shad-button>
            </div>
            <span v-else class="text-sm text-muted-foreground italic">No light logo selected</span>
          </div>
          <Dialog v-model:open="state.logoLightPickerOpen">
            <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
              <DialogHeader>
                <DialogTitle>Select Light Logo</DialogTitle>
                <DialogDescription />
              </DialogHeader>
              <edge-cms-media-manager
                :site="props.siteId"
                :select-mode="true"
                :default-tags="['Logos']"
                @select="(url) => {
                  props.settings.logoLight = url
                  state.logoLightPickerOpen = false
                }"
              />
            </DialogContent>
          </Dialog>
        </div>
        <edge-shad-input
          v-else
          v-model="props.settings.logoLight"
          name="logoLight"
          label="Light logo URL"
          placeholder="https://..."
          class="w-full"
        />
        <div v-if="props.isAdmin" class="space-y-4 border border-dashed rounded-lg p-4">
          <div class="text-sm font-semibold text-foreground">
            Umbrella Brand
          </div>
          <div v-if="props.enableMediaPicker && props.siteId" class="space-y-2">
            <label class="text-sm font-medium text-foreground flex items-center justify-between">
              Dark brand logo
              <edge-shad-button
                type="button"
                variant="link"
                class="px-0 h-auto text-sm"
                @click="state.brandLogoDarkPickerOpen = true"
              >
                Select logo
              </edge-shad-button>
            </label>
            <div class="flex items-center gap-4">
              <div v-if="props.settings.brandLogoDark" class="flex items-center gap-3">
                <img
                  :src="props.settings.brandLogoDark"
                  alt="Brand dark logo preview"
                  class="max-h-16 max-w-[220px] h-auto w-auto rounded-md border border-border object-contain" :class="[previewBackgroundClass(props.settings.brandLogoDark)]"
                >
                <edge-shad-button
                  type="button"
                  variant="ghost"
                  class="h-8"
                  @click="props.settings.brandLogoDark = ''"
                >
                  Remove
                </edge-shad-button>
              </div>
              <span v-else class="text-sm text-muted-foreground italic">No brand dark logo selected</span>
            </div>
            <Dialog v-model:open="state.brandLogoDarkPickerOpen">
              <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                <DialogHeader>
                  <DialogTitle>Select Dark Brand Logo</DialogTitle>
                  <DialogDescription />
                </DialogHeader>
                <edge-cms-media-manager
                  :site="props.siteId"
                  :select-mode="true"
                  :default-tags="['Logos']"
                  @select="(url) => {
                    props.settings.brandLogoDark = url
                    state.brandLogoDarkPickerOpen = false
                  }"
                />
              </DialogContent>
            </Dialog>
          </div>
          <edge-shad-input
            v-else
            v-model="props.settings.brandLogoDark"
            name="brandLogoDark"
            label="Dark brand logo URL"
            placeholder="https://..."
            class="w-full"
          />
          <div v-if="props.enableMediaPicker && props.siteId" class="space-y-2">
            <label class="text-sm font-medium text-foreground flex items-center justify-between">
              Light brand logo
              <edge-shad-button
                type="button"
                variant="link"
                class="px-0 h-auto text-sm"
                @click="state.brandLogoLightPickerOpen = true"
              >
                Select logo
              </edge-shad-button>
            </label>
            <div class="flex items-center gap-4">
              <div v-if="props.settings.brandLogoLight" class="flex items-center gap-3">
                <img
                  :src="props.settings.brandLogoLight"
                  alt="Brand light logo preview"
                  class="max-h-16 max-w-[220px] h-auto w-auto rounded-md border border-border object-contain" :class="[previewBackgroundClass(props.settings.brandLogoLight)]"
                >
                <edge-shad-button
                  type="button"
                  variant="ghost"
                  class="h-8"
                  @click="props.settings.brandLogoLight = ''"
                >
                  Remove
                </edge-shad-button>
              </div>
              <span v-else class="text-sm text-muted-foreground italic">No brand light logo selected</span>
            </div>
            <Dialog v-model:open="state.brandLogoLightPickerOpen">
              <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                <DialogHeader>
                  <DialogTitle>Select Light Brand Logo</DialogTitle>
                  <DialogDescription />
                </DialogHeader>
                <edge-cms-media-manager
                  :site="props.siteId"
                  :select-mode="true"
                  :default-tags="['Logos']"
                  @select="(url) => {
                    props.settings.brandLogoLight = url
                    state.brandLogoLightPickerOpen = false
                  }"
                />
              </DialogContent>
            </Dialog>
          </div>
          <edge-shad-input
            v-else
            v-model="props.settings.brandLogoLight"
            name="brandLogoLight"
            label="Light brand logo URL"
            placeholder="https://..."
            class="w-full"
          />
        </div>
        <div v-if="props.enableMediaPicker && props.siteId" class="space-y-2">
          <label class="text-sm font-medium text-foreground flex items-center justify-between">
            Favicon
            <edge-shad-button
              type="button"
              variant="link"
              class="px-0 h-auto text-sm"
              @click="state.faviconPickerOpen = true"
            >
              Select favicon
            </edge-shad-button>
          </label>
          <div class="flex items-center gap-4">
            <div v-if="props.settings.favicon" class="flex items-center gap-3">
              <img
                :src="props.settings.favicon"
                alt="Favicon preview"
                class="max-h-12 max-w-12 h-auto w-auto rounded-md border border-border object-contain" :class="[previewBackgroundClass(props.settings.favicon)]"
              >
              <edge-shad-button
                type="button"
                variant="ghost"
                class="h-8"
                @click="props.settings.favicon = ''"
              >
                Remove
              </edge-shad-button>
            </div>
            <span v-else class="text-sm text-muted-foreground italic">No favicon selected</span>
          </div>
          <Dialog v-model:open="state.faviconPickerOpen">
            <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
              <DialogHeader>
                <DialogTitle>Select Favicon</DialogTitle>
                <DialogDescription>Choose a high-resolution original rather than a tiny favicon. It will be used for the browser and Apple icon sizes.</DialogDescription>
              </DialogHeader>
              <edge-cms-media-manager
                :site="props.siteId"
                :select-mode="true"
                :default-tags="['Logos']"
                @select="(url) => {
                  props.settings.favicon = url
                  state.faviconPickerOpen = false
                }"
              />
            </DialogContent>
          </Dialog>
        </div>
        <edge-shad-input
          v-else
          v-model="props.settings.favicon"
          name="favicon"
          label="Favicon URL"
          placeholder="https://..."
          class="w-full"
        />
        <div v-if="props.enableMediaPicker && props.siteId" class="space-y-2">
          <label class="text-sm font-medium text-foreground flex items-center justify-between">
            App icon
            <edge-shad-button
              type="button"
              variant="link"
              class="px-0 h-auto text-sm"
              @click="state.appIconPickerOpen = true"
            >
              Select app icon
            </edge-shad-button>
          </label>
          <div class="flex items-center gap-4">
            <div v-if="props.settings.appIcon" class="flex items-center gap-3">
              <img
                :src="props.settings.appIcon"
                alt="App icon preview"
                class="max-h-12 max-w-12 h-auto w-auto rounded-md border border-border object-contain" :class="[previewBackgroundClass(props.settings.appIcon)]"
              >
              <edge-shad-button
                type="button"
                variant="ghost"
                class="h-8"
                @click="props.settings.appIcon = ''"
              >
                Remove
              </edge-shad-button>
            </div>
            <span v-else class="text-sm text-muted-foreground italic">No app icon selected. Choose one to preview installed-app sizes.</span>
          </div>
          <Dialog v-model:open="state.appIconPickerOpen">
            <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
              <DialogHeader>
                <DialogTitle>Select App Icon</DialogTitle>
                <DialogDescription>Choose high-resolution artwork, ideally at least 512 pixels on its longest side. Rectangular artwork is padded to fit the square app icons.</DialogDescription>
              </DialogHeader>
              <edge-cms-media-manager
                :site="props.siteId"
                :select-mode="true"
                :default-tags="['Logos']"
                @select="(url) => {
                  props.settings.appIcon = url
                  state.appIconPickerOpen = false
                }"
              />
            </DialogContent>
          </Dialog>
        </div>
        <edge-shad-input
          v-else
          v-model="props.settings.appIcon"
          name="appIcon"
          label="App icon URL"
          placeholder="https://..."
          class="w-full"
        />
        <p class="text-xs text-muted-foreground">App icon: separate artwork for installed apps. If left empty, the dark logo is used. The favicon stays separate.</p>
      </template>
    </TabsContent>
    <TabsContent value="splash-screen" class="pt-4">
      <edge-cms-splash-screen-settings :settings="props.settings" :theme="props.splashTheme" :site-id="props.siteId" :enable-media-picker="props.enableMediaPicker" />
    </TabsContent>
    <TabsContent value="seo" class="pt-4">
      <div class="space-y-4">
        <p class="text-sm text-muted-foreground">
          Default settings if the information is not entered on the page.
        </p>
        <edge-shad-input
          v-model="props.settings.metaTitle"
          label="Meta Title"
          name="metaTitle"
        />
        <edge-shad-textarea
          v-model="props.settings.metaDescription"
          label="Meta Description"
          name="metaDescription"
        />
        <div class="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          CMS tokens in double curly braces are replaced on the front end.
          Example: <span v-pre class="font-semibold text-foreground">"{{cms-site}}"</span> for the site URL,
          <span v-pre class="font-semibold text-foreground">"{{cms-url}}"</span> for the page URL, and
          <span v-pre class="font-semibold text-foreground">"{{cms-logo}}"</span> for the logo URL. Keep the tokens intact.
        </div>
        <edge-cms-code-editor
          v-model="props.settings.structuredData"
          title="Structured Data (JSON-LD)"
          language="json"
          name="structuredData"
          validate-json
          height="300px"
          class="mb-4 w-full"
        />
      </div>
    </TabsContent>
    <TabsContent v-if="showSitemapsTab" value="sitemaps" class="pt-4">
      <edge-cms-sitemap-settings v-model="props.settings.sitemap" :pages="sitemapPages" />
    </TabsContent>
    <TabsContent value="tracking" class="pt-4">
      <div class="space-y-4">
        <p class="text-sm text-muted-foreground">
          Add tracking IDs for this site.
        </p>
        <edge-cms-boolean-card
          v-model="trackingConsentEnabled"
          name="trackingConsentEnabled"
          label="Require Tracking Consent"
          class="w-full"
          checked-label="Consent Required"
          unchecked-label="No Consent Required"
        >
          Require the front-end consent dialog before loading Google Analytics, Facebook Pixel, AdRoll, or Sure Feedback.
        </edge-cms-boolean-card>
        <edge-shad-textarea
          v-model="trackingConsentMessage"
          label="Tracking Consent Message"
          name="trackingConsentMessage"
          class="min-h-[120px]"
          description="Default visitor-facing copy for the front-end tracking consent dialog."
        />
        <edge-shad-input
          v-model="props.settings.trackingFacebookPixel"
          label="Facebook Pixel ID"
          name="trackingFacebookPixel"
          placeholder="123456789012345"
        />
        <div v-if="props.showGoogleAnalyticsId" class="space-y-2">
          <edge-shad-input
            v-model="props.settings.trackingGoogleAnalytics"
            label="Google Analytics ID"
            name="trackingGoogleAnalytics"
            placeholder="G-XXXXXXX"
          />
          <div role="status" class="space-y-2 text-xs empty:hidden">
            <p v-if="googleAnalyticsProblem" class="text-destructive">
              {{ googleAnalyticsProblem }}
            </p>
            <p v-if="googleAnalyticsMissing" class="text-destructive">
              This site has a real domain but no Google Analytics ID, so its visits aren't recorded there.
            </p>
            <p v-if="googleAnalyticsSharedWith.length" class="text-muted-foreground">
              Also used by {{ googleAnalyticsSharedWith.join(', ') }}. Visits to these sites are counted together.
            </p>
          </div>
          <edge-cms-boolean-card
            v-if="!hasGoogleAnalyticsId"
            v-model="googleAnalyticsOff"
            name="trackingGoogleAnalyticsOff"
            label="No Google Analytics"
            class="w-full"
            checked-label="Not Used"
            unchecked-label="Not Set Up"
          >
            Turn this on when the site should not use Google Analytics. Site checks then stop reporting a missing ID.
          </edge-cms-boolean-card>
        </div>
        <p v-else class="text-sm text-muted-foreground">
          Each site has its own Google Analytics ID, so a theme can't set one.
        </p>
        <div class="space-y-3 rounded-xl border border-border/60 p-4">
          <edge-cms-boolean-card
            v-model="analyticsEventsEnabled"
            name="analyticsEvents.enabled"
            label="Send events to Google Analytics"
            class="w-full"
            checked-label="Sending Events"
            unchecked-label="Not Sending Events"
          >
            Send the events turned on below to this site's Google Analytics ID.
          </edge-cms-boolean-card>
          <p class="text-xs text-muted-foreground">
            Events need the site renderer's event support before any are sent. Which events count as key events is set in Google Analytics.
          </p>
          <p v-if="props.showGoogleAnalyticsId && !hasGoogleAnalyticsId" class="text-xs text-muted-foreground">
            Add a Google Analytics ID to choose events.
          </p>
          <div class="space-y-3">
            <edge-cms-boolean-card
              v-model="analyticsEventForms"
              name="analyticsEvents.forms"
              label="Form submissions"
              :disabled="analyticsEventCategoriesDisabled"
              class="w-full"
              checked-label="On"
              unchecked-label="Off"
            />
            <edge-cms-boolean-card
              v-model="analyticsEventContactClicks"
              name="analyticsEvents.contactClicks"
              label="Phone and email clicks"
              :disabled="analyticsEventCategoriesDisabled"
              class="w-full"
              checked-label="On"
              unchecked-label="Off"
            />
            <edge-cms-boolean-card
              v-model="analyticsEventAccountSignUps"
              name="analyticsEvents.accountSignUps"
              label="Account sign-ups"
              :disabled="analyticsEventCategoriesDisabled"
              class="w-full"
              checked-label="On"
              unchecked-label="Off"
            />
            <edge-cms-boolean-card
              v-model="analyticsEventShares"
              name="analyticsEvents.shares"
              label="Share clicks"
              :disabled="analyticsEventCategoriesDisabled"
              class="w-full"
              checked-label="On"
              unchecked-label="Off"
            />
          </div>
        </div>
        <edge-shad-input
          v-model="props.settings.trackingAdroll"
          label="AdRoll Advertiser ID"
          name="trackingAdroll"
          placeholder="ADVERTISER-ID"
        />
        <edge-shad-input
          v-model="props.settings.trackingAdrollPixelId"
          label="AdRoll Pixel ID"
          name="trackingAdrollPixelId"
          placeholder="PIXEL-ID"
        />
        <edge-shad-input
          v-model="props.settings.sureFeedURL"
          label="Sure Feedback"
          name="sureFeedURL"
          placeholder=""
        />
      </div>
    </TabsContent>
    <TabsContent value="contact-spam" class="pt-4">
      <div class="space-y-4">
        <edge-cms-boolean-card
          v-model="contactSpamSettings.enabled"
          name="contactSpamEnabled"
          label="Contact Spam Classifier"
          class="w-full"
          checked-label="Enabled"
          unchecked-label="Disabled"
          @update:model-value="markContactSpamEdited"
        >
          Check contact form messages against the allowed and blocked context before accepting them.
        </edge-cms-boolean-card>
        <edge-shad-select
          v-model="contactSpamMode"
          name="contactSpamMode"
          label="When Spam Is Detected"
          class="w-full"
          :items="contactSpamModeItems"
          item-title="label"
          item-value="value"
          description="Block rejects spam submissions. Flag allows the submission but marks it for review."
        />
        <edge-shad-select
          v-model="contactSpamStrictness"
          name="contactSpamStrictness"
          label="Strictness"
          class="w-full"
          :items="contactSpamStrictnessItems"
          item-title="label"
          item-value="value"
          :description="`Saved block threshold: ${contactSpamSettings.blockThreshold}`"
        />
        <edge-shad-textarea
          v-model="state.contactSpamInstruction"
          name="contactSpamInstruction"
          label="AI Context Instructions"
          placeholder="Tell AI how to adjust the allowed and blocked contact form context for this site."
          class="min-h-[88px]"
          :disabled="state.contactSpamGenerating"
        />
        <div class="flex items-center gap-3">
          <edge-shad-button
            type="button"
            :disabled="state.contactSpamGenerating || !state.contactSpamInstruction.trim()"
            @click="updateContactSpamContexts"
          >
            <Loader2 v-if="state.contactSpamGenerating" class="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            Update Context
          </edge-shad-button>
          <p v-if="state.contactSpamError" class="text-sm text-destructive">
            {{ state.contactSpamError }}
          </p>
        </div>
        <p v-if="!props.editableContactSpamContexts" class="text-sm text-muted-foreground">
          Allowed and blocked contexts are generated by AI and cannot be edited directly. Describe the change above, to update the contexts.
        </p>
        <p v-else class="text-sm text-muted-foreground">
          Edit the contexts directly, or describe a change above to have AI update them.
        </p>
        <div v-if="props.showContactSpamContextPush" class="rounded-md border border-amber-200 bg-amber-50 p-3 space-y-2 text-sm text-amber-900">
          <div>
            Copy only the allowed and blocked contexts to every site settings document and every published site settings document.
          </div>
          <edge-shad-button
            type="button"
            variant="outline"
            class="bg-white"
            :disabled="props.contactSpamContextPushLoading"
            @click="pushContactSpamContexts"
          >
            <Loader2 v-if="props.contactSpamContextPushLoading" class="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            Push Contexts to Sites
          </edge-shad-button>
          <p v-if="props.contactSpamContextPushMessage" class="text-xs">
            {{ props.contactSpamContextPushMessage }}
          </p>
        </div>
        <div class="space-y-2">
          <label for="contactSpamAllowedInquiryContext" class="text-sm font-medium text-foreground">Allowed Inquiry Context</label>
          <textarea
            id="contactSpamAllowedInquiryContext"
            v-model="contactSpamSettings.allowedInquiryContext"
            :readonly="!props.editableContactSpamContexts"
            class="w-full min-h-[140px] rounded-md border border-input bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
            @input="markContactSpamEdited"
          />
        </div>
        <div class="space-y-2">
          <label for="contactSpamBlockedInquiryContext" class="text-sm font-medium text-foreground">Blocked Inquiry Context</label>
          <textarea
            id="contactSpamBlockedInquiryContext"
            v-model="contactSpamSettings.blockedInquiryContext"
            :readonly="!props.editableContactSpamContexts"
            class="w-full min-h-[140px] rounded-md border border-input bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
            @input="markContactSpamEdited"
          />
        </div>
      </div>
    </TabsContent>
    <TabsContent value="social" class="pt-4">
      <div class="space-y-4">
        <p class="text-sm text-muted-foreground">
          Add social media links for this site.
        </p>
        <edge-shad-input
          v-model="props.settings.socialFacebook"
          label="Facebook URL"
          name="socialFacebook"
          placeholder="https://facebook.com/yourpage"
        />
        <edge-shad-input
          v-model="props.settings.socialInstagram"
          label="Instagram URL"
          name="socialInstagram"
          placeholder="https://instagram.com/yourhandle"
        />
        <edge-shad-input
          v-model="props.settings.socialTwitter"
          label="X (Twitter) URL"
          name="socialTwitter"
          placeholder="https://x.com/yourhandle"
        />
        <edge-shad-input
          v-model="props.settings.socialLinkedIn"
          label="LinkedIn URL"
          name="socialLinkedIn"
          placeholder="https://linkedin.com/company/yourcompany"
        />
        <edge-shad-input
          v-model="props.settings.socialYouTube"
          label="YouTube URL"
          name="socialYouTube"
          placeholder="https://youtube.com/@yourchannel"
        />
        <edge-shad-input
          v-model="props.settings.socialTikTok"
          label="TikTok URL"
          name="socialTikTok"
          placeholder="https://tiktok.com/@yourhandle"
        />
      </div>
    </TabsContent>
  </Tabs>
</template>


<style scoped>
.cms-site-settings-tabs :deep([role='tab'][data-state='active']) {
  background-color: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
  font-weight: 700;
  box-shadow: 0 2px 4px rgb(0 0 0 / 15%);
}
</style>
