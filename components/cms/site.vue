<script setup lang="js">
import { toTypedSchema } from '@vee-validate/zod'
import * as z from 'zod'
import { BarChart3, CalendarDays, Check, ChevronRight, CircleAlert, ClipboardCheck, Copy, Download, ExternalLink, File, FileCheck, FileCog, FileDown, FileMinus2, FilePen, FilePenLine, FileStack, FileUp, FileX, FolderCog, FolderDown, FolderUp, FolderX, ImagePlus, Inbox, Loader2, Mail, MailOpen, MessageSquare, MoreHorizontal, Plus, SlidersHorizontal, Trash2, Upload, Users, X } from 'lucide-vue-next'
import { buildPagePayloadFromTemplateDoc, buildThemeSettingsPayload, deriveThemeMenus, ensureMenuBuckets, ensureUniqueSlug, normalizeAnalyticsEvents, normalizeSiteDomainSettings, titleFromSlug } from '../../lib/cmsOperations'
import { getCmsDomainConnectionStatus } from '../../lib/cmsDomainConnectionStatus'
import { groupInbox, inboxSource, INBOX_ACTIONS, selectInboxFolder, summarizeInboxSubmission } from '../../lib/cmsInbox.mjs'
import { FileText } from 'lucide-vue-next'
import { postTypeIcons } from '../../lib/cmsPostTypeIcons'
import { getPostTypes, preparePostTypePage } from '../../lib/cmsPostTypes'
import { preparePostTypePageForEditor } from '../../lib/cmsPostPageEditor.mjs'
import { draftPostPreviewContext } from '../../lib/cmsDraftPostPreview'
import { prepareSitemapSettings, reconcilePostSitemaps } from '../../lib/cmsSitemapSettings'
import { useStructuredDataTemplates } from '@/edge/composables/structuredDataTemplates'
import { buildCmsSitePreviewUrl, buildPublishedSitePreviewUrl, getCmsPublishedSiteOrigin } from '../../lib/cmsPublishedSitePreview'
import SiteReview from './siteReview.vue'

const props = defineProps({
  site: {
    type: String,
    required: true,
  },
  page: {
    type: String,
    required: false,
    default: '',
  },
  disableAddSiteForNonAdmin: {
    type: Boolean,
    required: false,
    default: false,
  },
})
const edgeFirebase = inject('edgeFirebase')
const organizationId = computed(() => String(edgeGlobal.edgeState.currentOrganization || '').trim())
const siteReviewPanel = ref(null)
const siteReviewEnabled = ref()
const siteReviewBusy = ref(false)
const siteReviewError = ref('')
provide('cmsSiteReviewEnabled', readonly(siteReviewEnabled))
const {
  effectiveUserId,
} = useDelegatedUserContext(edgeFirebase)
const {
  assignableUsers,
  getAssignableUserId,
  getAssignableUserName,
} = useAssignableOrgUsers(edgeFirebase)
const { saveJsonFiles } = useJsonFileSave()
const { createDefaults: createSiteSettingsDefaults, createNewDocSchema: createSiteSettingsNewDocSchema } = useSiteSettingsTemplate()
const { buildPageStructuredData } = useStructuredDataTemplates()

const normalizeForCompare = (value) => {
  if (Array.isArray(value))
    return value.map(normalizeForCompare)
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, key) => {
      acc[key] = normalizeForCompare(value[key])
      return acc
    }, {})
  }
  return value
}

const stableSerialize = value => JSON.stringify(normalizeForCompare(value))
const areEqualNormalized = (a, b) => stableSerialize(a) === stableSerialize(b)
const isJsonInvalid = (value) => {
  if (value === null || value === undefined)
    return false
  if (typeof value === 'object')
    return false
  const text = String(value).trim()
  if (!text)
    return false
  try {
    JSON.parse(text)
    return false
  }
  catch {
    return true
  }
}

const isTemplateSite = computed(() => props.site === 'templates')
const runtimeConfig = useRuntimeConfig()
const publishedSitePreviewUrl = computed(() => {
  const preview = buildPublishedSitePreviewUrl(runtimeConfig.public.cmsFrontendUrl, props.site, edgeGlobal.edgeState.currentOrganization)
  if (!preview || !siteReviewEnabled.value)
    return preview
  const url = new URL(preview)
  url.searchParams.set('comments', 'true')
  return url.href
})
const draftSitePreviewUrl = computed(() => buildCmsSitePreviewUrl(runtimeConfig.public.cmsFrontendUrl, props.site, edgeGlobal.edgeState.currentOrganization, { draft: true }))
const copyingPublishedSitePreview = ref(false)
const publishedSitePreviewCopied = ref(false)
let publishedSitePreviewCopyTimer = null
const publishedSitePreviewUnavailableReason = computed(() => {
  if (!edgeGlobal.edgeState.currentOrganization)
    return 'Select an organization to copy a published site preview.'
  if (!publishedSitePreviewUrl.value)
    return 'Configure the CMS frontend URL to copy a published site preview.'
  if (!isSiteSettingPublished.value)
    return 'Publish this site before copying its published preview URL.'
  return ''
})
watch(publishedSitePreviewUrl, () => {
  publishedSitePreviewCopied.value = false
})
const copyPublishedSitePreview = async () => {
  if (copyingPublishedSitePreview.value || publishedSitePreviewUnavailableReason.value)
    return
  copyingPublishedSitePreview.value = true
  try {
    await navigator.clipboard.writeText(publishedSitePreviewUrl.value)
    publishedSitePreviewCopied.value = true
    if (publishedSitePreviewCopyTimer)
      clearTimeout(publishedSitePreviewCopyTimer)
    publishedSitePreviewCopyTimer = setTimeout(() => {
      publishedSitePreviewCopied.value = false
      publishedSitePreviewCopyTimer = null
    }, 1800)
    edgeFirebase?.toast?.success?.('Copied published site preview URL.')
  }
  catch {
    edgeFirebase?.toast?.error?.('Unable to copy the published site preview URL. Check clipboard permission and try again.')
  }
  finally {
    copyingPublishedSitePreview.value = false
  }
}
const router = useRouter()
const route = useRoute()

const SUBMISSION_IGNORE_FIELDS = new Set(['orgId', 'siteId', 'pageId', 'blockId', 'spam', 'aiSpamConclusion', 'aiSpamReason', 'aiSpamConfidence', 'formSource', 'eventPostId', 'eventTitle', 'registrationMode', 'paymentStatus', 'sandbox'])

const state = reactive({
  filter: '',
  userFilter: 'all',
  newDocs: {
    sites: createSiteSettingsNewDocSchema(),
    pages: {
      name: { bindings: { 'field-type': 'text', 'label': 'Name', 'helper': 'Name' }, cols: '12', value: '' },
      content: { value: [] },
      postContent: { value: [] },
      structure: { value: [] },
      postStructure: { value: [] },
      metaTitle: { value: '' },
      metaDescription: { value: '' },
      structuredData: { value: buildPageStructuredData() },
    },
  },
  mounted: false,
  page: {},
  menus: { 'Site Root': [], 'Not In Menu': [] },
  saving: false,
  siteSettings: false,
  siteReadiness: false,
  hasError: false,
  updating: false,
  aiSectionOpen: false,
  selectedPostId: '',
  viewMode: 'pages',
  submissionFilter: '',
  selectedSubmissionId: '',
  submissionOpen: false,
  submissionBucket: '',
  publishSiteLoading: false,
  unpublishDialogOpen: false,
  unpublishConfirmation: '',
  unpublishSiteId: '',
  unpublishOrgId: '',
  unpublishing: false,
  unpublishError: '',

  importingPages: false,
  exportingPages: false,
  exportDialogOpen: false,
  exportDialogStatus: 'idle',
  exportDialogProcessed: 0,
  exportDialogTotal: 0,
  exportDialogCurrentItem: '',
  exportCancelRequested: false,
  orphanDeleteDialogOpen: false,
  orphanDeleteTarget: null,
  importPageDocIdDialogOpen: false,
  importPageDocIdValue: '',
  importPageConflictDialogOpen: false,
  importPageConflictDocId: '',
  importPageErrorDialogOpen: false,
  importPageErrorMessage: '',
  showSiteSettingsDiffDialog: false,
  siteSettingsWorkingDoc: {},
  templatePageFilter: '',
  templatePageSearchType: 'all',
  templatePageTags: [],
  templatePageRenderContext: null,
  sitePageRenderContext: null,
  pagePreviewsLoading: true,
  sitePagePreviewSnapshots: {},
  sitePagePreviewPendingBlocks: {},
})

const pageImportInputRef = ref(null)
const pageImportDocIdResolver = ref(null)
const pageImportConflictResolver = ref(null)
const pageMenuRef = ref(null)
const sitePagePreviewSnapshotRefs = new Map()
const sitePagePreviewSnapshotTimers = new Map()
const sitePagePreviewSnapshotUploads = new Set()
const sitePagePreviewSnapshotQueue = []
const sitePagePreviewSnapshotQueued = new Set()
const sitePagePreviewBackendQueued = new Set()
const sitePagePreviewForcedRendered = ref(new Set())
const sitePagePreviewScales = ref({})
const visibleSitePagePreviewIds = ref(new Set())
const sitePagePreviewVisibilityObservers = new Map()
const vPreviewVisible = {
  mounted(element, binding) {
    const docId = String(binding.value || '').trim()
    if (!docId || visibleSitePagePreviewIds.value.has(docId))
      return
    if (typeof IntersectionObserver === 'undefined') {
      visibleSitePagePreviewIds.value = new Set([...visibleSitePagePreviewIds.value, docId])
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting))
        return
      visibleSitePagePreviewIds.value = new Set([...visibleSitePagePreviewIds.value, docId])
      observer.disconnect()
      sitePagePreviewVisibilityObservers.delete(element)
    }, { rootMargin: '400px 0px' })
    sitePagePreviewVisibilityObservers.set(element, observer)
    observer.observe(element)
  },
  unmounted(element) {
    sitePagePreviewVisibilityObservers.get(element)?.disconnect()
    sitePagePreviewVisibilityObservers.delete(element)
  },
}
let html2canvasModulePromise = null
let sitePagePreviewSnapshotQueueRunning = false
let sitePagePreviewSnapshotQueueStopped = false
const SITE_PAGE_PREVIEW_THUMBNAIL_VERSION = 'backend-puppeteer-v1'
const SITE_PAGE_PREVIEW_JPEG_ENABLED = false
const SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED = false
const showPreviewSnapshotStatus = computed(() => false)
const showPreviewRenderTools = computed(() => false)
const SITE_PAGE_PREVIEW_BASE_WIDTH = 1600
const isPreviewSnapshotDevRefreshEnabled = () => Boolean(edgeGlobal.edgeState.devOverride)

const pageInit = {
  name: '',
  content: [],
  blockIds: [],
  metaTitle: '',
  metaDescription: '',
  structuredData: buildPageStructuredData(),
}

const schemas = {
  sites: toTypedSchema(z.object({
    name: z.string({
      required_error: 'Name is required',
    }).min(1, { message: 'Name is required' }),
    domains: z
      .array(z.string().max(45, 'Each domain must be 45 characters or fewer'))
      .refine(arr => !!(arr && arr[0] && String(arr[0]).trim().length), {
        message: 'At least one domain is required',
        path: ['domains', 0],
      }),
    forwardApex: z.boolean().optional(),
    canonicalDomain: z.string().max(255).optional(),
    contactEmail: z.string().optional(),
    contactPhone: z.string().optional(),
    theme: z.string({
      required_error: 'Theme is required',
    }).min(1, { message: 'Theme is required' }),
    allowedThemes: z.array(z.string()).optional(),
    showMembersTab: z.boolean().optional(),
    logo: z.string().optional(),
    logoLight: z.string().optional(),
    logoText: z.string().optional(),
    logoType: z.enum(['image', 'text']).optional(),
    brandLogoDark: z.string().optional(),
    brandLogoLight: z.string().optional(),
    favicon: z.string().optional(),
    appIcon: z.string().optional(),
    splashImage: z.string().optional(),
    splashBackgroundColor: z.string().optional(),
    menuPosition: z.enum(['left', 'center', 'right']).optional(),
    metaTitle: z.string().optional(),
    metaDescription: z.string().optional(),
    structuredData: z.string().optional(),
    trackingFacebookPixel: z.string().optional(),
    trackingGoogleAnalytics: z.string().optional(),
    trackingGoogleAnalyticsOff: z.boolean().optional(),
    trackingAdroll: z.string().optional(),
    trackingAdrollPixelId: z.string().optional(),
    trackingConsentEnabled: z.boolean().optional(),
    trackingConsentMessage: z.string().optional(),
    sitemap: z.any().nullable().optional(),
    analyticsEvents: z.object({
      enabled: z.boolean().optional(),
      forms: z.boolean().optional(),
      contactClicks: z.boolean().optional(),
      accountSignUps: z.boolean().optional(),
      shares: z.boolean().optional(),
    }).optional(),
    sureFeedURL: z.string().optional(),
    socialFacebook: z.string().optional(),
    socialInstagram: z.string().optional(),
    socialTwitter: z.string().optional(),
    socialLinkedIn: z.string().optional(),
    socialYouTube: z.string().optional(),
    socialTikTok: z.string().optional(),
    contactSpam: z.object({
      enabled: z.boolean().optional(),
      mode: z.enum(['block', 'flag']).optional(),
      blockThreshold: z.number().optional(),
      allowedInquiryContext: z.string().optional(),
      blockedInquiryContext: z.string().optional(),
    }).optional(),
    aiAgentUserId: z.string().optional(),
    aiInstructions: z.string().optional(),
  })),
  pages: toTypedSchema(z.object({
    name: z.string({
      required_error: 'Name is required',
    }).min(1, { message: 'Name is required' }),
  })),
}

const isAdmin = computed(() => {
  return edgeGlobal.isAdminGlobal(edgeFirebase).value
})
const isRootAdmin = computed(() =>
  (edgeFirebase?.user?.roles || []).some(role =>
    String(role?.collectionPath || '').trim() === '-' && role?.role === 'admin',
  ),
)
const currentOrgRoleName = computed(() => {
  return String(edgeGlobal.getRoleName(edgeFirebase?.user?.roles || [], edgeGlobal.edgeState.currentOrganization) || '').toLowerCase()
})
const isOrgAdmin = computed(() => {
  return isRootAdmin.value || currentOrgRoleName.value === 'admin'
})
const canCreateSite = computed(() => {
  if (!props.disableAddSiteForNonAdmin)
    return true
  return isOrgAdmin.value
})
const cmsMultiOrg = useState('cmsMultiOrg', () => false)
const canEditSiteSettings = computed(() => {
  if (!cmsMultiOrg.value)
    return true
  return isRootAdmin.value || currentOrgRoleName.value === 'admin' || currentOrgRoleName.value === 'site admin'
})
const useMenuPublishLabels = computed(() => {
  return cmsMultiOrg.value && !canEditSiteSettings.value
})
const analyticsDevEnabled = computed(() => edgeGlobal.edgeState.devOverride === true)
const cmsSiteTabs = useState('cmsSiteTabs', () => ({
  pages: true,
  posts: true,
  inbox: true,
  analytics: !cmsMultiOrg.value,
  members: false,
  media: true,
  mediaEdit: true,
}))
const cmsTabAccess = computed(() => {
  const normalized = {
    pages: cmsSiteTabs.value?.pages !== false,
    posts: cmsSiteTabs.value?.posts !== false,
    inbox: cmsSiteTabs.value?.inbox !== false,
    analytics: cmsMultiOrg.value
      ? cmsSiteTabs.value?.analytics === true
      : true,
    members: cmsSiteTabs.value?.members === true,
    media: cmsSiteTabs.value?.media !== false,
    mediaEdit: cmsSiteTabs.value?.mediaEdit === true,
  }
  if (!normalized.pages && !normalized.posts && !normalized.inbox && !(normalized.analytics && analyticsDevEnabled.value) && !normalized.members && !normalized.media) {
    normalized.inbox = true
  }
  return normalized
})
const currentUserHasRoleAt = (suffix, roles = ['user', 'writer', 'editor', 'admin']) => {
  const orgId = edgeGlobal.edgeState.currentOrganization
  const orgPath = `organizations-${String(orgId || '').replaceAll('/', '-')}`
  const collectionPath = suffix ? `${orgPath}-${suffix}` : orgPath
  return (edgeFirebase?.user?.roles || []).some(role =>
    role.collectionPath === collectionPath && roles.includes(role.role),
  )
}
const currentUserCanViewSiteMedia = computed(() =>
  cmsMultiOrg.value && (isOrgAdmin.value
  || currentOrgRoleName.value === 'site admin'
  || currentUserHasRoleAt('sites-media')),
)
const currentUserCanEditSiteMedia = computed(() =>
  cmsMultiOrg.value && (isOrgAdmin.value
  || currentOrgRoleName.value === 'site admin'
  || currentUserHasRoleAt('sites-media', ['editor', 'admin'])),
)
const currentUserCanViewSiteAnalytics = computed(() =>
  cmsMultiOrg.value && (isOrgAdmin.value
  || currentOrgRoleName.value === 'site admin'
  || currentUserHasRoleAt('sites-analytics')),
)
const canViewPagesTab = computed(() => cmsTabAccess.value.pages)
const canViewPostsTab = computed(() => cmsTabAccess.value.posts)
const canViewInboxTab = computed(() => cmsTabAccess.value.inbox)
const canViewAnalyticsTab = computed(() => analyticsDevEnabled.value && !isTemplateSite.value && (
  !cmsMultiOrg.value
  || cmsTabAccess.value.analytics
  || currentUserCanViewSiteAnalytics.value
))
const canViewMediaTab = computed(() => !isTemplateSite.value && (!cmsMultiOrg.value || cmsTabAccess.value.media || currentUserCanViewSiteMedia.value))
const canEditMediaTab = computed(() => !isTemplateSite.value && (!cmsMultiOrg.value || cmsTabAccess.value.mediaEdit || currentUserCanEditSiteMedia.value))
const hidePublishStatusAndActions = computed(() => cmsMultiOrg.value && !canViewPagesTab.value)
const sitesCollectionPath = computed(() => `${edgeGlobal.edgeState.organizationDocPath}/sites`)
const sitesCollection = computed(() => edgeFirebase.data?.[sitesCollectionPath.value])
const siteData = computed(() => {
  return sitesCollection.value?.[props.site] || {}
})
const isPersistedSiteRoute = computed(() => Boolean(props.site) && props.site !== 'new' && !isTemplateSite.value)
const persistedSiteExists = computed(() => Object.prototype.hasOwnProperty.call(sitesCollection.value || {}, props.site))
const canRenderSiteRoute = computed(() => !isPersistedSiteRoute.value || persistedSiteExists.value)
let reviewRequest = 0
const reviewSettingRequest = async (action, enabled) => {
  const uid = edgeFirebase.user?.uid
  const data = { orgId: organizationId.value, siteId: props.site, uid, action, ...(action === 'set-enabled' ? { enabled } : {}) }
  if (import.meta.dev && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    const token = await edgeFirebase.auth.currentUser.getIdToken()
    const response = await fetch('http://127.0.0.1:3301/site-review', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok)
      throw new Error('Site Review settings unavailable.')
    return response.json()
  }
  const response = await edgeFirebase.runFunction('cmsSiteReview-access', data)
  return response?.data ?? response
}

const readSiteReviewSetting = async () => {
  const revision = ++reviewRequest
  if (!isPersistedSiteRoute.value || !persistedSiteExists.value || !edgeFirebase.user?.uid || !organizationId.value)
    return
  try {
    const result = await reviewSettingRequest('status')
    if (revision === reviewRequest) {
      siteReviewEnabled.value = result.enabled === true
      siteReviewError.value = ''
    }
  }
  catch {
    if (revision === reviewRequest)
      siteReviewError.value = 'Could not load review mode. Reopen Settings to try again.'
  }
}

const setSiteReviewEnabled = async (value) => {
  if (!isOrgAdmin.value || siteReviewBusy.value || value === siteReviewEnabled.value)
    return
  const revision = ++reviewRequest
  siteReviewBusy.value = true
  siteReviewError.value = ''
  try {
    const result = await reviewSettingRequest('set-enabled', value)
    if (revision === reviewRequest)
      siteReviewEnabled.value = result.enabled === true
  }
  catch {
    if (revision === reviewRequest)
      siteReviewError.value = 'Could not change review mode. Try again.'
  }
  finally {
    if (revision === reviewRequest)
      siteReviewBusy.value = false
  }
}

watch([organizationId, () => props.site, persistedSiteExists, () => edgeFirebase.user?.uid], () => {
  siteReviewEnabled.value = undefined
  siteReviewBusy.value = false
  siteReviewError.value = ''
  return readSiteReviewSetting()
}, { immediate: true })
watch(() => state.siteSettings, (open) => {
  if (open && isOrgAdmin.value && !siteReviewBusy.value)
    return readSiteReviewSetting()
})
const redirectMissingSite = () => {
  if (!state.mounted || !isPersistedSiteRoute.value || sitesCollection.value === undefined || persistedSiteExists.value)
    return
  router.replace('/app/dashboard/sites?forceList=1')
}

watch(
  [sitesCollection, () => props.site, () => state.mounted],
  redirectMissingSite,
)
const contactSpamClassifierEnabled = computed(() => siteData.value?.contactSpam?.enabled === true)
const currentSiteAccessUserId = computed(() => String(effectiveUserId.value || '').trim())
const currentSiteAssignedUserIds = computed(() =>
  Array.isArray(siteData.value?.users) ? siteData.value.users.map(userId => String(userId || '').trim()).filter(Boolean) : [],
)
const currentUserIsAssignedToSite = computed(() => {
  return Boolean(currentSiteAccessUserId.value && currentSiteAssignedUserIds.value.includes(currentSiteAccessUserId.value))
})
const canManageRestrictedContent = computed(() => {
  if (currentUserIsAssignedToSite.value)
    return true
  if (!cmsMultiOrg.value)
    return currentOrgRoleName.value === 'admin'
  return currentOrgRoleName.value === 'admin' || currentOrgRoleName.value === 'site admin' || cmsTabAccess.value.members
})
const showMembersTab = computed(() => Boolean(siteData.value?.showMembersTab))
const canViewRestrictedTab = computed(() => {
  if (isTemplateSite.value || !showMembersTab.value)
    return false
  if (!cmsMultiOrg.value)
    return true
  return canManageRestrictedContent.value
})
watch(
  [currentSiteAccessUserId, currentSiteAssignedUserIds],
  () => {
    if (props.site === 'new' || isAdmin.value || cmsMultiOrg.value)
      return
    if (!currentSiteAccessUserId.value || !Array.isArray(siteData.value?.users))
      return
    if (!currentUserIsAssignedToSite.value)
      router.replace('/app/dashboard/sites?forceList=1')
  },
  { immediate: true },
)

const restrictedContentEnabled = computed(() => Boolean(siteData.value?.restrictedContent?.enabled))
const publishedSiteSettings = computed(() => {
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`]?.[props.site] || {}
})
const domainError = computed(() => {
  const siteLevelError = String(siteData.value?.domainError || '').trim()
  if (siteLevelError)
    return siteLevelError
  return String(publishedSiteSettings.value?.domainError || '').trim()
})
const domainRegistryHeaderError = ref('')
const headerDomainRegistry = ref({})
const checkingHeaderDomains = ref(false)
let headerDomainPollTimer = null
let headerDomainPollCount = 0
const headerDomainInFlight = new Set()
const headerDomainRegistryKey = ref('')
let headerDomainRequest = 0
const activeDomainError = computed(() => headerDomainSummary.value.error || domainRegistryHeaderError.value)

const normalizeHeaderDomain = (value) => {
  if (!value)
    return ''
  return String(value).trim().toLowerCase().replace(/\.+$/g, '')
}
const headerDomains = computed(() => {
  const values = Array.isArray(siteData.value?.domains) ? siteData.value.domains : []
  return Array.from(new Set(values.map(normalizeHeaderDomain).filter(Boolean)))
})
const requestedHeaderDomains = computed(() => [...new Set([
  ...headerDomains.value,
  ...(Array.isArray(publishedSiteSettings.value?.domains) ? publishedSiteSettings.value.domains : []).map(normalizeHeaderDomain).filter(Boolean),
])])
const headerDomainLookupKey = computed(() => `${props.site}:${edgeGlobal?.edgeState?.currentOrganization || ''}:${requestedHeaderDomains.value.join('|')}`)
const publishedSiteOrigin = computed(() => {
  if (!isSiteSettingPublished.value || headerDomainRegistryKey.value !== headerDomainLookupKey.value)
    return ''
  return getCmsPublishedSiteOrigin(publishedSiteSettings.value, headerDomainRegistry.value, {
    orgId: edgeGlobal.edgeState.currentOrganization,
    siteId: props.site,
  })
})
provide('cmsPublishedSiteOrigin', publishedSiteOrigin)
const fetchHeaderDomainRegistryError = async () => {
  const lookupKey = headerDomainLookupKey.value
  if (headerDomainInFlight.has(lookupKey))
    return
  headerDomainInFlight.add(lookupKey)
  const requestId = ++headerDomainRequest
  if (headerDomainRegistryKey.value !== lookupKey) {
    headerDomainRegistry.value = {}
    headerDomainRegistryKey.value = ''
    domainRegistryHeaderError.value = ''
  }
  if (!edgeFirebase?.runFunction) {
    domainRegistryHeaderError.value = ''
    headerDomainInFlight.delete(lookupKey)
    return
  }
  const orgId = String(edgeGlobal?.edgeState?.currentOrganization || '').trim()
  const siteId = String(props.site || '').trim()
  if (!orgId || !siteId || !requestedHeaderDomains.value.length) {
    domainRegistryHeaderError.value = ''
    headerDomainInFlight.delete(lookupKey)
    return
  }
  try {
    const response = await edgeFirebase.runFunction('cms-getCloudflarePagesProject', {
      orgId,
      siteId,
      domains: requestedHeaderDomains.value,
    })
    if (requestId !== headerDomainRequest || lookupKey !== headerDomainLookupKey.value)
      return
    const registry = response?.data?.domainRegistry
    if (!registry || typeof registry !== 'object') {
      headerDomainRegistryKey.value = ''
      domainRegistryHeaderError.value = 'Domain status was unavailable. Check again.'
      return
    }
    headerDomainRegistry.value = registry
    headerDomainRegistryKey.value = lookupKey
    domainRegistryHeaderError.value = ''
  }
  catch {
    if (requestId !== headerDomainRequest)
      return
    headerDomainRegistryKey.value = ''
    domainRegistryHeaderError.value = 'Unable to check the domain connection. Open Settings or check again.'
  }
  finally {
    headerDomainInFlight.delete(lookupKey)
  }
}
const headerDomainSummary = computed(() => getCmsDomainConnectionStatus(
  (publishedSiteSettings.value?.domains || []).map(normalizeHeaderDomain).filter(Boolean),
  headerDomainRegistryKey.value === headerDomainLookupKey.value ? headerDomainRegistry.value : {},
))
const headerDomainState = computed(() => headerDomainSummary.value.status)
const headerDomainLastChecked = computed(() => headerDomainSummary.value.checkedAt)

function startHeaderDomainPolling() {
  clearInterval(headerDomainPollTimer)
  headerDomainPollCount = 0
  if (!requestedHeaderDomains.value.length)
    return
  headerDomainPollTimer = setInterval(async () => {
    await fetchHeaderDomainRegistryError()
    headerDomainPollCount++
    if (headerDomainPollCount >= 10 || (headerDomainPollCount >= 2 && headerDomainState.value === 'active'))
      clearInterval(headerDomainPollTimer)
  }, 15000)
}
const checkHeaderDomains = async () => {
  if (checkingHeaderDomains.value)
    return
  checkingHeaderDomains.value = true
  try {
    await edgeFirebase.runFunction('cms-retrySiteDomainSync', {
      uid: edgeFirebase.user.uid, orgId: organizationId.value, siteId: props.site,
      domains: publishedSiteSettings.value?.domains || [],
    }, { timeout: 180000 })
    await fetchHeaderDomainRegistryError()
    startHeaderDomainPolling()
  }
  catch (error) { domainRegistryHeaderError.value = error?.message || 'Unable to retry the domain connection.' }
  finally { checkingHeaderDomains.value = false }
}
watch(
  [headerDomainLookupKey, domainError, () => publishedSiteSettings.value?.version],
  async () => {
    await fetchHeaderDomainRegistryError()
    startHeaderDomainPolling()
  },
  { immediate: true },
)

const submissionsCollection = computed(() => `sites/${props.site}/lead-actions`)
const isViewingSubmissions = computed(() => state.viewMode === 'submissions')
const submissionsMap = computed(() => {
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/${submissionsCollection.value}`] || {}
})
const inboxContentPath = computed(() => `${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}`)
const inboxPages = computed(() => edgeFirebase.data?.[`${inboxContentPath.value}/published`] || {})
const inboxPosts = computed(() => edgeFirebase.data?.[`${inboxContentPath.value}/published_posts`] || {})
const submissionBucketFor = item => inboxSource(item, inboxPages.value, inboxPosts.value)
const inboxBuckets = computed(() => groupInbox(Object.values(submissionsMap.value), inboxPages.value, inboxPosts.value))
const inboxBucketLabels = computed(() => new Map(inboxBuckets.value.map(bucket => [bucket.key, bucket.label])))
const inboxBucketLabel = (item) => {
  const source = submissionBucketFor(item)
  return inboxBucketLabels.value.get(source.key) || source.label
}
const inboxSections = [{ id: 'form', label: 'Forms' }, { id: 'event', label: 'Events' }]
const activeInboxFolder = computed(() => selectInboxFolder(inboxBuckets.value, state.submissionBucket))
const activeInboxFolderKey = computed(() => activeInboxFolder.value?.key || '')
const matchesInboxBucket = item => INBOX_ACTIONS.includes(item?.action)
  && submissionBucketFor(item).key === activeInboxFolderKey.value
const selectedSubmission = computed(() => {
  const item = submissionsMap.value?.[state.selectedSubmissionId]
  return matchesInboxBucket(item) ? item : null
})
const unreadSubmissionsCount = computed(() => {
  return Object.values(submissionsMap.value || {}).filter((item) => {
    if (!matchesInboxBucket(item))
      return false
    return !item.readAt
  }).length
})

const formatSubmissionValue = (value) => {
  if (value === undefined || value === null)
    return ''
  if (typeof value === 'string')
    return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  try {
    return JSON.stringify(value)
  }
  catch {
    return String(value)
  }
}

const formatSendgridLog = (sendgrid) => {
  if (!sendgrid || typeof sendgrid !== 'object')
    return ''
  try {
    return JSON.stringify(sendgrid, null, 2)
  }
  catch {
    return String(sendgrid)
  }
}

const collectSubmissionEntries = (data) => {
  if (!data || typeof data !== 'object')
    return []
  if (data.eventPostId && Array.isArray(data.fields))
    return data.fields.filter(field => field?.id && field.value !== undefined && field.value !== '').map(field => ({ key: field.id, label: field.name, value: field.value }))
  const entries = []
  const seen = new Set()
  const addEntry = (key, value) => {
    const normalizedKey = String(key || '').trim()
    if (!normalizedKey)
      return
    const lowerKey = normalizedKey.toLowerCase()
    if (SUBMISSION_IGNORE_FIELDS.has(normalizedKey) || SUBMISSION_IGNORE_FIELDS.has(lowerKey))
      return
    if (value === undefined || value === null || value === '')
      return
    if (seen.has(lowerKey))
      return
    entries.push({ key: normalizedKey, value })
    seen.add(lowerKey)
  }

  const addArrayFields = (fields) => {
    if (!Array.isArray(fields))
      return
    fields.forEach((field) => {
      if (!field)
        return
      const name = field.field || field.name || field.fieldName || field.label || field.title
      const value = field.value ?? field.fieldValue ?? field.val
      addEntry(name, value)
    })
  }

  addArrayFields(data.fields)
  addArrayFields(data.formFields)
  addArrayFields(data.formData)

  if (data.fields && typeof data.fields === 'object' && !Array.isArray(data.fields)) {
    Object.entries(data.fields).forEach(([key, value]) => addEntry(key, value))
  }

  Object.entries(data).forEach(([key, value]) => {
    if (key === 'fields' || key === 'formFields' || key === 'formData' || key === 'attendees' || key === 'tickets')
      return
    addEntry(key, value)
  })

  return entries.sort((a, b) => String(a.key).localeCompare(String(b.key)))
}

const inboxSummary = item => summarizeInboxSubmission(
  collectSubmissionEntries(item.data), item.action === 'Event Registration' ? 'Event attendee' : 'Unknown sender',
)
const inboxRows = computed(() => {
  const query = state.submissionFilter.trim().toLowerCase()
  return Object.fromEntries(Object.values(submissionsMap.value).filter(matchesInboxBucket).flatMap((item) => {
    const summary = inboxSummary(item)
    const source = inboxBucketLabel(item)
    if (query && ![summary.sender, source, ...collectSubmissionEntries(item.data).map(entry => formatSubmissionValue(entry.value))]
      .some(value => value.toLowerCase().includes(query))) {
      return []
    }
    return [[item.docId, { ...summary, source }]]
  }))
})

const isSpamSubmission = (item) => {
  const value = item?.data?.spam
  if (value === true)
    return true
  if (typeof value === 'string')
    return value.trim().toLowerCase() === 'true'
  return false
}

const getSubmissionAiSpamReason = (item) => {
  const reason = String(item?.data?.aiSpamReason || '').trim()
  return reason || 'No AI classification reason was recorded for this submission.'
}

const getSubmissionAiSpamConclusion = (item) => {
  return String(item?.data?.aiSpamConclusion || '').trim()
}

const getSubmissionAiSpamConfidence = (item) => {
  const value = item?.data?.aiSpamConfidence
  if (value === undefined || value === null || value === '')
    return ''
  const numericValue = Number(value)
  if (Number.isFinite(numericValue)) {
    const percentValue = numericValue <= 1 ? numericValue * 100 : numericValue
    return `${Math.round(percentValue)}%`
  }
  return String(value)
}

const formatSubmissionKey = (key) => {
  return String(key || '')
    .trim()
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .replace(/^./, str => str.toUpperCase())
}

const _getSubmissionEntriesPreview = (data, limit = 6) => {
  return collectSubmissionEntries(data).slice(0, limit)
}

const formatSubmissionTimestamp = (timestamp) => {
  const date = timestamp?.toDate?.() || (timestamp ? new Date(timestamp) : null)
  if (!date || Number.isNaN(date.getTime()))
    return ''
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

const isSubmissionUnread = item => INBOX_ACTIONS.includes(item?.action) && !item.readAt

const markSubmissionRead = async (docId) => {
  const item = submissionsMap.value?.[docId]
  if (!item || !isSubmissionUnread(item))
    return
  try {
    await edgeFirebase.changeDoc(
      `${edgeGlobal.edgeState.organizationDocPath}/${submissionsCollection.value}`,
      docId,
      { readAt: new Date().toISOString() },
    )
  }
  catch (error) {
    console.error('Failed to mark submission as read', error)
  }
}

const markSubmissionUnread = async (docId) => {
  const item = submissionsMap.value?.[docId]
  if (!item || isSubmissionUnread(item))
    return
  try {
    await edgeFirebase.changeDoc(
      `${edgeGlobal.edgeState.organizationDocPath}/${submissionsCollection.value}`,
      docId,
      { readAt: null },
    )
  }
  catch (error) {
    console.error('Failed to mark submission as unread', error)
  }
}

let submissionTrigger = null
const openSubmission = (event, id) => {
  submissionTrigger = event.currentTarget
  state.selectedSubmissionId = id
  state.submissionOpen = true
  markSubmissionRead(id)
}
const restoreSubmissionFocus = (event) => {
  if (submissionTrigger?.isConnected) {
    event.preventDefault()
    submissionTrigger.focus()
  }
  submissionTrigger = null
}

const themeCollection = computed(() => {
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/themes`] || {}
})

const deriveThemeLabel = (doc = {}) => {
  return doc?.name
    || doc?.title
    || doc?.theme?.name
    || doc?.theme?.title
    || doc?.meta?.name
    || doc?.meta?.title
    || ''
}

const themeOptions = computed(() => {
  return Object.entries(themeCollection.value)
    .map(([value, doc]) => ({
      value,
      label: deriveThemeLabel(doc) || value,
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
})

const parseThemeDoc = (themeDoc) => {
  const rawTheme = themeDoc?.theme
  if (!rawTheme)
    return null
  const extraCSS = typeof themeDoc?.extraCSS === 'string' ? themeDoc.extraCSS : ''
  try {
    const parsed = typeof rawTheme === 'string' ? JSON.parse(rawTheme) : rawTheme
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return null
    return { ...parsed, extraCSS }
  }
  catch {
    return null
  }
}

const parseHeadDoc = (themeDoc) => {
  try {
    const parsed = JSON.parse(themeDoc?.headJSON || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed
  }
  catch {}
  return {}
}

const getThemePreviewVersion = (themeDoc) => {
  if (!themeDoc)
    return 'no-theme-data'
  const rawTheme = typeof themeDoc?.theme === 'string'
    ? themeDoc.theme
    : JSON.stringify(themeDoc?.theme || {})
  const extraCSS = typeof themeDoc?.extraCSS === 'string' ? themeDoc.extraCSS : ''
  return `${rawTheme.length}:${extraCSS.length}`
}

const themeOptionsMap = computed(() => {
  const map = new Map()
  for (const option of themeOptions.value) {
    map.set(option.value, option)
  }
  return map
})

const previewSiteOptions = computed(() => {
  return Object.entries(edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites`] || {})
    .filter(([siteId]) => String(siteId || '').trim() && siteId !== 'templates')
    .map(([siteId, siteDoc]) => ({
      name: siteId,
      title: siteDoc?.name || siteId,
    }))
    .sort((a, b) => a.title.localeCompare(b.title))
})

const selectedTemplatePreviewSiteId = computed(() => {
  const selectedSiteId = String(edgeGlobal.edgeState.blockEditorSite || '').trim()
  if (selectedSiteId)
    return selectedSiteId
  return String(previewSiteOptions.value?.[0]?.name || '').trim()
})

const selectedTemplatePreviewThemeId = computed(() => {
  const selectedThemeId = String(edgeGlobal.edgeState.blockEditorTheme || '').trim()
  if (selectedThemeId)
    return selectedThemeId
  return String(themeOptions.value?.[0]?.value || '').trim()
})

const selectedTemplatePreviewTheme = computed(() => {
  const themeId = selectedTemplatePreviewThemeId.value
  if (!themeId)
    return null
  return parseThemeDoc(themeCollection.value?.[themeId]) || null
})
const selectedTemplatePreviewHead = computed(() => {
  const themeId = selectedTemplatePreviewThemeId.value
  return themeId ? parseHeadDoc(themeCollection.value?.[themeId]) : {}
})
const selectedTemplatePreviewThemeReady = computed(() => {
  return !selectedTemplatePreviewThemeId.value || !!selectedTemplatePreviewTheme.value
})

watch(previewSiteOptions, (options) => {
  const selectedSiteId = String(edgeGlobal.edgeState.blockEditorSite || '').trim()
  const hasSelectedSite = options.some(option => option.name === selectedSiteId)
  if (!selectedSiteId || !hasSelectedSite)
    edgeGlobal.edgeState.blockEditorSite = options?.[0]?.name || ''
}, { immediate: true, deep: true })

watch(themeOptions, (options) => {
  const selectedThemeId = String(edgeGlobal.edgeState.blockEditorTheme || '').trim()
  const hasSelectedTheme = options.some(option => option.value === selectedThemeId)
  if (!selectedThemeId || !hasSelectedTheme)
    edgeGlobal.edgeState.blockEditorTheme = options?.[0]?.value || ''
}, { immediate: true, deep: true })

const userOptions = computed(() => {
  return assignableUsers.value
    .map(user => ({
      value: getAssignableUserId(user),
      label: getAssignableUserName(user),
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
})
const userOptionIds = computed(() =>
  new Set(userOptions.value.map(option => String(option.value || '').trim()).filter(Boolean)),
)
const currentOrgUser = computed(() => {
  const userId = String(effectiveUserId.value || '').trim()
  if (!userId)
    return null
  return assignableUsers.value.find(user => getAssignableUserId(user) === userId) || null
})
const currentOrgUserId = computed(() => {
  return String(currentOrgUser.value?.userId || '').trim()
})
const currentUserOption = computed(() => {
  if (!currentOrgUserId.value)
    return null
  return {
    value: currentOrgUserId.value,
    label: getAssignableUserName(currentOrgUser.value),
  }
})
const shouldForceCurrentUserForNewSite = computed(() => !isAdmin.value && props.site === 'new')
const aiUserOptions = computed(() => {
  if (!shouldForceCurrentUserForNewSite.value)
    return userOptions.value
  return currentUserOption.value ? [currentUserOption.value] : []
})
const normalizeUserIds = items => (Array.isArray(items) ? items : [])
  .map(item => String(item || '').trim())
  .filter(Boolean)
const getSiteUsersModel = (workingDoc) => {
  if (!workingDoc || typeof workingDoc !== 'object')
    return []
  const users = normalizeUserIds(workingDoc?.users)
  if (!shouldForceCurrentUserForNewSite.value)
    return users
  if (!currentOrgUserId.value)
    return users
  if (users.length === 1 && users[0] === currentOrgUserId.value)
    return users
  workingDoc.users = [currentOrgUserId.value]
  return workingDoc.users
}
const updateSiteUsersModel = (workingDoc, value) => {
  if (!workingDoc || typeof workingDoc !== 'object')
    return
  if (shouldForceCurrentUserForNewSite.value) {
    workingDoc.users = currentOrgUserId.value ? [currentOrgUserId.value] : []
    return
  }
  workingDoc.users = normalizeUserIds(value).filter(userId => userOptionIds.value.has(userId))
}

const themeItemsForAllowed = (allowed, current) => {
  const base = themeOptions.value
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

const previewContextCache = useState('edge-cms-template-page-preview-context-cache', () => ({}))

const fetchPreviewContextForSite = async (siteId) => {
  const normalizedSiteId = String(siteId || '').trim()
  if (!normalizedSiteId)
    return null

  const cacheKey = `${edgeGlobal.edgeState.currentOrganization}:${normalizedSiteId}`
  const cached = previewContextCache.value?.[cacheKey]
  if (cached && typeof cached === 'object')
    return edgeGlobal.dupObject(cached)

  try {
    const staticSearch = new edgeFirebase.SearchStaticData()
    const collectionPath = `${edgeGlobal.edgeState.organizationDocPath}/sites/${normalizedSiteId}/published_posts`
    await staticSearch.getData(collectionPath, [], [], 1)
    const firstPost = Object.values(staticSearch.results?.data || {})[0] || null
    if (firstPost && typeof firstPost === 'object') {
      previewContextCache.value[cacheKey] = edgeGlobal.dupObject(firstPost)
      return edgeGlobal.dupObject(firstPost)
    }
  }
  catch (error) {
    console.error('Failed to load page preview context', error)
  }

  return null
}

const loadTemplatePagePreviewContext = async () => {
  state.templatePageRenderContext = await fetchPreviewContextForSite(selectedTemplatePreviewSiteId.value)
}

const loadSitePagePreviewContext = async () => {
  if (isTemplateSite.value) {
    state.sitePageRenderContext = null
    return
  }
  state.sitePageRenderContext = await fetchPreviewContextForSite(props.site)
}

watch(
  [() => edgeGlobal.edgeState.currentOrganization, selectedTemplatePreviewSiteId],
  async () => {
    await loadTemplatePagePreviewContext()
  },
  { immediate: true },
)

watch(
  [() => edgeGlobal.edgeState.currentOrganization, () => props.site],
  async () => {
    await loadSitePagePreviewContext()
  },
  { immediate: true },
)

const _menuPositionOptions = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
]

const isExternalLinkEntry = entry => entry?.item && typeof entry.item === 'object' && entry.item.type === 'external'

const TEMPLATE_PAGES_PATH = computed(() => `${edgeGlobal.edgeState.organizationDocPath}/sites/templates/pages`)
const seededSiteIds = new Set()

const normalizeContactSpamForCompare = (value) => {
  const defaults = createSiteSettingsDefaults().contactSpam || {}
  const source = (value && typeof value === 'object' && !Array.isArray(value)) ? value : {}
  const threshold = Number(source.blockThreshold ?? defaults.blockThreshold)
  const mode = ['block', 'flag'].includes(source.mode) ? source.mode : (defaults.mode || 'block')
  return {
    enabled: source.enabled ?? defaults.enabled,
    mode,
    blockThreshold: Number.isFinite(threshold) ? threshold : defaults.blockThreshold,
    allowedInquiryContext: String(source.allowedInquiryContext ?? defaults.allowedInquiryContext ?? ''),
    blockedInquiryContext: String(source.blockedInquiryContext ?? defaults.blockedInquiryContext ?? ''),
  }
}

const hasPersistedContactSpam = value => !!(value && typeof value === 'object' && !Array.isArray(value))

const contactSpamDiffValue = (doc = {}) => {
  if (!hasPersistedContactSpam(doc?.contactSpam))
    return null
  return normalizeContactSpamForCompare(doc.contactSpam)
}

const siteHasPersistedContactSpam = computed(() => hasPersistedContactSpam(siteData.value?.contactSpam))

const getThemeContactSpamDefaults = (themeId) => {
  const normalizedThemeId = String(themeId || '').trim()
  if (!normalizedThemeId)
    return null
  const themeDoc = themeCollection.value?.[normalizedThemeId] || null
  const settings = themeDoc?.defaultSiteSettings
  if (!settings || typeof settings !== 'object' || Array.isArray(settings))
    return null
  return settings.contactSpam || null
}

const ensureTemplatePagesSnapshot = async () => {
  if (!edgeFirebase.data?.[TEMPLATE_PAGES_PATH.value])
    await edgeFirebase.startSnapshot(TEMPLATE_PAGES_PATH.value)
  return edgeFirebase.data?.[TEMPLATE_PAGES_PATH.value] || {}
}

const duplicateEntriesWithPages = async (entries = [], options) => {
  const {
    templatePages,
    siteId,
    usedSlugs,
  } = options
  const next = []
  for (const entry of entries) {
    if (!entry || entry.item == null)
      continue
    if (isExternalLinkEntry(entry)) {
      next.push(edgeGlobal.dupObject(entry))
      continue
    }
    if (typeof entry.item === 'string' || entry.item === '') {
      const templateDoc = templatePages?.[entry.item] || null
      const entryMenuTitle = String(entry?.menuTitle || '').trim()
      const slugSource = entry.name || entryMenuTitle
      const slug = ensureUniqueSlug(slugSource || '', templateDoc, usedSlugs)
      const payload = buildPagePayloadFromTemplateDoc(templateDoc, slug, entry.name || '')
      try {
        const result = await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${siteId}/pages`, payload)
        const docId = result?.meta?.docId
        if (docId) {
          next.push({
            ...entry,
            name: slug,
            menuTitle: entryMenuTitle || titleFromSlug(slug),
            item: docId,
          })
        }
      }
      catch (error) {
        console.error('Failed to duplicate template page for site seed', error)
      }
    }
    else if (typeof entry.item === 'object') {
      const folderName = Object.keys(entry.item || {})[0]
      if (!folderName)
        continue
      const children = await duplicateEntriesWithPages(entry.item[folderName], options)
      if (children.length) {
        next.push({
          ...entry,
          item: {
            [folderName]: children,
          },
        })
      }
    }
  }
  return next
}

const seedNewSiteFromTheme = async (siteId, themeId, siteDoc) => {
  if (!siteId || !themeId)
    return
  const themeDoc = themeCollection.value?.[themeId]
  if (!themeDoc)
    return
  const updatePayload = {}
  const themeMenus = deriveThemeMenus(themeDoc)
  if (themeMenus) {
    const templatePages = await ensureTemplatePagesSnapshot()
    const usedSlugs = new Set()
    const seededMenus = ensureMenuBuckets(themeMenus)
    seededMenus['Site Root'] = await duplicateEntriesWithPages(seededMenus['Site Root'], { templatePages, siteId, usedSlugs })
    seededMenus['Not In Menu'] = await duplicateEntriesWithPages(seededMenus['Not In Menu'], { templatePages, siteId, usedSlugs })
    updatePayload.menus = seededMenus
  }
  const settingsPayload = buildThemeSettingsPayload(themeDoc, siteDoc || {})
  Object.assign(updatePayload, settingsPayload)
  if (Object.keys(updatePayload).length)
    await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, siteId, updatePayload)
}

const handleNewSiteSaved = async ({ docId, data, collection }) => {
  if (props.site !== 'new')
    return
  if (collection !== 'sites')
    return
  if (!docId || seededSiteIds.has(docId))
    return
  const themeId = data?.theme
  if (!themeId)
    return
  seededSiteIds.add(docId)
  try {
    await seedNewSiteFromTheme(docId, themeId, data)
  }
  catch (error) {
    console.error('Failed to seed site from theme defaults', error)
    seededSiteIds.delete(docId)
  }
}

const queueSnapshotTask = (tasks, label, loader) => {
  tasks.push(
    Promise.resolve()
      .then(loader)
      .catch((error) => {
        console.error(`Failed to load CMS site snapshot: ${label}`, error)
        throw error
      }),
  )
}

onBeforeMount(async () => {
  const previewSnapshotTasks = []
  const startupTasks = []
  const siteCollectionTasks = []

  if (sitesCollection.value === undefined) {
    queueSnapshotTask(siteCollectionTasks, 'sites', () => edgeFirebase.startSnapshot(sitesCollectionPath.value))
    await Promise.allSettled(siteCollectionTasks)
  }

  if (isPersistedSiteRoute.value && sitesCollection.value !== undefined && !persistedSiteExists.value) {
    await router.replace('/app/dashboard/sites?forceList=1')
    return
  }

  if (!edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/users`]) {
    queueSnapshotTask(startupTasks, 'users', () => edgeFirebase.startUsersSnapshot(edgeGlobal.edgeState.organizationDocPath))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/published-site-settings`]) {
    queueSnapshotTask(startupTasks, 'published-site-settings', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/published-site-settings`))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/pages`]) {
    queueSnapshotTask(previewSnapshotTasks, 'site pages', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/pages`))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/themes`]) {
    queueSnapshotTask(previewSnapshotTasks, 'themes', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/themes`))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/blocks`]) {
    queueSnapshotTask(previewSnapshotTasks, 'blocks', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/blocks`))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/published`]) {
    queueSnapshotTask(startupTasks, 'published pages', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/published`))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/posts`]) {
    queueSnapshotTask(startupTasks, 'posts', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/posts`))
  }
  if (!edgeFirebase.data?.[`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/published_posts`]) {
    queueSnapshotTask(startupTasks, 'published posts', () => edgeFirebase.startSnapshot(`organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/published_posts`))
  }
  if (props.site !== 'templates') {
    const submissionsPath = `organizations/${edgeGlobal.edgeState.currentOrganization}/sites/${props.site}/lead-actions`
    if (!edgeFirebase.data?.[submissionsPath]) {
      queueSnapshotTask(
        startupTasks,
        'lead actions',
        () => edgeFirebase.startSnapshot(submissionsPath, [{ field: 'action', operator: 'in', value: INBOX_ACTIONS }]),
      )
    }
  }

  if (previewSnapshotTasks.length > 0) {
    await Promise.allSettled(previewSnapshotTasks)
  }
  state.pagePreviewsLoading = false

  if (startupTasks.length > 0) {
    await Promise.allSettled(startupTasks)
  }
  state.mounted = true
})

const isSiteDiff = computed(() => {
  const publishedSite = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`]?.[props.site]
  const defaultSiteSettings = createSiteSettingsDefaults()
  const defaultRestrictedContent = defaultSiteSettings.restrictedContent || {}
  if (!publishedSite && siteData.value) {
    return true
  }
  if (publishedSite && !siteData.value) {
    return true
  }
  if (publishedSite && siteData.value) {
    return !areEqualNormalized({
      domains: publishedSite.domains,
      menus: publishedSite.menus,
      theme: publishedSite.theme,
      allowedThemes: publishedSite.allowedThemes,
      logo: publishedSite.logo,
      logoLight: publishedSite.logoLight,
      logoText: publishedSite.logoText,
      logoType: publishedSite.logoType,
      brandLogoDark: publishedSite.brandLogoDark,
      brandLogoLight: publishedSite.brandLogoLight,
      favicon: publishedSite.favicon,
      appIcon: publishedSite.appIcon || '',
      splashImage: publishedSite.splashImage || '',
      splashBackgroundColor: publishedSite.splashBackgroundColor || '',
      sitemap: publishedSite.sitemap || null,
      menuPosition: publishedSite.menuPosition,
      forwardApex: publishedSite.forwardApex,
      canonicalDomain: publishedSite.canonicalDomain,
      contactEmail: publishedSite.contactEmail,
      contactPhone: publishedSite.contactPhone,
      metaTitle: publishedSite.metaTitle,
      metaDescription: publishedSite.metaDescription,
      structuredData: publishedSite.structuredData,
      trackingFacebookPixel: publishedSite.trackingFacebookPixel,
      trackingGoogleAnalytics: publishedSite.trackingGoogleAnalytics,
      trackingGoogleAnalyticsOff: publishedSite.trackingGoogleAnalyticsOff === true,
      trackingAdroll: publishedSite.trackingAdroll,
      trackingAdrollPixelId: publishedSite.trackingAdrollPixelId || '',
      trackingConsentEnabled: publishedSite.trackingConsentEnabled !== false,
      trackingConsentMessage: publishedSite.trackingConsentMessage || defaultSiteSettings.trackingConsentMessage,
      analyticsEvents: normalizeAnalyticsEvents(publishedSite.analyticsEvents),
      sureFeedURL: publishedSite.sureFeedURL,
      socialFacebook: publishedSite.socialFacebook,
      socialInstagram: publishedSite.socialInstagram,
      socialTwitter: publishedSite.socialTwitter,
      socialLinkedIn: publishedSite.socialLinkedIn,
      socialYouTube: publishedSite.socialYouTube,
      socialTikTok: publishedSite.socialTikTok,
      restrictedContent: publishedSite.restrictedContent || defaultRestrictedContent,
      contactSpam: contactSpamDiffValue(publishedSite),
    }, {
      domains: siteData.value.domains,
      menus: siteData.value.menus,
      theme: siteData.value.theme,
      allowedThemes: siteData.value.allowedThemes,
      logo: siteData.value.logo,
      logoLight: siteData.value.logoLight,
      logoText: siteData.value.logoText,
      logoType: siteData.value.logoType,
      brandLogoDark: siteData.value.brandLogoDark,
      brandLogoLight: siteData.value.brandLogoLight,
      favicon: siteData.value.favicon,
      appIcon: siteData.value.appIcon || '',
      splashImage: siteData.value.splashImage || '',
      splashBackgroundColor: siteData.value.splashBackgroundColor || '',
      sitemap: siteData.value.sitemap || null,
      menuPosition: siteData.value.menuPosition,
      forwardApex: siteData.value.forwardApex,
      canonicalDomain: siteData.value.canonicalDomain,
      contactEmail: siteData.value.contactEmail,
      contactPhone: siteData.value.contactPhone,
      metaTitle: siteData.value.metaTitle,
      metaDescription: siteData.value.metaDescription,
      structuredData: siteData.value.structuredData,
      trackingFacebookPixel: siteData.value.trackingFacebookPixel,
      trackingGoogleAnalytics: siteData.value.trackingGoogleAnalytics,
      trackingGoogleAnalyticsOff: siteData.value.trackingGoogleAnalyticsOff === true,
      trackingAdroll: siteData.value.trackingAdroll,
      trackingAdrollPixelId: siteData.value.trackingAdrollPixelId || '',
      trackingConsentEnabled: siteData.value.trackingConsentEnabled !== false,
      trackingConsentMessage: siteData.value.trackingConsentMessage || defaultSiteSettings.trackingConsentMessage,
      analyticsEvents: normalizeAnalyticsEvents(siteData.value.analyticsEvents),
      sureFeedURL: siteData.value.sureFeedURL,
      socialFacebook: siteData.value.socialFacebook,
      socialInstagram: siteData.value.socialInstagram,
      socialTwitter: siteData.value.socialTwitter,
      socialLinkedIn: siteData.value.socialLinkedIn,
      socialYouTube: siteData.value.socialYouTube,
      socialTikTok: siteData.value.socialTikTok,
      restrictedContent: siteData.value.restrictedContent || defaultRestrictedContent,
      contactSpam: contactSpamDiffValue(siteData.value),
    })
  }
  return false
})

const SITE_SETTINGS_DIFF_FIELDS = [
  { key: 'domains', label: 'Domains' },
  { key: 'menus', label: 'Menus', format: 'menus' },
  { key: 'theme', label: 'Theme' },
  { key: 'allowedThemes', label: 'Allowed Themes' },
  { key: 'logo', label: 'Logo' },
  { key: 'logoLight', label: 'Logo Light' },
  { key: 'logoText', label: 'Logo Text' },
  { key: 'logoType', label: 'Logo Type' },
  { key: 'brandLogoDark', label: 'Brand Logo Dark' },
  { key: 'brandLogoLight', label: 'Brand Logo Light' },
  { key: 'favicon', label: 'Favicon' },
  { key: 'appIcon', label: 'App Icon' },
  { key: 'splashImage', label: 'Splash Image' },
  { key: 'splashBackgroundColor', label: 'Splash Background Color' },
  { key: 'menuPosition', label: 'Menu Position' },
  { key: 'forwardApex', label: 'Forward Apex', format: 'boolean' },
  { key: 'canonicalDomain', label: 'Forward All Sites To' },
  { key: 'contactEmail', label: 'Contact Email' },
  { key: 'contactPhone', label: 'Contact Phone' },
  { key: 'metaTitle', label: 'Meta Title' },
  { key: 'metaDescription', label: 'Meta Description' },
  { key: 'structuredData', label: 'Structured Data', format: 'json' },
  { key: 'sitemap', label: 'Sitemaps', format: 'json' },
  { key: 'trackingFacebookPixel', label: 'Facebook Pixel' },
  { key: 'trackingGoogleAnalytics', label: 'Google Analytics' },
  { key: 'trackingGoogleAnalyticsOff', label: 'No Google Analytics', format: 'boolean' },
  { key: 'trackingAdroll', label: 'AdRoll Advertiser ID' },
  { key: 'trackingAdrollPixelId', label: 'AdRoll Pixel ID' },
  { key: 'trackingConsentEnabled', label: 'Require Tracking Consent', format: 'boolean' },
  { key: 'trackingConsentMessage', label: 'Tracking Consent Message' },
  { key: 'analyticsEvents', label: 'Google Analytics Events', format: 'analyticsEvents' },
  { key: 'sureFeedURL', label: 'SureFeed URL' },
  { key: 'socialFacebook', label: 'Facebook' },
  { key: 'socialInstagram', label: 'Instagram' },
  { key: 'socialTwitter', label: 'Twitter' },
  { key: 'socialLinkedIn', label: 'LinkedIn' },
  { key: 'socialYouTube', label: 'YouTube' },
  { key: 'socialTikTok', label: 'TikTok' },
  { key: 'restrictedContent', label: 'Restricted Content' },
  { key: 'contactSpam', label: 'Contact Spam' },
]

const ANALYTICS_EVENT_LABELS = {
  forms: 'Form submissions',
  contactClicks: 'Phone and email clicks',
  accountSignUps: 'Account sign-ups',
  shares: 'Share clicks',
}

const summarizeSiteSettingsValue = (value, format = '') => {
  if (format === 'boolean')
    return value === true ? 'Yes' : value === false ? 'No' : '—'

  if (format === 'analyticsEvents') {
    const events = normalizeAnalyticsEvents(value)
    const categories = Object.entries(ANALYTICS_EVENT_LABELS)
      .filter(([key]) => events[key])
      .map(([, label]) => label)
    return `${events.enabled ? 'On' : 'Off'}${categories.length ? ` (${categories.join(', ')})` : ''}`
  }

  if (format === 'menus') {
    if (!value || typeof value !== 'object')
      return '—'
    const parts = Object.entries(value)
      .map(([menuName, items]) => `${menuName} (${Array.isArray(items) ? items.length : 0})`)
      .filter(Boolean)
    return parts.length ? parts.join(', ') : '—'
  }

  if (format === 'json') {
    if (value == null || value === '')
      return '—'
    try {
      const stringValue = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
      return stringValue.length > 500 ? `${stringValue.slice(0, 500)}...` : stringValue
    }
    catch {
      return String(value)
    }
  }

  if (Array.isArray(value))
    return value.length ? value.map(item => String(item || '').trim()).filter(Boolean).join(', ') : '—'

  if (value && typeof value === 'object') {
    try {
      const stringValue = JSON.stringify(value, null, 2)
      return stringValue.length > 500 ? `${stringValue.slice(0, 500)}...` : stringValue
    }
    catch {
      return '—'
    }
  }

  const normalized = String(value ?? '').trim()
  return normalized || '—'
}

const siteSettingsDiffDetails = computed(() => {
  const base = publishedSiteSettings.value || {}
  const compare = siteData.value || {}
  const defaultSiteSettings = createSiteSettingsDefaults()
  const details = []

  SITE_SETTINGS_DIFF_FIELDS.forEach((field) => {
    let baseValue = field.key === 'contactSpam'
      ? contactSpamDiffValue(base)
      : base?.[field.key]
    let compareValue = field.key === 'contactSpam'
      ? contactSpamDiffValue(compare)
      : compare?.[field.key]
    if (field.key === 'trackingConsentEnabled') {
      baseValue = baseValue !== false
      compareValue = compareValue !== false
    }
    if (field.key === 'trackingGoogleAnalyticsOff') {
      baseValue = baseValue === true
      compareValue = compareValue === true
    }
    if (field.key === 'trackingConsentMessage') {
      baseValue = baseValue || defaultSiteSettings.trackingConsentMessage
      compareValue = compareValue || defaultSiteSettings.trackingConsentMessage
    }
    if (['appIcon', 'splashImage', 'splashBackgroundColor'].includes(field.key)) {
      baseValue = baseValue || ''
      compareValue = compareValue || ''
    }
    if (field.key === 'analyticsEvents') {
      baseValue = normalizeAnalyticsEvents(baseValue)
      compareValue = normalizeAnalyticsEvents(compareValue)
    }
    if (field.key === 'sitemap') {
      baseValue = baseValue || null
      compareValue = compareValue || null
    }
    if (areEqualNormalized(baseValue, compareValue))
      return
    details.push({
      key: field.key,
      label: field.label,
      published: summarizeSiteSettingsValue(baseValue, field.format),
      current: summarizeSiteSettingsValue(compareValue, field.format),
    })
  })

  return details
})

const setSiteDomains = (document, domains) => {
  Object.assign(document, normalizeSiteDomainSettings({ ...document, domains }))
}
const saveSiteSettingsDocument = async (document) => {
  const normalized = { ...document, ...normalizeSiteDomainSettings(document) }
  if (normalized.sitemap != null)
    normalized.sitemap = prepareSitemapSettings(normalized.sitemap)
  const result = await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, normalized)
  if (result?.success === false)
    throw new Error(result.message || 'Unable to save site settings.')
  return { ...result, data: { ...normalized, docId: result?.docId || result?.meta?.docId || normalized.docId } }
}

const publishSiteSettings = async ({ siteVersion = null, bumpVersion = true } = {}) => {
  console.log('Publishing site settings for site:', props.site)
  const nextVersion = siteVersion || (bumpVersion ? getNextVersion(siteData.value?.version) : siteData.value?.version)
  const defaultSiteSettings = createSiteSettingsDefaults()
  const payload = {
    ...siteData.value,
    ...normalizeSiteDomainSettings(siteData.value),
    trackingConsentEnabled: siteData.value?.trackingConsentEnabled !== false,
    trackingConsentMessage: siteData.value?.trackingConsentMessage || defaultSiteSettings.trackingConsentMessage,
    analyticsEvents: normalizeAnalyticsEvents(siteData.value?.analyticsEvents),
    version: nextVersion,
  }
  if (payload.sitemap != null)
    payload.sitemap = reconcilePostSitemaps({ settings: payload.sitemap, pages: publishedPages.value, menus: payload.menus || {} })
  if (payload.sitemap != null && !areEqualNormalized(payload.sitemap, siteData.value.sitemap))
    await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, props.site, { sitemap: payload.sitemap })
  if (bumpVersion) {
    await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, props.site, {
      version: nextVersion,
    })
  }
  await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`, payload)
  return nextVersion
}

const discardSiteSettings = async () => {
  console.log('Discarding site settings for site:', props.site)
  const publishedSite = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`]?.[props.site]
  if (publishedSite) {
    const defaultSiteSettings = createSiteSettingsDefaults()
    const defaultRestrictedContent = defaultSiteSettings.restrictedContent || {}
    const defaultContactSpam = defaultSiteSettings.contactSpam || {}
    await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, props.site, {
      domains: publishedSite.domains || [],
      menus: publishedSite.menus || {},
      theme: publishedSite.theme || '',
      allowedThemes: publishedSite.allowedThemes || [],
      logo: publishedSite.logo || '',
      logoLight: publishedSite.logoLight || '',
      logoText: publishedSite.logoText || '',
      logoType: publishedSite.logoType || 'image',
      brandLogoDark: publishedSite.brandLogoDark || '',
      brandLogoLight: publishedSite.brandLogoLight || '',
      favicon: publishedSite.favicon || '',
      appIcon: publishedSite.appIcon || '',
      splashImage: publishedSite.splashImage || '',
      splashBackgroundColor: publishedSite.splashBackgroundColor || '',
      sitemap: publishedSite.sitemap || null,
      menuPosition: publishedSite.menuPosition || '',
      forwardApex: publishedSite.forwardApex !== false,
      canonicalDomain: Object.prototype.hasOwnProperty.call(publishedSite, 'canonicalDomain')
        ? publishedSite.canonicalDomain
        : undefined,
      contactEmail: publishedSite.contactEmail || '',
      contactPhone: publishedSite.contactPhone || '',
      metaTitle: publishedSite.metaTitle || '',
      metaDescription: publishedSite.metaDescription || '',
      structuredData: publishedSite.structuredData || '',
      trackingFacebookPixel: publishedSite.trackingFacebookPixel || '',
      trackingGoogleAnalytics: publishedSite.trackingGoogleAnalytics || '',
      trackingGoogleAnalyticsOff: publishedSite.trackingGoogleAnalyticsOff === true,
      trackingAdroll: publishedSite.trackingAdroll || '',
      trackingAdrollPixelId: publishedSite.trackingAdrollPixelId || '',
      trackingConsentEnabled: publishedSite.trackingConsentEnabled !== false,
      trackingConsentMessage: publishedSite.trackingConsentMessage || defaultSiteSettings.trackingConsentMessage,
      analyticsEvents: normalizeAnalyticsEvents(publishedSite.analyticsEvents),
      sureFeedURL: publishedSite.sureFeedURL || '',
      socialFacebook: publishedSite.socialFacebook || '',
      socialInstagram: publishedSite.socialInstagram || '',
      socialTwitter: publishedSite.socialTwitter || '',
      socialLinkedIn: publishedSite.socialLinkedIn || '',
      socialYouTube: publishedSite.socialYouTube || '',
      socialTikTok: publishedSite.socialTikTok || '',
      restrictedContent: publishedSite.restrictedContent || defaultRestrictedContent,
      contactSpam: publishedSite.contactSpam || defaultContactSpam,
    })
  }
}

const unpublishSiteName = computed(() => String(siteData.value?.name || '').trim())
const canConfirmUnpublish = computed(() => canEditSiteSettings.value
  && !state.unpublishing && Boolean(unpublishSiteName.value)
  && state.unpublishConfirmation === unpublishSiteName.value
  && state.unpublishSiteId === props.site
  && state.unpublishOrgId === organizationId.value)
const openUnpublishDialog = () => {
  state.unpublishConfirmation = ''
  state.unpublishError = ''
  state.unpublishSiteId = props.site
  state.unpublishOrgId = organizationId.value
  state.unpublishDialogOpen = true
}
const unPublishSite = async () => {
  if (!canConfirmUnpublish.value)
    return
  const path = edgeGlobal.edgeState.organizationDocPath
  const siteId = props.site
  state.unpublishing = true
  state.unpublishError = ''
  const check = (result) => {
    if (result?.success === false)
      throw new Error(result.message || 'Unable to unpublish this site.')
  }
  try {
    const pages = edgeFirebase.data?.[`${path}/sites/${siteId}/pages`] || {}
    for (const pageId of Object.keys(pages)) {
      if (path !== edgeGlobal.edgeState.organizationDocPath || props.site !== siteId)
        throw new Error('The selected site changed. Reopen the confirmation before continuing.')
      check(await edgeFirebase.removeDoc(`${path}/sites/${siteId}/published`, pageId))
    }
    if (path !== edgeGlobal.edgeState.organizationDocPath || props.site !== siteId)
      throw new Error('The selected site changed. Reopen the confirmation before continuing.')
    check(await edgeFirebase.removeDoc(`${path}/published-site-settings`, siteId))
    state.unpublishDialogOpen = false
    edgeFirebase?.toast?.success?.('Site unpublished. Its domain connections have been retained.')
  }
  catch (error) {
    state.unpublishError = `${error?.message || 'Unpublishing failed.'} Some pages may already be offline; review the site before retrying.`
  }
  finally {
    state.unpublishing = false
  }
}

const publishSite = async ({ siteVersion = null, bumpSiteVersion = true } = {}) => {
  const pagesData = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`] || {}
  const pageVersions = {}
  const nextSiteVersion = siteVersion || (bumpSiteVersion ? getNextVersion(siteData.value?.version) : siteData.value?.version)

  for (const [pageId, pageData] of Object.entries(pagesData)) {
    const normalizedVersion = Number(pageData?.version)
    const pageVersion = Number.isFinite(normalizedVersion) ? Math.max(0, Math.trunc(normalizedVersion)) : 1
    pageVersions[pageId] = pageVersion
    await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/published`, {
      ...preparePostTypePage(pageData, pageId),
      version: pageVersion,
    })
  }

  const siteUpdate = {
    pageVersions,
  }
  if (bumpSiteVersion)
    siteUpdate.version = nextSiteVersion

  await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, props.site, siteUpdate)

  try {
    const publishedUpdate = {
      pageVersions,
    }
    if (nextSiteVersion)
      publishedUpdate.version = nextSiteVersion
    await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`, props.site, publishedUpdate)
  }
  catch {
    await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`, {
      ...siteData.value,
      docId: props.site,
      version: nextSiteVersion,
      pageVersions,
    })
  }

  return nextSiteVersion
}

const publishSiteAndSettings = async () => {
  if (state.publishSiteLoading)
    return
  state.publishSiteLoading = true
  try {
    const siteVersion = getNextVersion(siteData.value?.version)
    await publishSite({ siteVersion, bumpSiteVersion: false })
    await publishSiteSettings({ siteVersion, bumpVersion: true })
  }
  finally {
    state.publishSiteLoading = false
  }
}

const pages = computed(() => {
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`] || {}
})

const customPostTypes = computed(() => {
  const titles = new Map()
  const visit = (items) => {
    if (!Array.isArray(items))
      return
    for (const entry of items) {
      if (typeof entry?.item === 'string') {
        const title = String(entry.menuTitle || '').trim()
        if (title && !titles.has(entry.item))
          titles.set(entry.item, title)
      }
      else if (entry?.item && typeof entry.item === 'object' && entry.item.type !== 'external') {
        Object.values(entry.item).forEach(visit)
      }
    }
  }
  Object.values(siteData.value?.menus || {}).forEach(visit)
  return getPostTypes(pages.value)
    .map(type => ({ ...type, name: titles.get(type.id) || type.name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
})
const selectedCustomPostType = computed(() => route.query.postType
  ? customPostTypes.value.find(type => type.id === String(route.query.postType)) || null
  : customPostTypes.value[0] || null)
const defaultViewMode = computed(() => {
  if (canViewPagesTab.value)
    return 'pages'
  if (canViewPostsTab.value && customPostTypes.value.length)
    return 'custom'
  if (canViewInboxTab.value)
    return 'submissions'
  if (canViewAnalyticsTab.value)
    return 'analytics'
  if (canViewRestrictedTab.value)
    return 'restricted'
  if (canViewMediaTab.value)
    return 'media'
  return 'pages'
})
const selectCustomPostType = async (id = '') => {
  const query = { ...route.query }
  if (id) query.postType = id
  else delete query.postType
  const failure = await router.push({ path: pageRouteBase.value, query })
  if (failure) return
  state.selectedPostId = ''
  state.viewMode = 'custom'
}

const openPagesExportDialog = (total) => {
  state.exportDialogOpen = true
  state.exportDialogStatus = 'running'
  state.exportDialogProcessed = 0
  state.exportDialogTotal = total
  state.exportDialogCurrentItem = ''
  state.exportCancelRequested = false
}

const syncPagesExportProgress = ({ completed = 0, total = 0, suggestedName = '' } = {}) => {
  state.exportDialogOpen = true
  state.exportDialogProcessed = completed
  state.exportDialogTotal = total || state.exportDialogTotal
  state.exportDialogCurrentItem = suggestedName || ''
}

const finishPagesExportDialog = (savedCount) => {
  state.exportDialogProcessed = savedCount
  state.exportDialogStatus = savedCount === state.exportDialogTotal ? 'complete' : 'canceled'
  state.exportCancelRequested = false
}

const cancelPagesExport = () => {
  if (!state.exportingPages)
    return
  state.exportCancelRequested = true
}

const closePagesExportDialog = () => {
  if (state.exportingPages)
    return
  state.exportDialogOpen = false
}

const exportAllPages = async () => {
  if (state.exportingPages)
    return
  const files = Object.entries(pages.value || {})
    .sort(([leftId], [rightId]) => String(leftId).localeCompare(String(rightId)))
    .map(([docId, doc]) => ({
      suggestedName: `page-${docId}.json`,
      payload: {
        ...edgeGlobal.dupObject(doc || {}),
        docId,
      },
    }))

  if (!files.length) {
    edgeFirebase?.toast?.error?.('No pages available to export.')
    return
  }

  openPagesExportDialog(files.length)
  state.exportingPages = true
  try {
    const savedCount = await saveJsonFiles(files, {
      onProgress: syncPagesExportProgress,
      shouldCancel: () => state.exportCancelRequested,
    })
    finishPagesExportDialog(savedCount)
    if (savedCount === files.length)
      edgeFirebase?.toast?.success?.(`Exported ${files.length} page${files.length === 1 ? '' : 's'}.`)
    else if (savedCount > 0)
      edgeFirebase?.toast?.success?.(`Exported ${savedCount} of ${files.length} pages.`)
  }
  finally {
    state.exportingPages = false
    if (state.exportDialogStatus === 'running') {
      state.exportDialogStatus = 'canceled'
      state.exportCancelRequested = false
    }
  }
}

const blocksCollection = computed(() => {
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`] || {}
})

const publishedPages = computed(() => {
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/published`] || {}
})

const pageRouteBase = computed(() => {
  return props.site === 'templates'
    ? '/app/dashboard/templates'
    : `/app/dashboard/sites/${props.site}`
})

const _pageList = computed(() => {
  return Object.entries(pages.value || {})
    .map(([id, data]) => ({
      id,
      name: data?.name || 'Untitled Page',
      lastUpdated: data?.last_updated || data?.doc_created_at,
    }))
    .sort((a, b) => (b.lastUpdated ?? 0) - (a.lastUpdated ?? 0))
})

const TEMPLATE_PAGE_SEARCH_TYPE_OPTIONS = [
  { value: 'all', label: 'Name + Doc ID' },
  { value: 'name', label: 'Name' },
  { value: 'docId', label: 'Doc ID' },
]

const templatePageSearchFields = computed(() => {
  if (state.templatePageSearchType === 'name')
    return ['name']
  if (state.templatePageSearchType === 'docId')
    return ['docId']
  return ['name', 'docId']
})

const templatePageTagFilterOptions = computed(() => [])

const normalizePreviewColumns = (row) => {
  if (!Array.isArray(row?.columns) || !row.columns.length)
    return []
  return row.columns.map((column, idx) => ({
    id: column?.id || `${row?.id || 'row'}-col-${idx}`,
    span: Number(column?.span) || null,
    blocks: Array.isArray(column?.blocks) ? column.blocks.filter(Boolean) : [],
  }))
}

const templatePreviewRows = (pageDoc) => {
  const structureRows = Array.isArray(pageDoc?.structure) ? pageDoc.structure : []
  if (structureRows.length) {
    return structureRows
      .map((row, rowIndex) => ({
        id: row?.id || `${pageDoc?.docId || 'template-page'}-row-${rowIndex}`,
        columns: normalizePreviewColumns(row),
      }))
      .filter(row => row.columns.length > 0)
  }

  const legacyBlocks = Array.isArray(pageDoc?.content) ? pageDoc.content.filter(Boolean) : []
  if (!legacyBlocks.length)
    return []
  return [{
    id: `${pageDoc?.docId || 'template-page'}-legacy-row`,
    columns: [{
      id: `${pageDoc?.docId || 'template-page'}-legacy-col`,
      span: null,
      blocks: legacyBlocks,
    }],
  }]
}

const templatePageHasPreview = pageDoc => templatePreviewRows(pageDoc).length > 0

const getSitePagePreviewBlockPendingKey = (row, rowIndex, column, colIndex, blockIdx) => {
  return `${row?.id || rowIndex}:${column?.id || colIndex}:${blockIdx}`
}

const isSitePagePreviewBlocksPending = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId)
    return false
  return Object.values(state.sitePagePreviewPendingBlocks?.[docId] || {}).some(Boolean)
}

const setSitePagePreviewBlockPending = (pageDoc, key, pending) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId || !key)
    return
  if (!state.sitePagePreviewPendingBlocks[docId])
    state.sitePagePreviewPendingBlocks[docId] = {}
  if (pending) {
    state.sitePagePreviewPendingBlocks[docId][key] = true
    return
  }
  delete state.sitePagePreviewPendingBlocks[docId][key]
  if (!Object.keys(state.sitePagePreviewPendingBlocks[docId]).length)
    delete state.sitePagePreviewPendingBlocks[docId]
  nextTick(() => scheduleSitePagePreviewSnapshotCapture(pageDoc))
}

const resolveTemplateBlockSource = (pageDoc, blockRef) => {
  if (!blockRef)
    return null
  if (typeof blockRef === 'object')
    return blockRef
  const lookupId = String(blockRef).trim()
  if (!lookupId)
    return null
  const templateBlocks = Array.isArray(pageDoc?.content) ? pageDoc.content : []
  return templateBlocks.find(block => block?.id === lookupId || block?.blockId === lookupId) || null
}

const EMPTY_PREVIEW_VALUES = {}
const EMPTY_PREVIEW_META = {}
const hasPreviewObjectEntries = (value) => {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

const resolveBlockForPreview = (block) => {
  if (!block)
    return null
  const libraryBlock = block?.blockId ? blocksCollection.value?.[block.blockId] : null
  if (typeof block === 'string' && blocksCollection.value?.[block]) {
    const libraryBlock = blocksCollection.value[block]
    return {
      content: libraryBlock.content || libraryBlock.template || '',
      templateVersion: Number(libraryBlock.templateVersion) === 2 ? 2 : 1,
      template: libraryBlock.template || '',
      schema: libraryBlock.schema || {},
      dataSources: libraryBlock.dataSources || {},
      values: libraryBlock.values || EMPTY_PREVIEW_VALUES,
      meta: libraryBlock.meta || EMPTY_PREVIEW_META,
      isOverrideBlock: libraryBlock.isOverrideBlock === true,
    }
  }
  if (block.content || block.template) {
    const templateIsV2 = Number(block.templateVersion) === 2 || Number(libraryBlock?.templateVersion) === 2
    const useLibraryDefinition = templateIsV2 && hasPreviewObjectEntries(libraryBlock)
    return {
      content: useLibraryDefinition
        ? (libraryBlock.content || libraryBlock.template || '')
        : (block.content || libraryBlock?.content || libraryBlock?.template || block.template || ''),
      templateVersion: templateIsV2 ? 2 : 1,
      template: useLibraryDefinition
        ? (libraryBlock.template || '')
        : (block.template || libraryBlock?.template || ''),
      schema: useLibraryDefinition
        ? (libraryBlock.schema || {})
        : (hasPreviewObjectEntries(block.schema) ? block.schema : (libraryBlock?.schema || {})),
      dataSources: useLibraryDefinition
        ? (libraryBlock.dataSources || {})
        : (hasPreviewObjectEntries(block.dataSources) ? block.dataSources : (libraryBlock?.dataSources || {})),
      values: { ...(libraryBlock?.values || {}), ...(block.values || {}) },
      meta: { ...(libraryBlock?.meta || {}), ...(block.meta || {}) },
      isOverrideBlock: libraryBlock
        ? libraryBlock.isOverrideBlock === true
        : block.isOverrideBlock === true,
    }
  }
  if (libraryBlock) {
    return {
      content: libraryBlock.content || libraryBlock.template || '',
      templateVersion: Number(libraryBlock.templateVersion) === 2 ? 2 : 1,
      template: libraryBlock.template || '',
      schema: libraryBlock.schema || {},
      dataSources: libraryBlock.dataSources || {},
      values: block.values || libraryBlock.values || EMPTY_PREVIEW_VALUES,
      meta: block.meta || libraryBlock.meta || EMPTY_PREVIEW_META,
      isOverrideBlock: libraryBlock.isOverrideBlock === true,
    }
  }
  return null
}

const resolveTemplateBlockForPreview = (pageDoc, blockRef) => {
  const source = resolveTemplateBlockSource(pageDoc, blockRef)
  return resolveBlockForPreview(source || blockRef)
}

const hasExplicitPreviewSpan = (column) => {
  const span = column?.span
  return span !== null && span !== undefined && span !== '' && Number.isFinite(Number(span))
}

const hasPreviewSpans = row => (row?.columns || []).some(hasExplicitPreviewSpan)

const previewGridClass = (row) => {
  if (hasPreviewSpans(row))
    return 'grid grid-cols-1 sm:grid-cols-6 gap-4'
  const count = row?.columns?.length || 1
  const map = {
    1: 'grid grid-cols-1 gap-4',
    2: 'grid grid-cols-1 sm:grid-cols-2 gap-4',
    3: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4',
    4: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4',
    5: 'grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-4',
    6: 'grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-4',
  }
  return map[count] || map[1]
}

const previewColumnStyle = (column) => {
  if (!hasExplicitPreviewSpan(column))
    return {}
  const span = Number(column?.span)
  const safeSpan = Math.min(Math.max(span, 1), 6)
  return { gridColumn: `span ${safeSpan} / span ${safeSpan}` }
}

const getSitePagePreviewScale = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  return Number(sitePagePreviewScales.value?.[docId] || 0.18)
}

const sitePagePreviewScaleStyle = pageDoc => ({
  transform: `translateX(-50%) scale(${getSitePagePreviewScale(pageDoc)})`,
  height: `${400 / getSitePagePreviewScale(pageDoc)}px`,
  minHeight: '0',
  padding: '0',
  marginBottom: '0',
})

const updateSitePagePreviewScale = (pageDoc, element) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!element)
    return
  const width = element.getBoundingClientRect?.().width || 0
  if (!width)
    return
  const nextScale = Math.max(0.12, Math.min(0.5, width / SITE_PAGE_PREVIEW_BASE_WIDTH))
  const roundedScale = Number(nextScale.toFixed(4))
  if (docId && sitePagePreviewScales.value?.[docId] !== roundedScale)
    sitePagePreviewScales.value = { ...sitePagePreviewScales.value, [docId]: roundedScale }
}

const sitePagePreviewScaleObservers = new Map()
const observeSitePagePreviewScale = (pageDoc, element) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!element || typeof ResizeObserver === 'undefined') {
    updateSitePagePreviewScale(pageDoc, element)
    return
  }
  if (docId && sitePagePreviewScaleObservers.has(docId))
    sitePagePreviewScaleObservers.get(docId)?.disconnect?.()
  updateSitePagePreviewScale(pageDoc, element)
  const observer = new ResizeObserver((entries) => {
    const entry = entries?.[0]
    if (!entry?.target)
      return
    updateSitePagePreviewScale(pageDoc, entry.target)
  })
  observer.observe(element)
  if (docId)
    sitePagePreviewScaleObservers.set(docId, observer)
}

const getTemplatePagePreviewKey = (docId) => {
  const themeId = String(selectedTemplatePreviewThemeId.value || 'no-theme')
  const siteId = String(selectedTemplatePreviewSiteId.value || 'no-site')
  const themeVersion = getThemePreviewVersion(themeCollection.value?.[themeId] || null)
  return `${String(docId || 'template-page')}:${siteId}:${themeId}:${themeVersion}`
}

const sitePreviewTheme = computed(() => {
  const themeId = String(siteData.value?.theme || '').trim()
  if (!themeId)
    return null
  return parseThemeDoc(themeCollection.value?.[themeId]) || null
})
const sitePreviewHead = computed(() => {
  const themeId = String(siteData.value?.theme || '').trim()
  return themeId ? parseHeadDoc(themeCollection.value?.[themeId]) : {}
})
const sitePreviewThemeReady = computed(() => {
  return !String(siteData.value?.theme || '').trim() || !!sitePreviewTheme.value
})

const activePreviewHead = computed(() => {
  if (isTemplateSite.value)
    return selectedTemplatePreviewHead.value || {}
  return sitePreviewHead.value || {}
})

useHead(() => activePreviewHead.value || {})

const getSitePagePreviewKey = (docId) => {
  const themeId = String(siteData.value?.theme || 'no-theme')
  const themeVersion = getThemePreviewVersion(themeCollection.value?.[themeId] || null)
  return `${String(docId || 'page')}:${props.site}:${themeId}:${themeVersion}`
}

const loadHtml2Canvas = () => {
  if (!html2canvasModulePromise)
    html2canvasModulePromise = import('html2canvas')
  return html2canvasModulePromise
}

const createPreviewSignatureHash = (value) => {
  const input = stableSerialize(value)
  let hash = 5381
  for (let index = 0; index < input.length; index++)
    hash = ((hash << 5) + hash) ^ input.charCodeAt(index)
  return String(hash >>> 0)
}

const getPagePreviewBlockRenderKey = (baseKey, pageDoc, blockRef, blockIdx) => {
  const block = resolveTemplateBlockForPreview(pageDoc, blockRef)
  return `${baseKey}:${blockIdx}:${createPreviewSignatureHash(block || {})}`
}

const getSitePagePreviewBlockSignature = (pageDoc) => {
  return templatePreviewRows(pageDoc).map(row => ({
    id: row.id,
    columns: row.columns.map(column => ({
      id: column.id,
      span: column.span,
      blocks: (column.blocks || []).map((blockRef) => {
        const block = resolveTemplateBlockForPreview(pageDoc, blockRef)
        return {
          content: block?.content || null,
          templateVersion: block?.templateVersion || null,
          template: block?.template || null,
          schema: block?.schema || null,
          dataSources: block?.dataSources || null,
          values: block?.values || null,
          meta: block?.meta || null,
        }
      }),
    })),
  }))
}

const getSitePagePreviewPageRowsSignature = (pageDoc) => {
  return templatePreviewRows(pageDoc).map(row => ({
    id: row.id,
    columns: row.columns.map(column => ({
      id: column.id,
      span: column.span,
      blocks: (column.blocks || []).map((blockRef) => {
        if (!blockRef || typeof blockRef !== 'object')
          return blockRef || null
        return {
          id: blockRef.id || null,
          blockId: blockRef.blockId || null,
          content: blockRef.content || null,
          values: blockRef.values || null,
          meta: blockRef.meta || null,
        }
      }),
    })),
  }))
}

const getSitePagePreviewThemeSignature = () => {
  const themeId = String(siteData.value?.theme || '').trim()
  const themeDoc = themeId ? themeCollection.value?.[themeId] || null : null
  return createPreviewSignatureHash({
    id: themeId || 'no-theme',
    theme: themeDoc?.theme || null,
    extraCSS: themeDoc?.extraCSS || '',
  })
}

const getSitePagePreviewSiteSignature = () => {
  const currentSiteData = siteData.value || {}
  return createPreviewSignatureHash({
    theme: currentSiteData.theme || null,
    menus: currentSiteData.menus || null,
    restrictedContent: currentSiteData.restrictedContent || null,
    logo: currentSiteData.logo || null,
    logoLight: currentSiteData.logoLight || null,
    logoText: currentSiteData.logoText || null,
    logoType: currentSiteData.logoType || null,
    brandLogoDark: currentSiteData.brandLogoDark || null,
    brandLogoLight: currentSiteData.brandLogoLight || null,
  })
}

const getSitePagePreviewPageSnapshotSignature = (pageDoc) => {
  return createPreviewSignatureHash({
    thumbnailVersion: SITE_PAGE_PREVIEW_THUMBNAIL_VERSION,
    siteId: props.site,
    pageId: pageDoc?.docId || null,
    version: pageDoc?.version || null,
    rows: getSitePagePreviewPageRowsSignature(pageDoc),
    draftPosts: draftPostPreviewContext(pageDoc, pageDoc?.docId, organizationId.value, props.site) ? (edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/posts`] || {}) : null,
  })
}

const getSitePagePreviewFullSnapshotSignature = (pageDoc) => {
  return createPreviewSignatureHash({
    thumbnailVersion: SITE_PAGE_PREVIEW_THUMBNAIL_VERSION,
    previewKey: getSitePagePreviewKey(pageDoc?.docId),
    site: getSitePagePreviewSiteSignature(),
    theme: getSitePagePreviewThemeSignature(),
    version: pageDoc?.version || null,
    rows: getSitePagePreviewBlockSignature(pageDoc),
    draftPosts: draftPostPreviewContext(pageDoc, pageDoc?.docId, organizationId.value, props.site) ? (edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/posts`] || {}) : null,
  })
}

const getSitePagePreviewSnapshotSignature = (pageDoc) => {
  return isPreviewSnapshotDevRefreshEnabled()
    ? getSitePagePreviewFullSnapshotSignature(pageDoc)
    : getSitePagePreviewPageSnapshotSignature(pageDoc)
}

const getSitePagePreviewSnapshot = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  return docId ? state.sitePagePreviewSnapshots[docId] || null : null
}

const getPersistedSitePagePreviewThumbnail = (pageDoc, field = 'previewThumbnail') => {
  return pageDoc?.[field] && typeof pageDoc[field] === 'object'
    ? pageDoc[field]
    : null
}

const getPersistedSitePagePreviewThumbnailUrl = (pageDoc, field = 'previewThumbnail') => {
  const previewThumbnail = getPersistedSitePagePreviewThumbnail(pageDoc, field)
  return String(previewThumbnail?.url || previewThumbnail?.downloadURL || '').trim()
}

const isPersistedSitePagePreviewThumbnailDisplayable = (pageDoc, field = 'previewThumbnail') => {
  const previewThumbnail = getPersistedSitePagePreviewThumbnail(pageDoc, field)
  return !!(
    previewThumbnail?.status === 'ready'
    && getPersistedSitePagePreviewThumbnailUrl(pageDoc, field)
  )
}

const getPersistedSitePagePreviewThumbnailUpdatedAt = (thumbnail) => {
  const timestampSeconds = Number(thumbnail?.updatedAt?.seconds)
  if (Number.isFinite(timestampSeconds) && timestampSeconds > 0)
    return timestampSeconds * 1000
  const timestampMillis = Number(thumbnail?.updatedAt)
  if (Number.isFinite(timestampMillis) && timestampMillis > 0)
    return timestampMillis
  const parsed = Date.parse(String(thumbnail?.updatedAtISO || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

const getPreferredSitePagePreviewThumbnailField = (pageDoc) => {
  const candidates = ['manualPreviewThumbnail', 'publishedPreviewThumbnail', 'previewThumbnail']
    .filter(field => isPersistedSitePagePreviewThumbnailDisplayable(pageDoc, field))
    .map(field => ({
      field,
      updatedAt: getPersistedSitePagePreviewThumbnailUpdatedAt(getPersistedSitePagePreviewThumbnail(pageDoc, field)),
    }))
  if (!candidates.length)
    return ''
  candidates.sort((a, b) => b.updatedAt - a.updatedAt)
  return candidates[0].field
}

const getPreferredSitePagePreviewThumbnail = (pageDoc) => {
  const field = getPreferredSitePagePreviewThumbnailField(pageDoc)
  return field ? getPersistedSitePagePreviewThumbnail(pageDoc, field) : null
}

const isSitePagePreviewSnapshotFresh = (pageDoc) => {
  const snapshot = getSitePagePreviewSnapshot(pageDoc)
  return !!(
    snapshot?.status === 'ready'
    && snapshot.dataUrl
    && snapshot.signature === getSitePagePreviewSnapshotSignature(pageDoc)
  )
}

const isSitePagePreviewSnapshotDisplayable = (pageDoc) => {
  const snapshot = getSitePagePreviewSnapshot(pageDoc)
  return !!(
    ['ready', 'uploading'].includes(snapshot?.status)
    && snapshot.dataUrl
    && snapshot.signature === getSitePagePreviewSnapshotSignature(pageDoc)
  )
}

const hasFreshSitePagePreviewImage = (pageDoc) => {
  if (!SITE_PAGE_PREVIEW_JPEG_ENABLED && !SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED)
    return false
  return (SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED && !!getPreferredSitePagePreviewThumbnail(pageDoc))
    || (SITE_PAGE_PREVIEW_JPEG_ENABLED && isSitePagePreviewSnapshotDisplayable(pageDoc))
}

const getFreshSitePagePreviewImageUrl = (pageDoc) => {
  if (!SITE_PAGE_PREVIEW_JPEG_ENABLED && !SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED)
    return ''
  const field = getPreferredSitePagePreviewThumbnailField(pageDoc)
  if (field)
    return getPersistedSitePagePreviewThumbnailUrl(pageDoc, field)
  if (isSitePagePreviewSnapshotDisplayable(pageDoc))
    return getSitePagePreviewSnapshot(pageDoc)?.dataUrl || ''
  return ''
}

const isSitePagePreviewForcedRendered = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  return !!(docId && sitePagePreviewForcedRendered.value.has(docId))
}

const shouldShowSitePagePreviewImage = (pageDoc) => {
  if (!SITE_PAGE_PREVIEW_JPEG_ENABLED && !SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED)
    return false
  return hasFreshSitePagePreviewImage(pageDoc) && !isSitePagePreviewForcedRendered(pageDoc)
}

const isSitePagePreviewDecisionPending = (pageDoc) => {
  if (state.pagePreviewsLoading || (!isTemplateSite.value && !Object.keys(siteData.value).length))
    return true
  if (!SITE_PAGE_PREVIEW_JPEG_ENABLED && !SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED)
    return false
  if (shouldShowSitePagePreviewImage(pageDoc))
    return false
  return !!state.pagePreviewsLoading
}

const toggleSitePagePreviewRendered = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId)
    return
  const next = new Set(sitePagePreviewForcedRendered.value)
  if (next.has(docId))
    next.delete(docId)
  else
    next.add(docId)
  sitePagePreviewForcedRendered.value = next
}

const getSitePagePreviewSnapshotLabel = (pageDoc) => {
  const snapshot = getSitePagePreviewSnapshot(pageDoc)
  const persistedField = getPreferredSitePagePreviewThumbnailField(pageDoc)
  if (persistedField === 'publishedPreviewThumbnail')
    return 'Published JPEG (Firebase)'
  if (persistedField === 'manualPreviewThumbnail')
    return 'Manual JPEG (Firebase)'
  if (persistedField === 'previewThumbnail')
    return 'Cached JPEG (Legacy)'
  if (isSitePagePreviewSnapshotFresh(pageDoc)) {
    const renderer = String(snapshot?.renderer || '').trim()
    return renderer ? `Captured JPEG (${renderer})` : 'Captured JPEG'
  }
  if (snapshot?.status === 'uploading') {
    const renderer = String(snapshot?.renderer || '').trim()
    return renderer ? `Uploading JPEG (${renderer})` : 'Uploading JPEG'
  }
  if (snapshot?.status === 'queued')
    return 'Queued JPEG...'
  if (snapshot?.status === 'capturing')
    return 'Capturing JPEG...'
  if (snapshot?.status === 'failed') {
    const reason = String(snapshot.errorMessage || '').trim()
    return reason
      ? `Live preview - capture failed once: ${reason.slice(0, 120)}`
      : 'Live preview - capture failed once'
  }
  return 'Live preview'
}

const getSitePagePreviewSnapshotTitle = (pageDoc) => {
  const snapshot = getSitePagePreviewSnapshot(pageDoc)
  if (snapshot?.errorMessage)
    return snapshot.errorMessage
  const publishedError = getPersistedSitePagePreviewThumbnail(pageDoc, 'publishedPreviewThumbnail')?.errorMessage
  const manualError = getPersistedSitePagePreviewThumbnail(pageDoc, 'manualPreviewThumbnail')?.errorMessage
  return publishedError || manualError || getSitePagePreviewSnapshotLabel(pageDoc)
}

const isSitePagePreviewBackendRefreshPending = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  const snapshot = getSitePagePreviewSnapshot(pageDoc)
  return !!(
    docId
    && (
      sitePagePreviewBackendQueued.has(docId)
      || ['queued', 'capturing'].includes(snapshot?.status)
    )
  )
}

const normalizePreviewCaptureError = (error) => {
  const message = String(error?.message || '').trim()
  if (message)
    return message
  const name = String(error?.name || '').trim()
  const code = String(error?.code || '').trim()
  const status = String(error?.status || '').trim()
  const statusText = String(error?.statusText || '').trim()
  const type = String(error?.type || '').trim()
  const details = [name, code, status, statusText, type].filter(Boolean).join(' ')
  if (details)
    return details
  if (error && typeof error === 'object') {
    try {
      const entries = Object.entries(error)
        .filter(([, value]) => value !== undefined && value !== null && typeof value !== 'function')
        .slice(0, 8)
      if (entries.length) {
        return entries
          .map(([key, value]) => `${key}: ${typeof value === 'object' ? stableSerialize(value) : String(value)}`)
          .join(', ')
          .slice(0, 300)
      }
    }
    catch {}
  }
  const fallback = String(error || '').trim()
  return fallback && fallback !== '[object Object]' ? fallback : 'Preview capture failed with an unknown object error.'
}

const dataUrlToFile = async (dataUrl, fileName) => {
  const response = await fetch(dataUrl)
  const blob = await response.blob()
  if (typeof globalThis.File === 'function')
    return new globalThis.File([blob], fileName, { type: blob.type || 'image/jpeg' })
  Object.defineProperty(blob, 'name', {
    value: fileName,
    configurable: true,
  })
  return blob
}

const firebaseStoragePublicUrl = (filePath) => {
  const bucket = String(edgeFirebase?.firebaseConfig?.storageBucket || '').trim()
  const normalizedFilePath = String(filePath || '').trim()
  if (!bucket || !normalizedFilePath)
    return ''
  return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(normalizedFilePath)}?alt=media`
}

const uploadSitePagePreviewSnapshot = async ({ pageDoc, dataUrl, signature, renderer }) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId || !dataUrl || sitePagePreviewSnapshotUploads.has(docId))
    return
  const pageSignature = getSitePagePreviewPageSnapshotSignature(pageDoc)
  const fullSignature = getSitePagePreviewFullSnapshotSignature(pageDoc)
  const refreshMode = isPreviewSnapshotDevRefreshEnabled() ? 'dev-full' : 'page'
  sitePagePreviewSnapshotUploads.add(docId)
  state.sitePagePreviewSnapshots[docId] = {
    status: 'uploading',
    signature,
    dataUrl,
    renderer,
  }
  try {
    const fileName = `cms-page-preview-${props.site}-${docId}-${signature}.jpg`
      .replace(/[^a-z0-9_.-]/gi, '-')
      .toLowerCase()
    const file = await dataUrlToFile(dataUrl, fileName)
    const result = await edgeFirebase.uploadFile(
      edgeGlobal.edgeState.currentOrganization,
      file,
      'cms-page-previews',
      true,
      false,
      {
        cmsPagePreview: true,
        siteId: props.site,
        pageId: docId,
        signature,
        pageSignature,
        fullSignature,
        refreshMode,
        renderer,
      },
    )
    if (!result?.success)
      throw new Error(result?.message || 'Firebase preview upload failed.')

    const filePath = String(result?.meta?.file || '').trim()
    const url = firebaseStoragePublicUrl(filePath)
    if (!url)
      throw new Error('Firebase preview upload did not return a usable file path.')

    const previewThumbnail = {
      status: 'ready',
      provider: 'firebase-storage',
      url,
      filePath,
      fileDocId: result?.meta?.fileDocId || '',
      signature,
      pageSignature,
      fullSignature,
      refreshMode,
      renderer,
      updatedAt: new Date().toISOString(),
    }
    await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`, docId, {
      previewThumbnail,
    })
    state.sitePagePreviewSnapshots[docId] = {
      status: 'ready',
      signature,
      dataUrl,
      renderer,
      uploaded: true,
      url,
      capturedAt: Date.now(),
    }
  }
  catch (error) {
    state.sitePagePreviewSnapshots[docId] = {
      status: 'failed',
      signature,
      dataUrl: '',
      errorMessage: `upload: ${normalizePreviewCaptureError(error)}`,
    }
  }
  finally {
    sitePagePreviewSnapshotUploads.delete(docId)
  }
}

const colorValueUsesUnsupportedCaptureFunction = (value) => {
  return /oklab|oklch/i.test(String(value || ''))
}

const parseOkColorChannel = (value, percentScale = 1) => {
  const normalized = String(value || '').trim()
  if (!normalized)
    return 0
  const numeric = Number.parseFloat(normalized)
  if (!Number.isFinite(numeric))
    return 0
  return normalized.endsWith('%') ? numeric / 100 * percentScale : numeric
}

const parseOkAlpha = (value) => {
  const normalized = String(value || '').trim()
  if (!normalized)
    return 1
  const numeric = Number.parseFloat(normalized)
  if (!Number.isFinite(numeric))
    return 1
  return normalized.endsWith('%') ? numeric / 100 : numeric
}

const linearSrgbToByte = (value) => {
  const clamped = Math.min(Math.max(value, 0), 1)
  const encoded = clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * (clamped ** (1 / 2.4)) - 0.055
  return Math.round(Math.min(Math.max(encoded, 0), 1) * 255)
}

const oklabToRgbString = (l, a, b, alpha = 1) => {
  const lPrime = l + 0.3963377774 * a + 0.2158037573 * b
  const mPrime = l - 0.1055613458 * a - 0.0638541728 * b
  const sPrime = l - 0.0894841775 * a - 1.2914855480 * b
  const l3 = lPrime ** 3
  const m3 = mPrime ** 3
  const s3 = sPrime ** 3
  const r = linearSrgbToByte(+4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3)
  const g = linearSrgbToByte(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3)
  const blue = linearSrgbToByte(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3)
  const safeAlpha = Math.min(Math.max(alpha, 0), 1)
  return safeAlpha < 1 ? `rgba(${r}, ${g}, ${blue}, ${safeAlpha})` : `rgb(${r}, ${g}, ${blue})`
}

const convertOklabCaptureColor = (rawValue) => {
  const value = String(rawValue || '').trim()
  const alphaParts = value.split('/')
  const channels = alphaParts[0]
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (channels.length < 3)
    return null
  const l = parseOkColorChannel(channels[0])
  const a = parseOkColorChannel(channels[1])
  const b = parseOkColorChannel(channels[2])
  const alpha = parseOkAlpha(alphaParts[1])
  return oklabToRgbString(l, a, b, alpha)
}

const convertOklchCaptureColor = (rawValue) => {
  const value = String(rawValue || '').trim()
  const alphaParts = value.split('/')
  const channels = alphaParts[0]
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (channels.length < 3)
    return null
  const l = parseOkColorChannel(channels[0])
  const chroma = parseOkColorChannel(channels[1])
  const hue = Number.parseFloat(channels[2])
  if (!Number.isFinite(hue))
    return null
  const alpha = parseOkAlpha(alphaParts[1])
  const hueRadians = hue * Math.PI / 180
  return oklabToRgbString(l, chroma * Math.cos(hueRadians), chroma * Math.sin(hueRadians), alpha)
}

const replaceUnsupportedCaptureColors = (value, fallback = '#ffffff') => {
  return String(value || '')
    .replace(/oklab\(((?:[^()]|\([^()]*\))*)\)/gi, (_match, colorValue) => convertOklabCaptureColor(colorValue) || fallback)
    .replace(/oklch\(((?:[^()]|\([^()]*\))*)\)/gi, (_match, colorValue) => convertOklchCaptureColor(colorValue) || fallback)
}

const sanitizePreviewCloneStylesheets = (clonedDocument) => {
  clonedDocument.querySelectorAll('style').forEach((styleElement) => {
    if (!colorValueUsesUnsupportedCaptureFunction(styleElement.textContent))
      return
    styleElement.textContent = replaceUnsupportedCaptureColors(styleElement.textContent)
  })
  clonedDocument.querySelectorAll('[style]').forEach((element) => {
    const styleAttribute = element.getAttribute('style') || ''
    if (!colorValueUsesUnsupportedCaptureFunction(styleAttribute))
      return
    element.setAttribute('style', replaceUnsupportedCaptureColors(styleAttribute))
  })
}

const sanitizePreviewCloneComputedColors = (sourceElement, clonedElement) => {
  const directColorProperties = [
    'color',
    'backgroundColor',
    'borderTopColor',
    'borderRightColor',
    'borderBottomColor',
    'borderLeftColor',
    'outlineColor',
    'textDecorationColor',
    'columnRuleColor',
    'fill',
    'stroke',
  ]
  const complexColorProperties = [
    'backgroundImage',
    'boxShadow',
    'textShadow',
  ]

  const sourceNodes = [sourceElement, ...sourceElement.querySelectorAll('*')]
  const clonedNodes = [clonedElement, ...clonedElement.querySelectorAll('*')]
  clonedNodes.forEach((clonedNode, index) => {
    const sourceNode = sourceNodes[index]
    if (!sourceNode)
      return
    const style = globalThis.getComputedStyle?.(sourceNode)
    if (!style)
      return
    directColorProperties.forEach((property) => {
      const value = String(style[property] || '').trim()
      if (colorValueUsesUnsupportedCaptureFunction(value))
        clonedNode.style[property] = replaceUnsupportedCaptureColors(value)
    })
    complexColorProperties.forEach((property) => {
      const value = String(style[property] || '').trim()
      if (colorValueUsesUnsupportedCaptureFunction(value))
        clonedNode.style[property] = replaceUnsupportedCaptureColors(value, 'transparent')
    })
  })
}

const getPreviewContentVisualWidth = (previewElement) => {
  const contentElement = previewElement?.querySelector?.('.template-scale-content')
  if (!contentElement)
    return 0
  const contentRect = contentElement.getBoundingClientRect()
  return Math.ceil(contentRect.width)
}

const getSitePagePreviewCaptureRect = (previewElement) => {
  const frameRect = previewElement.getBoundingClientRect()
  const contentWidth = getPreviewContentVisualWidth(previewElement)
  return {
    width: Math.min(
      Math.ceil(frameRect.width),
      contentWidth > 0 ? contentWidth : Math.ceil(frameRect.width),
    ),
    height: Math.ceil(frameRect.height),
  }
}

const captureSitePagePreviewWithHtml2Canvas = async (element, rect) => {
  const module = await loadHtml2Canvas()
  const html2canvas = module.default || module
  const canvas = await html2canvas(element, {
    backgroundColor: '#ffffff',
    width: Math.ceil(rect.width),
    height: Math.ceil(rect.height),
    windowWidth: Math.max(globalThis.window?.innerWidth || 0, Math.ceil(rect.width)),
    windowHeight: Math.max(globalThis.window?.innerHeight || 0, Math.ceil(rect.height)),
    scale: 2,
    useCORS: true,
    allowTaint: false,
    logging: false,
    imageTimeout: 1500,
    onclone: (clonedDocument, clonedElement) => {
      sanitizePreviewCloneStylesheets(clonedDocument)
      if (clonedElement)
        sanitizePreviewCloneComputedColors(element, clonedElement)
    },
  })
  return canvas.toDataURL('image/jpeg', 0.94)
}

const captureSitePagePreviewSnapshot = async (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  const element = sitePagePreviewSnapshotRefs.get(docId)
  if (!docId || !element)
    return

  const signature = getSitePagePreviewSnapshotSignature(pageDoc)
  state.sitePagePreviewSnapshots[docId] = {
    status: 'capturing',
    signature,
    dataUrl: getSitePagePreviewSnapshot(pageDoc)?.dataUrl || '',
  }

  try {
    await nextTick()
    if (globalThis.document?.fonts?.ready)
      await globalThis.document.fonts.ready
    await new Promise(resolve => setTimeout(resolve, 250))
    if (!sitePagePreviewSnapshotRefs.has(docId))
      return
    const rect = getSitePagePreviewCaptureRect(element)
    if (!rect.width || !rect.height)
      throw new Error('Preview element has no rendered size.')
    const renderer = 'html2canvas'
    const dataUrl = await captureSitePagePreviewWithHtml2Canvas(element, rect)
    if (signature !== getSitePagePreviewSnapshotSignature(pageDoc))
      return
    state.sitePagePreviewSnapshots[docId] = {
      status: 'ready',
      signature,
      dataUrl,
      renderer,
      capturedAt: Date.now(),
    }
    await uploadSitePagePreviewSnapshot({ pageDoc, dataUrl, signature, renderer })
  }
  catch (error) {
    state.sitePagePreviewSnapshots[docId] = {
      status: 'failed',
      signature,
      dataUrl: '',
      errorMessage: normalizePreviewCaptureError(error),
    }
  }
}

const processSitePagePreviewSnapshotQueue = async () => {
  if (sitePagePreviewSnapshotQueueRunning)
    return
  sitePagePreviewSnapshotQueueRunning = true
  try {
    while (sitePagePreviewSnapshotQueue.length) {
      if (sitePagePreviewSnapshotQueueStopped)
        break
      const pageDoc = sitePagePreviewSnapshotQueue.shift()
      const docId = String(pageDoc?.docId || '').trim()
      if (docId)
        sitePagePreviewSnapshotQueued.delete(docId)
      if (!docId || hasFreshSitePagePreviewImage(pageDoc))
        continue
      const snapshot = getSitePagePreviewSnapshot(pageDoc)
      const signature = getSitePagePreviewSnapshotSignature(pageDoc)
      if (
        snapshot?.signature === signature
        && ['capturing', 'uploading', 'failed'].includes(snapshot.status)
      )
        continue
      await captureSitePagePreviewSnapshot(pageDoc)
    }
  }
  finally {
    sitePagePreviewSnapshotQueueRunning = false
  }
}

const enqueueSitePagePreviewSnapshotCapture = (pageDoc, { front = false } = {}) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId || sitePagePreviewSnapshotQueued.has(docId))
    return

  const signature = getSitePagePreviewSnapshotSignature(pageDoc)
  sitePagePreviewSnapshotQueued.add(docId)
  state.sitePagePreviewSnapshots[docId] = {
    status: 'queued',
    signature,
    dataUrl: getSitePagePreviewSnapshot(pageDoc)?.dataUrl || '',
  }

  if (front)
    sitePagePreviewSnapshotQueue.unshift(pageDoc)
  else
    sitePagePreviewSnapshotQueue.push(pageDoc)
  processSitePagePreviewSnapshotQueue()
}

const scheduleSitePagePreviewSnapshotCapture = (pageDoc) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (
    !docId
    || !SITE_PAGE_PREVIEW_JPEG_ENABLED
    || state.pagePreviewsLoading
    || isSitePagePreviewBlocksPending(pageDoc)
    || !templatePageHasPreview(pageDoc)
    || !sitePreviewThemeReady.value
    || hasFreshSitePagePreviewImage(pageDoc)
  )
    return

  const snapshot = getSitePagePreviewSnapshot(pageDoc)
  const signature = getSitePagePreviewSnapshotSignature(pageDoc)
  if (
    snapshot?.signature === signature
    && (snapshot.status === 'queued' || snapshot.status === 'capturing' || snapshot.status === 'uploading' || snapshot.status === 'failed')
  )
    return

  if (sitePagePreviewSnapshotTimers.has(docId))
    clearTimeout(sitePagePreviewSnapshotTimers.get(docId))

  sitePagePreviewSnapshotTimers.set(docId, setTimeout(() => {
    sitePagePreviewSnapshotTimers.delete(docId)
    enqueueSitePagePreviewSnapshotCapture(pageDoc)
  }, 650))
}

const setSitePagePreviewSnapshotRef = (pageDoc, element) => {
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId)
    return
  if (!element) {
    sitePagePreviewSnapshotRefs.delete(docId)
    return
  }
  observeSitePagePreviewScale(pageDoc, element)
  if (!SITE_PAGE_PREVIEW_JPEG_ENABLED)
    return
  sitePagePreviewSnapshotRefs.set(docId, element)
  scheduleSitePagePreviewSnapshotCapture(pageDoc)
}

const runBackendSitePagePreviewRefresh = async (pageDoc) => {
  if (!SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED)
    return
  const docId = String(pageDoc?.docId || '').trim()
  const orgId = String(edgeGlobal.edgeState.currentOrganization || '').trim()
  if (!docId || !orgId || !props.site || !edgeGlobal.edgeState.devOverride)
    return
  if (sitePagePreviewSnapshotTimers.has(docId)) {
    clearTimeout(sitePagePreviewSnapshotTimers.get(docId))
    sitePagePreviewSnapshotTimers.delete(docId)
  }
  const signature = getSitePagePreviewSnapshotSignature(pageDoc)
  state.sitePagePreviewSnapshots[docId] = {
    status: 'capturing',
    signature,
    dataUrl: '',
    renderer: 'puppeteer',
  }
  try {
    const result = await edgeFirebase.runFunction('cms-renderPagePreviewThumbnail', {
      uid: edgeFirebase.user.uid,
      orgId,
      siteId: props.site,
      pageId: docId,
    })
    const response = result?.data || result || {}
    const isReady = response?.status === 'ready'
    const url = String(response?.url || '').trim()
    const responseField = String(response?.field || 'manualPreviewThumbnail').trim()
    if (isReady && responseField && response?.thumbnail && typeof response.thumbnail === 'object')
      pageDoc[responseField] = response.thumbnail
    state.sitePagePreviewSnapshots[docId] = {
      status: isReady && url ? 'ready' : 'failed',
      signature,
      dataUrl: url,
      renderer: 'puppeteer',
      url,
      capturedAt: Date.now(),
      errorMessage: isReady
        ? (url ? '' : 'Backend capture finished but did not return a preview URL.')
        : `Backend capture returned ${response?.status || 'unknown status'}.`,
    }
  }
  catch (error) {
    state.sitePagePreviewSnapshots[docId] = {
      status: 'failed',
      signature,
      dataUrl: '',
      renderer: 'puppeteer',
      errorMessage: normalizePreviewCaptureError(error),
    }
  }
}

const recaptureSitePagePreviewSnapshot = (pageDoc) => {
  if (!SITE_PAGE_PREVIEW_BACKEND_JPEG_ENABLED)
    return
  const docId = String(pageDoc?.docId || '').trim()
  if (!docId || sitePagePreviewBackendQueued.has(docId) || isSitePagePreviewBackendRefreshPending(pageDoc))
    return
  const signature = getSitePagePreviewSnapshotSignature(pageDoc)
  sitePagePreviewBackendQueued.add(docId)
  state.sitePagePreviewSnapshots[docId] = {
    status: 'capturing',
    signature,
    dataUrl: '',
    renderer: 'puppeteer',
  }
  runBackendSitePagePreviewRefresh(pageDoc)
    .finally(() => {
      sitePagePreviewBackendQueued.delete(docId)
    })
}

const orderedSiteMenus = computed(() => {
  return Object.entries(state.menus || {})
    .map(([name, menu], originalIndex) => ({
      name,
      menu: Array.isArray(menu) ? menu : [],
      originalIndex,
    }))
    .sort((a, b) => {
      const priority = (menuName) => {
        if (menuName === 'Site Root')
          return 0
        if (menuName === 'Not In Menu')
          return 2
        return 1
      }
      return priority(a.name) - priority(b.name) || a.originalIndex - b.originalIndex
    })
})

const displaySiteMenuName = (menuName) => {
  if (menuName === 'Site Root')
    return 'Site Menu'
  return String(menuName || '').trim() || 'Not In Menu'
}

const displaySiteFolderName = (entry, fallbackName = '') => {
  return String(entry?.menuTitle || entry?.folderTitle || entry?.name || fallbackName || '').trim() || String(fallbackName || '').trim() || 'Folder'
}

const displaySitePageName = (entry, pageDoc, docId = '') => {
  return String(entry?.menuTitle || pageDoc?.name || entry?.name || docId || '').trim() || 'Untitled Page'
}

const buildOrderedSitePages = (items, context, seenDocIds) => {
  const orderedPages = []
  for (const [index, entry] of (Array.isArray(items) ? items : []).entries()) {
    if (isExternalLinkEntry(entry))
      continue
    if (typeof entry?.item === 'string') {
      const docId = String(entry.item || '').trim()
      if (!docId || seenDocIds.has(docId))
        continue
      seenDocIds.add(docId)
      const pageDoc = pages.value?.[docId] || {}
      orderedPages.push({
        docId,
        ...pageDoc,
        name: displaySitePageName(entry, pageDoc, docId),
        menuPath: context.path.join(' / '),
        menuEntry: { ...entry, menuName: context.menuName, index },
        lastUpdated: pageDoc?.last_updated || pageDoc?.doc_created_at || 0,
        description: String(pageDoc?.metaDescription || '').trim(),
      })
      continue
    }

    if (!entry?.item || typeof entry.item !== 'object')
      continue

    const folderSlug = Object.keys(entry.item || {})[0]
    if (!folderSlug)
      continue

    orderedPages.push(...buildOrderedSitePages(
      entry.item[folderSlug],
      {
        menuName: folderSlug,
        path: [...context.path, displaySiteFolderName(entry, folderSlug)],
      },
      seenDocIds,
    ))
  }
  return orderedPages
}

const sitePageGridItems = computed(() => {
  const seenDocIds = new Set()
  const orderedPages = []

  for (const { name, menu } of orderedSiteMenus.value) {
    orderedPages.push(...buildOrderedSitePages(menu, {
      menuName: name,
      path: [displaySiteMenuName(name)],
    }, seenDocIds))
  }

  for (const [docId, pageDoc] of Object.entries(pages.value || {})) {
    const normalizedDocId = String(docId || '').trim()
    if (!normalizedDocId || seenDocIds.has(normalizedDocId))
      continue
    seenDocIds.add(normalizedDocId)
    orderedPages.push({
      docId: normalizedDocId,
      ...pageDoc,
      name: displaySitePageName({}, pageDoc, normalizedDocId),
      menuPath: 'Orphaned',
      isOrphaned: true,
      menuEntry: {
        name: pageDoc?.name || normalizedDocId,
        item: normalizedDocId,
        menuName: 'Not In Menu',
        index: -1,
      },
      lastUpdated: pageDoc?.last_updated || pageDoc?.doc_created_at || 0,
      description: String(pageDoc?.metaDescription || '').trim(),
    })
  }

  return orderedPages
})

const openSitePage = (docId) => {
  const nextDocId = String(docId || '').trim()
  if (!nextDocId)
    return
  router.push(`${pageRouteBase.value}/${nextDocId}`)
}

const openSitePageSettings = (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId || edgeGlobal.edgeState.cmsPageWithUnsavedChanges === docId)
    return
  pageMenuRef.value?.openPageSettings?.(item.menuEntry)
}

const openSitePageVersions = (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  router.push({
    path: `${pageRouteBase.value}/${docId}`,
    query: { history: '1' },
  })
}

const openSitePageRename = (item) => {
  if (!item?.menuEntry)
    return
  pageMenuRef.value?.openRenamePageDialog?.(item.menuEntry)
}

const openSitePageDelete = (item) => {
  if (!item)
    return
  if (item.isOrphaned) {
    openDeleteOrphanSitePage(item)
    return
  }
  if (!item?.menuEntry)
    return
  pageMenuRef.value?.openDeletePageDialog?.(item.menuEntry)
}

const exportSitePage = (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  pageMenuRef.value?.exportPage?.(docId)
}

const publishSitePage = async (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  await pageMenuRef.value?.publishPage?.(docId)
}

const unPublishSitePage = (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  pageMenuRef.value?.unPublishPage?.(docId)
}

const discardSitePageChanges = (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  pageMenuRef.value?.discardPageChanges?.(docId)
}

const getSitePageLiveUrl = (item) => {
  if (!item?.menuEntry)
    return ''
  return pageMenuRef.value?.buildLivePageUrl?.(item.menuEntry.menuName, item.menuEntry) || ''
}

const getSitePageDraftUrl = item => pageMenuRef.value?.buildDraftPageUrl?.(item.menuEntry?.menuName, item.menuEntry || { item: item.docId }) || ''
const getSitePageStatusPreviewUrl = item => isPublishedPageDiff(item.docId) ? getSitePageDraftUrl(item) : getSitePageLiveUrl(item)

const isSitePagePublished = item => !!pageMenuRef.value?.isPublishedPage?.(item?.docId)
const isSitePageRenameDisabled = item => !!pageMenuRef.value?.isRenameDisabled?.(item?.menuEntry)
const isSitePageDeleteDisabled = (item) => {
  if (item?.isOrphaned)
    return edgeGlobal.edgeState.cmsPageWithUnsavedChanges === item?.docId
  return !!pageMenuRef.value?.isDeleteDisabled?.(item?.menuEntry)
}

const getSitePageMenuBadgeClass = (item) => {
  if (item?.isOrphaned) {
    return 'rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300'
  }
  return 'rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 dark:border-slate-700 dark:bg-slate-800'
}

const getSitePageMenuLabel = item => (item?.isOrphaned ? 'Orphaned' : String(item?.menuPath || '').trim() || 'Site Menu')

const openDeleteOrphanSitePage = (item) => {
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  if (edgeGlobal.edgeState.cmsPageWithUnsavedChanges === docId)
    return
  state.orphanDeleteTarget = {
    docId,
    name: String(item?.name || docId).trim() || docId,
  }
  state.orphanDeleteDialogOpen = true
}

const closeDeleteOrphanSitePageDialog = () => {
  state.orphanDeleteDialogOpen = false
  state.orphanDeleteTarget = null
}

const confirmDeleteOrphanSitePage = async () => {
  const docId = String(state.orphanDeleteTarget?.docId || '').trim()
  if (!docId) {
    closeDeleteOrphanSitePageDialog()
    return
  }
  try {
    if (props.page === docId)
      router.replace(pageRouteBase.value)
    await edgeFirebase.removeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`, docId)
    await edgeFirebase.removeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/published`, docId)
  }
  catch (error) {
    console.error('Failed to delete orphaned page', error)
  }
  finally {
    closeDeleteOrphanSitePageDialog()
  }
}

const _templatePageItems = computed(() => {
  return Object.entries(pages.value || {})
    .map(([docId, doc]) => ({
      docId,
      ...(doc || {}),
      name: doc?.name || 'Untitled Template',
      tags: Array.isArray(doc?.tags) ? doc.tags : [],
      allowedThemes: Array.isArray(doc?.allowedThemes) ? doc.allowedThemes : [],
      description: doc?.metaDescription || '',
      lastUpdated: doc?.last_updated || doc?.doc_created_at || 0,
    }))
    .sort((left, right) => (right.lastUpdated || 0) - (left.lastUpdated || 0))
})

const getTemplatePageAllowedThemes = item => (Array.isArray(item?.allowedThemes) ? item.allowedThemes : [])
const getTemplatePageDescription = item => String(item?.description || item?.metaDescription || '').trim()
const getTemplatePageName = item => String(item?.name || 'Untitled Template').trim() || 'Untitled Template'
const getTemplatePageLastUpdated = item => item?.lastUpdated || item?.last_updated || item?.doc_created_at || 0

const formatTemplatePageDate = (value) => {
  if (!value)
    return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime()))
    return ''
  return date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
}

const openTemplatePage = (docId) => {
  const nextDocId = String(docId || '').trim()
  if (!nextDocId)
    return
  router.push(`/app/dashboard/templates/${nextDocId}`)
}

const openNewTemplatePage = () => {
  router.push('/app/dashboard/templates/new')
}

const INVALID_PAGE_IMPORT_MESSAGE = 'Invalid file. Please import a valid page file.'
const pageImportCollectionPath = computed(() => `${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`)

const readTextFile = file => new Promise((resolve, reject) => {
  if (typeof FileReader === 'undefined') {
    reject(new Error('File import is only available in the browser.'))
    return
  }
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result || ''))
  reader.onerror = () => reject(new Error('Could not read the selected file.'))
  reader.readAsText(file)
})

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)

const normalizeImportedPageDoc = (payload, fallbackDocId = '') => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw new Error(INVALID_PAGE_IMPORT_MESSAGE)

  if (payload.document && typeof payload.document === 'object' && !Array.isArray(payload.document)) {
    const normalized = { ...payload.document }
    if (!normalized.docId && payload.docId)
      normalized.docId = payload.docId
    if (!normalized.docId && fallbackDocId)
      normalized.docId = fallbackDocId
    return normalized
  }

  const normalized = { ...payload }
  if (!normalized.docId && fallbackDocId)
    normalized.docId = fallbackDocId
  return normalized
}

const cloneSchemaValue = (value) => {
  if (isPlainObject(value) || Array.isArray(value))
    return edgeGlobal.dupObject(value)
  return value
}

const getDocDefaultsFromSchema = (schema = {}) => {
  const defaults = {}
  for (const [key, schemaEntry] of Object.entries(schema || {})) {
    const hasValueProp = isPlainObject(schemaEntry) && Object.prototype.hasOwnProperty.call(schemaEntry, 'value')
    const baseValue = hasValueProp ? schemaEntry.value : schemaEntry
    defaults[key] = cloneSchemaValue(baseValue)
  }
  return defaults
}

const getPageDocDefaults = () => getDocDefaultsFromSchema(state.newDocs?.pages || {})

const isBlankString = value => String(value || '').trim() === ''

const applyImportedPageSeoDefaults = (doc) => {
  if (!isPlainObject(doc))
    return doc

  if (isBlankString(doc.structuredData))
    doc.structuredData = buildPageStructuredData()

  if (doc.post && isBlankString(doc.postStructuredData))
    doc.postStructuredData = doc.structuredData || buildPageStructuredData()

  return doc
}

const validateImportedPageDoc = (doc) => {
  if (!isPlainObject(doc))
    throw new Error(INVALID_PAGE_IMPORT_MESSAGE)

  const requiredKeys = Object.keys(state.newDocs?.pages || {})
  const missing = requiredKeys.filter(key => !Object.prototype.hasOwnProperty.call(doc, key))
  if (missing.length)
    throw new Error(INVALID_PAGE_IMPORT_MESSAGE)

  return doc
}

const normalizeMenusForImport = (menus) => {
  const normalized = isPlainObject(menus) ? edgeGlobal.dupObject(menus) : {}
  if (!Array.isArray(normalized['Site Root']))
    normalized['Site Root'] = []
  if (!Array.isArray(normalized['Not In Menu']))
    normalized['Not In Menu'] = []
  return normalized
}

const walkMenuEntries = (items, callback) => {
  if (!Array.isArray(items))
    return
  for (const entry of items) {
    if (!entry || typeof entry !== 'object')
      continue
    callback(entry)
    if (isPlainObject(entry.item)) {
      for (const nested of Object.values(entry.item)) {
        if (Array.isArray(nested))
          walkMenuEntries(nested, callback)
      }
    }
  }
}

const menuIncludesDocId = (menus, docId) => {
  let found = false
  const checkEntry = (entry) => {
    if (found)
      return
    if (typeof entry?.item === 'string' && entry.item === docId)
      found = true
  }
  for (const menuItems of Object.values(menus || {})) {
    walkMenuEntries(menuItems, checkEntry)
    if (found)
      return true
  }
  return false
}

const collectMenuPageNames = (menus) => {
  const names = new Set()
  const collectEntry = (entry) => {
    if (typeof entry?.item !== 'string')
      return
    const name = String(entry?.name || '').trim()
    if (name)
      names.add(name)
  }
  for (const menuItems of Object.values(menus || {}))
    walkMenuEntries(menuItems, collectEntry)
  return names
}

const slugifyMenuPageName = (value) => {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '') || 'page'
}

const makeUniqueMenuPageName = (value, existingNames = new Set()) => {
  const base = slugifyMenuPageName(value)
  let candidate = base
  let suffix = 2
  while (existingNames.has(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }
  return candidate
}

const addImportedPageToSiteMenu = (docId, pageName = '') => {
  if (isTemplateSite.value)
    return

  const nextDocId = String(docId || '').trim()
  if (!nextDocId)
    return

  const menus = normalizeMenusForImport(siteData.value?.menus || state.menus)
  if (menuIncludesDocId(menus, nextDocId)) {
    state.menus = menus
    return
  }

  const existingNames = collectMenuPageNames(menus)
  const menuName = makeUniqueMenuPageName(pageName || nextDocId, existingNames)
  const menuTitle = String(pageName || '').trim() || titleFromSlug(menuName)
  menus['Site Root'].push({ name: menuName, menuTitle, item: nextDocId })
  state.menus = menus
}

const makeRandomPageDocId = (docsMap = {}) => {
  let nextDocId = String(edgeGlobal.generateShortId() || '').trim()
  while (!nextDocId || docsMap[nextDocId])
    nextDocId = String(edgeGlobal.generateShortId() || '').trim()
  return nextDocId
}

const makeImportedPageNameForNew = (baseName, docsMap = {}) => {
  const normalizedBase = String(baseName || '').trim() || 'page'
  const existingNames = new Set(
    Object.values(docsMap || {})
      .map(doc => String(doc?.name || '').trim().toLowerCase())
      .filter(Boolean),
  )

  let suffix = 1
  let candidate = `${normalizedBase}-${suffix}`
  while (existingNames.has(candidate.toLowerCase())) {
    suffix += 1
    candidate = `${normalizedBase}-${suffix}`
  }
  return candidate
}

const requestPageImportDocId = (initialValue = '') => {
  state.importPageDocIdValue = String(initialValue || '')
  state.importPageDocIdDialogOpen = true
  return new Promise((resolve) => {
    pageImportDocIdResolver.value = resolve
  })
}

const resolvePageImportDocId = (value = '') => {
  const resolver = pageImportDocIdResolver.value
  pageImportDocIdResolver.value = null
  state.importPageDocIdDialogOpen = false
  if (resolver)
    resolver(String(value || '').trim())
}

const requestPageImportConflict = (docId) => {
  state.importPageConflictDocId = String(docId || '')
  state.importPageConflictDialogOpen = true
  return new Promise((resolve) => {
    pageImportConflictResolver.value = resolve
  })
}

const resolvePageImportConflict = (action = 'cancel') => {
  const resolver = pageImportConflictResolver.value
  pageImportConflictResolver.value = null
  state.importPageConflictDialogOpen = false
  if (resolver)
    resolver(action)
}

const getImportDocId = async (incomingDoc, fallbackDocId = '') => {
  let nextDocId = String(incomingDoc?.docId || '').trim()
  if (!nextDocId)
    nextDocId = await requestPageImportDocId(fallbackDocId)
  if (!nextDocId)
    throw new Error('Import canceled. A docId is required.')
  if (nextDocId.includes('/'))
    throw new Error('docId cannot include "/".')
  return nextDocId
}

const openImportErrorDialog = (message) => {
  state.importPageErrorMessage = String(message || 'Failed to import page.')
  state.importPageErrorDialogOpen = true
}

const triggerPageImport = () => {
  pageImportInputRef.value?.click()
}

const importSinglePageFile = async (file, existingPages = {}, fallbackDocId = '') => {
  const fileText = await readTextFile(file)
  const parsed = JSON.parse(fileText)
  const importedDoc = applyImportedPageSeoDefaults(validateImportedPageDoc(normalizeImportedPageDoc(parsed, fallbackDocId)))
  const incomingDocId = await getImportDocId(importedDoc, fallbackDocId)
  let targetDocId = incomingDocId
  let importDecision = 'create'

  if (existingPages[targetDocId]) {
    const decision = await requestPageImportConflict(targetDocId)
    if (decision === 'cancel')
      return
    if (decision === 'new') {
      targetDocId = makeRandomPageDocId(existingPages)
      importedDoc.name = makeImportedPageNameForNew(importedDoc.name || incomingDocId, existingPages)
      importDecision = 'new'
    }
    else {
      importDecision = 'overwrite'
    }
  }

  const payload = { ...getPageDocDefaults(), ...importedDoc, docId: targetDocId }
  await edgeFirebase.storeDoc(pageImportCollectionPath.value, payload, targetDocId)
  existingPages[targetDocId] = payload
  addImportedPageToSiteMenu(targetDocId, payload.name)

  if (importDecision === 'overwrite')
    edgeFirebase?.toast?.success?.(`Overwrote page "${targetDocId}".`)
  else if (importDecision === 'new')
    edgeFirebase?.toast?.success?.(`Imported page as new "${targetDocId}".`)
  else
    edgeFirebase?.toast?.success?.(`Imported page "${targetDocId}".`)
}

const handlePageImport = async (event) => {
  const input = event?.target
  const files = Array.from(input?.files || [])
  if (!files.length)
    return

  state.importingPages = true
  const existingPages = { ...(pages.value || {}) }
  try {
    if (!edgeFirebase.data?.[pageImportCollectionPath.value])
      await edgeFirebase.startSnapshot(pageImportCollectionPath.value)

    for (const file of files) {
      try {
        await importSinglePageFile(file, existingPages, '')
      }
      catch (error) {
        console.error('Failed to import page file', error)
        const message = error?.message || 'Failed to import page file.'
        if (/^Import canceled\./i.test(message))
          continue
        if (error instanceof SyntaxError || message === INVALID_PAGE_IMPORT_MESSAGE)
          openImportErrorDialog(INVALID_PAGE_IMPORT_MESSAGE)
        else
          openImportErrorDialog(message)
      }
    }
  }
  finally {
    state.importingPages = false
    if (input)
      input.value = ''
  }
}

const _formatTimestamp = (input) => {
  if (!input)
    return 'Not yet saved'
  try {
    return new Date(input).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
  }
  catch {
    return 'Not yet saved'
  }
}

const isPublishedPageDiff = (pageId) => {
  const publishedPage = publishedPages.value?.[pageId]
  // Publishing stores the prepared post-type page; compare the draft in the same form.
  const rawDraftPage = pages.value?.[pageId]
  const { draft: draftPage, invalid } = preparePostTypePageForEditor(rawDraftPage, pageId)
  if (invalid)
    return true
  if (!publishedPage && draftPage) {
    return true
  }
  if (publishedPage && !draftPage) {
    return true
  }
  if (publishedPage && draftPage) {
    return !areEqualNormalized(
      {
        content: publishedPage.content,
        postContent: publishedPage.postContent,
        structure: publishedPage.structure,
        postStructure: publishedPage.postStructure,
        metaTitle: publishedPage.metaTitle,
        metaDescription: publishedPage.metaDescription,
        structuredData: publishedPage.structuredData,
        postMetaTitle: publishedPage.postMetaTitle,
        postMetaDescription: publishedPage.postMetaDescription,
        postStructuredData: publishedPage.postStructuredData,
      },
      {
        content: draftPage.content,
        postContent: draftPage.postContent,
        structure: draftPage.structure,
        postStructure: draftPage.postStructure,
        metaTitle: draftPage.metaTitle,
        metaDescription: draftPage.metaDescription,
        structuredData: draftPage.structuredData,
        postMetaTitle: draftPage.postMetaTitle,
        postMetaDescription: draftPage.postMetaDescription,
        postStructuredData: draftPage.postStructuredData,
      },
    )
  }
  return false
}

const _pageStatusLabel = pageId => (isPublishedPageDiff(pageId) ? 'Draft' : 'Published')
const isEditingPage = computed(() => Boolean(props.page))
const showSplitView = computed(() => !isEditingPage.value && (isTemplateSite.value || (canViewPagesTab.value && state.viewMode === 'pages')))
watch(() => route.query.postType, value => { if (value && canViewPostsTab.value) state.viewMode = 'custom' }, { immediate: true })
const isEditingPost = computed(() => canViewPostsTab.value && state.viewMode === 'posts' && Boolean(state.selectedPostId))

const ensureValidViewMode = () => {
  let nextMode = state.viewMode
  if (nextMode === 'pages' && !canViewPagesTab.value)
    nextMode = defaultViewMode.value
  if (nextMode === 'posts' && !isEditingPost.value)
    nextMode = defaultViewMode.value
  if (nextMode === 'custom' && (!canViewPostsTab.value || (!route.query.postType && !customPostTypes.value.length)))
    nextMode = defaultViewMode.value
  if (nextMode === 'submissions' && !canViewInboxTab.value)
    nextMode = defaultViewMode.value
  if (nextMode === 'analytics' && !canViewAnalyticsTab.value)
    nextMode = defaultViewMode.value
  if (nextMode === 'restricted' && !canViewRestrictedTab.value)
    nextMode = defaultViewMode.value
  if (nextMode === 'media' && !canViewMediaTab.value)
    nextMode = defaultViewMode.value

  if (state.viewMode !== nextMode)
    state.viewMode = nextMode

  if (state.viewMode !== 'posts') {
    state.selectedPostId = ''
  }
  if (state.viewMode !== 'submissions') {
    state.selectedSubmissionId = ''
  }
  if (props.page && state.viewMode !== 'pages') {
    router.replace(pageRouteBase.value)
  }
}

const setViewMode = async (mode) => {
  if (mode === 'pages' && !canViewPagesTab.value)
    return
  if (mode === 'submissions' && !canViewInboxTab.value)
    return
  if (mode === 'analytics' && !canViewAnalyticsTab.value)
    return
  if (mode === 'restricted' && !canViewRestrictedTab.value)
    return
  if (mode === 'media' && !canViewMediaTab.value)
    return
  if (route.query.postType) {
    const query = { ...route.query }; delete query.postType
    const failure = await router.push({ path: pageRouteBase.value, query })
    if (failure) return
  }
  if (state.viewMode === mode)
    return
  state.viewMode = mode
  state.selectedPostId = ''
  if (mode !== 'submissions')
    state.selectedSubmissionId = ''
  if (props.page)
    router.replace(pageRouteBase.value)
}

const handlePostSelect = (postId) => {
  if (!postId)
    return
  if (!canViewPostsTab.value)
    return
  state.selectedPostId = postId
  state.viewMode = 'posts'
  if (props.page)
    router.replace(pageRouteBase.value)
}

const handleRestrictedUsageTarget = (item) => {
  const targetType = String(item?.targetType || '').trim()
  const docId = String(item?.docId || '').trim()
  if (!docId)
    return
  if (targetType === 'post') {
    handlePostSelect(docId)
    return
  }
  openSitePage(docId)
}

const openRestrictedMemberFromQuery = () => {
  const tab = String(route.query?.tab || '').trim()
  if (tab !== 'members')
    return
  if (!canViewRestrictedTab.value)
    return
  state.viewMode = 'restricted'
}

const clearPostSelection = () => {
  state.selectedPostId = ''
  if (route.query.postType && selectedCustomPostType.value && canViewPostsTab.value)
    state.viewMode = 'custom'
  ensureValidViewMode()
}

watch(() => state.importPageDocIdDialogOpen, (open) => {
  if (!open && pageImportDocIdResolver.value) {
    const resolver = pageImportDocIdResolver.value
    pageImportDocIdResolver.value = null
    resolver('')
  }
})

watch(() => state.importPageConflictDialogOpen, (open) => {
  if (!open && pageImportConflictResolver.value) {
    const resolver = pageImportConflictResolver.value
    pageImportConflictResolver.value = null
    resolver('cancel')
  }
})

watch (() => siteData.value, () => {
  if (isTemplateSite.value)
    return
  if (siteData.value?.menus) {
    console.log('Loading menus from site data')
    state.saving = true
    state.menus = JSON.parse(JSON.stringify(siteData.value.menus))
    state.saving = false
  }
}, { immediate: true, deep: true })

const buildTemplateMenus = (pagesCollection) => {
  const items = Object.entries(pagesCollection || {})
    .map(([id, doc]) => ({
      name: doc?.name || 'Untitled Page',
      item: id,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    'Site Root': items,
  }
}

watch(pages, (pagesCollection) => {
  if (!isTemplateSite.value)
    return
  const nextMenu = buildTemplateMenus(pagesCollection)
  if (areEqualNormalized(state.menus, nextMenu))
    return
  state.menus = nextMenu
}, { immediate: true, deep: true })

watch(() => props.page, (next) => {
  if (next) {
    state.selectedPostId = ''
    if (canViewPagesTab.value) {
      state.viewMode = 'pages'
    }
    else {
      state.viewMode = defaultViewMode.value
      if (props.page)
        router.replace(pageRouteBase.value)
    }
    return
  }
  if (state.selectedPostId && canViewPostsTab.value) {
    state.viewMode = 'posts'
    return
  }
  ensureValidViewMode()
})

watch([cmsTabAccess, customPostTypes], () => {
  ensureValidViewMode()
}, { immediate: true, deep: true })

watch(canViewAnalyticsTab, () => {
  ensureValidViewMode()
}, { immediate: true })

watch(canEditSiteSettings, (allowed) => {
  if (!allowed && state.siteSettings) {
    state.siteSettings = false
  }
}, { immediate: true })

watch(canManageRestrictedContent, () => {
  ensureValidViewMode()
}, { immediate: true })

watch(
  () => [route.query?.tab, route.query?.userId, route.query?.audienceUserId, canViewRestrictedTab.value],
  () => {
    openRestrictedMemberFromQuery()
  },
  { immediate: true },
)

watch([activeInboxFolderKey, () => state.submissionFilter], () => {
  state.submissionOpen = false
  state.selectedSubmissionId = ''
})
watch([organizationId, () => props.site], () => {
  state.submissionOpen = false
  state.selectedSubmissionId = ''
  state.submissionBucket = ''
})

watch(() => state.menus, async (newVal) => {
  if (areEqualNormalized(siteData.value.menus, newVal)) {
    return
  }
  if (!state.mounted) {
    return
  }
  if (state.saving) {
    return
  }
  state.saving = true
  try {
    // todo loop through menus and if any item is a blank string use the name {name:'blah', item: ''} and used edgeFirebase to add that page and wait for complete and put docId as value of item
    const newPage = JSON.parse(JSON.stringify(pageInit))
    for (const [menuName, items] of Object.entries(newVal)) {
      for (const [index, item] of items.entries()) {
        if (isExternalLinkEntry(item))
          continue
        if (typeof item.item === 'string') {
          if (item.item === '') {
            newPage.name = item.name
            const result = await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`, newPage)
            assertCmsActionSucceeded(result, 'Unable to create the page.')
            const docId = result?.meta?.docId
            if (!docId)
              throw new Error('The new page did not return a document ID.')
            item.item = docId
          }
        }
        if (item.item && typeof item.item === 'object' && !isExternalLinkEntry(item)) {
          for (const [_subMenuName, subItems] of Object.entries(item.item)) {
            for (const subItem of subItems) {
              if (isExternalLinkEntry(subItem))
                continue
              if (typeof subItem.item === 'string') {
                if (subItem.item === '') {
                  newPage.name = subItem.name
                  const result = await edgeFirebase.storeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`, newPage)
                  assertCmsActionSucceeded(result, 'Unable to create the page.')
                  const docId = result?.meta?.docId
                  if (!docId)
                    throw new Error('The new page did not return a document ID.')
                  subItem.item = docId
                }
              }
            }
          }
          if (Object.keys(item.item).length === 0) {
            state.menus[menuName].splice(index, 1)
          }
        }
      }
    }
    if (!isTemplateSite.value) {
      const result = await edgeFirebase.changeDoc(`${edgeGlobal.edgeState.organizationDocPath}/sites`, props.site, { menus: state.menus })
      assertCmsActionSucceeded(result, 'Unable to save menu changes.')
    }
  }
  catch {
    edgeFirebase?.toast?.error?.('Unable to save menu changes right now.')
  }
  finally {
    state.saving = false
  }
}, { deep: true })

const formErrors = (error) => {
  console.log('Form errors:', error)
  console.log(Object.values(error))
  if (Object.values(error).length > 0) {
    console.log('Form errors found')
    state.hasError = true
    console.log(state.hasError)
  }
  state.hasError = false
}

const onSubmit = () => {
  if (!state.hasError) {
    state.siteSettings = false
  }
}

const _isAllPagesPublished = computed(() => {
  const pagesData = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`] || {}
  const publishedData = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/published`] || {}
  return Object.keys(pagesData).length === Object.keys(publishedData).length
})

const isSiteSettingPublished = computed(() => {
  const publishedSite = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/published-site-settings`]?.[props.site]
  return !!publishedSite
})

onBeforeUnmount(() => {
  clearInterval(headerDomainPollTimer)
  headerDomainRequest++
  if (publishedSitePreviewCopyTimer)
    clearTimeout(publishedSitePreviewCopyTimer)
  sitePagePreviewVisibilityObservers.forEach(observer => observer.disconnect())
  sitePagePreviewVisibilityObservers.clear()
  sitePagePreviewSnapshotQueueStopped = true
  sitePagePreviewSnapshotTimers.forEach(timer => clearTimeout(timer))
  sitePagePreviewSnapshotTimers.clear()
  sitePagePreviewSnapshotQueue.splice(0, sitePagePreviewSnapshotQueue.length)
  sitePagePreviewSnapshotQueued.clear()
  sitePagePreviewBackendQueued.clear()
  sitePagePreviewSnapshotRefs.clear()
  sitePagePreviewSnapshotUploads.clear()
  sitePagePreviewScaleObservers.forEach(observer => observer.disconnect())
  sitePagePreviewScaleObservers.clear()
})

const isAnyPagesDiff = computed(() => {
  const pagesData = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/pages`] || {}
  const publishedData = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/published`] || {}
  for (const [pageId, rawPageData] of Object.entries(pagesData)) {
    const publishedPage = publishedData?.[pageId]
    if (!publishedPage) {
      return true
    }
    // Publishing stores the prepared post-type page; compare the draft in the same form.
    const { draft: pageData, invalid } = preparePostTypePageForEditor(rawPageData, pageId)
    if (invalid)
      return true
    if (!areEqualNormalized(
      {
        content: pageData.content,
        postContent: pageData.postContent,
        structure: pageData.structure,
        postStructure: pageData.postStructure,
        metaTitle: pageData.metaTitle,
        metaDescription: pageData.metaDescription,
        structuredData: pageData.structuredData,
        postMetaTitle: pageData.postMetaTitle,
        postMetaDescription: pageData.postMetaDescription,
        postStructuredData: pageData.postStructuredData,
      },
      {
        content: publishedPage.content,
        postContent: publishedPage.postContent,
        structure: publishedPage.structure,
        postStructure: publishedPage.postStructure,
        metaTitle: publishedPage.metaTitle,
        metaDescription: publishedPage.metaDescription,
        structuredData: publishedPage.structuredData,
        postMetaTitle: publishedPage.postMetaTitle,
        postMetaDescription: publishedPage.postMetaDescription,
        postStructuredData: publishedPage.postStructuredData,
      },
    )) {
      return true
    }
  }
  return false
})

const isAnyPagesPublished = computed(() => {
  const publishedData = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${props.site}/published`] || {}
  return Object.keys(publishedData).length > 0
})

const normalizeRestrictedPageRuleAssignments = (value = {}) => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return {}
  return Object.entries(value).reduce((acc, [key, ruleId]) => {
    const normalizedKey = String(key || '').trim()
    const normalizedRuleId = String(ruleId || '').trim()
    if (normalizedKey && normalizedRuleId)
      acc[normalizedKey] = normalizedRuleId
    return acc
  }, {})
}

const getPageRestrictionAssignmentKey = (pageId, isDetail = false) => {
  const normalizedPageId = String(pageId || '').trim()
  if (!normalizedPageId)
    return ''
  return isDetail ? `${normalizedPageId}-details` : normalizedPageId
}

const persistSitePageRuleAssignments = async (_pageId, _restrictionRuleId = '', _postRestrictionRuleId = '') => {

}

const pageSettingsUpdated = async (pageData) => {
  const pageId = String(pageData?.pageId || '').trim()
  state.updating = true
  try {
    if (pageId) {
      await persistSitePageRuleAssignments(
        pageId,
        pageData?.restrictionRuleId,
        pageData?.postRestrictionRuleId,
      )
    }
    await nextTick()
  }
  finally {
    state.updating = false
  }
}

const getNextVersion = (value) => {
  const numericVersion = Number(value)
  if (!Number.isFinite(numericVersion))
    return 1
  return Math.max(0, Math.trunc(numericVersion)) + 1
}

const siteSettingsWorkingDocUpdates = (workingDoc) => {
  if (!workingDoc || typeof workingDoc !== 'object')
    return
  const nextVersion = getNextVersion(siteData.value?.version)
  if (state.siteSettingsWorkingDoc.version !== nextVersion)
    state.siteSettingsWorkingDoc.version = nextVersion
}
</script>

<template>
  <div
    v-if="edgeGlobal.edgeState.organizationDocPath && canRenderSiteRoute"
    :class="props.page && !isTemplateSite ? 'flex min-h-0 flex-1 flex-col' : ''"
  >
    <edge-editor
      v-if="!props.page && props.site === 'new' && canCreateSite"
      collection="sites"
      :save-handler="saveSiteSettingsDocument"
      :doc-id="props.site"
      :schema="schemas.sites"
      :new-doc-schema="state.newDocs.sites"
      class="w-full mx-auto flex-1 bg-transparent flex flex-col border-none shadow-none"
      :show-footer="false"
      @saved="handleNewSiteSaved"
    >
      <template #header-start="slotProps">
        <FilePenLine class="mr-2" />
        {{ slotProps.title }}
      </template>
      <template #header-end="slotProps">
        <edge-shad-button
          v-if="!slotProps.unsavedChanges"
          to="/app/dashboard/sites"
          class="bg-red-700 uppercase h-8 hover:bg-slate-400 w-20"
        >
          Close
        </edge-shad-button>
        <edge-shad-button
          v-else
          to="/app/dashboard/sites"
          class="bg-red-700 uppercase h-8 hover:bg-slate-400 w-20"
        >
          Cancel
        </edge-shad-button>
        <edge-shad-button
          type="submit"
          class="bg-slate-500 uppercase h-8 hover:bg-slate-400 w-20"
        >
          Save
        </edge-shad-button>
      </template>
      <template #main="slotProps">
        <div class="flex-col flex gap-4 mt-4">
          <edge-shad-input
            v-model="slotProps.workingDoc.name"
            name="name"
            label="Name"
            placeholder="Enter name"
            class="w-full"
          />
          <edge-shad-tags
            :model-value="slotProps.workingDoc.domains"
            @update:model-value="domains => setSiteDomains(slotProps.workingDoc, domains)"
            name="domains"
            label="Domains"
            placeholder="example.com (www is managed automatically)"
            class="w-full"
          />
          <edge-shad-select-tags
            v-if="isAdmin"
            :model-value="Array.isArray(slotProps.workingDoc.allowedThemes) ? slotProps.workingDoc.allowedThemes : []"
            name="allowedThemes"
            label="Allowed Themes"
            placeholder="Select allowed themes"
            class="w-full"
            :items="themeOptions"
            item-title="label"
            item-value="value"
            @update:model-value="(value) => {
              const normalized = Array.isArray(value) ? value : []
              slotProps.workingDoc.allowedThemes = normalized
              if (normalized.length && !normalized.includes(slotProps.workingDoc.theme)) {
                slotProps.workingDoc.theme = normalized[0] || ''
              }
            }"
          />
          <edge-shad-select
            :model-value="slotProps.workingDoc.theme || ''"
            name="theme"
            label="Theme"
            placeholder="Select a theme"
            class="w-full"
            :items="themeItemsForAllowed(isAdmin ? slotProps.workingDoc.allowedThemes : themeOptions.map(option => option.value), slotProps.workingDoc.theme)"
            item-title="label"
            item-value="value"
            @update:model-value="value => (slotProps.workingDoc.theme = value || '')"
          />
          <edge-shad-select-tags
            v-if="!cmsMultiOrg && userOptions.length > 0"
            :model-value="getSiteUsersModel(slotProps.workingDoc)"
            :disabled="shouldForceCurrentUserForNewSite || !edgeGlobal.isAdminGlobal(edgeFirebase).value"
            :items="userOptions"
            name="users"
            label="Users"
            item-title="label"
            item-value="value"
            placeholder="Select users"
            class="w-full"
            :multiple="true"
            :allow-additions="false"
            @update:model-value="value => updateSiteUsersModel(slotProps.workingDoc, value)"
          />
          <div class="rounded-lg border border-dashed border-slate-300 p-4 dark:border-slate-700">
            <div class="flex items-start justify-between gap-3">
              <div>
                <div class="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  AI (optional)
                </div>
                <p class="text-xs text-slate-600 dark:text-slate-300">
                  Include user data and instructions for the first AI-generated version of the site.
                </p>
              </div>
            </div>
            <div class="space-y-3">
              <edge-shad-select
                v-if="!cmsMultiOrg"
                :model-value="slotProps.workingDoc.aiAgentUserId || ''"
                name="aiAgentUserId"
                label="User Data for AI to use to build initial site"
                placeholder="- select one -"
                class="w-full"
                :items="aiUserOptions"
                item-title="label"
                item-value="value"
                @update:model-value="value => (slotProps.workingDoc.aiAgentUserId = value || '')"
              />
              <edge-shad-textarea
                v-model="slotProps.workingDoc.aiInstructions"
                name="aiInstructions"
                label="Additional AI instructions"
                placeholder="Share any goals, tone, or details the AI should prioritize"
                class="w-full"
              />
            </div>
          </div>
        </div>
      </template>
    </edge-editor>
    <div v-else-if="!props.page && props.site === 'new' && !canCreateSite" class="p-6 text-sm text-red-600">
      Only organization admins can create sites.
    </div>
    <edge-dashboard
      v-else-if="!props.page && isTemplateSite"
      :filter="state.templatePageFilter"
      :filter-fields="templatePageSearchFields"
      collection="sites/templates/pages"
      sort-field="last_updated"
      sort-direction="desc"
      class="pt-0 flex-1"
    >
      <template #header-start="slotProps">
        <component :is="slotProps.icon" class="mr-2" />
        Page Templates
      </template>
      <template #header-center>
        <edge-shad-form class="w-full">
          <div class="w-full px-4 md:px-6 flex flex-col gap-2 md:flex-row md:items-center">
            <div class="md:flex-1 md:min-w-0">
              <edge-shad-select
                v-model="edgeGlobal.edgeState.blockEditorTheme"
                name="templatePreviewTheme"
                :items="themeOptions.map(option => ({ name: option.value, title: option.label }))"
                placeholder="Preview theme"
                class="w-full"
              />
            </div>
            <div class="md:flex-1 md:min-w-0">
              <edge-shad-select
                v-model="edgeGlobal.edgeState.blockEditorSite"
                name="templatePreviewSite"
                :items="previewSiteOptions"
                placeholder="Preview site"
                class="w-full"
              />
            </div>
          </div>
        </edge-shad-form>
      </template>
      <template #header-end>
        <div class="flex items-center gap-2">
          <input
            ref="pageImportInputRef"
            type="file"
            multiple
            accept=".json,application/json"
            class="hidden"
            @change="handlePageImport"
          >
          <edge-shad-button
            type="button"
            size="icon"
            variant="outline"
            class="h-9 w-9"
            :disabled="state.importingPages"
            title="Import Templates"
            aria-label="Import Templates"
            @click="triggerPageImport"
          >
            <Loader2 v-if="state.importingPages" class="h-4 w-4 animate-spin" />
            <Upload v-else class="h-4 w-4" />
          </edge-shad-button>
          <edge-shad-button
            class="uppercase bg-slate-700 text-white hover:bg-slate-800 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300"
            @click="openNewTemplatePage"
          >
            <Plus class="mr-2 h-4 w-4" />
            Add Page
          </edge-shad-button>
        </div>
      </template>
      <template #list-header>
        <div class="w-full mt-4 mx-0 rounded-md border border-slate-300/70 bg-slate-100/95 dark:border-slate-700 dark:bg-slate-900/95 px-3 py-2 space-y-2 backdrop-blur-sm shadow-sm">
          <div class="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
            <div class="grow">
              <edge-shad-input
                v-model="state.templatePageFilter"
                name="templatePageFilter"
                placeholder="Search templates..."
                class="w-full"
              />
            </div>
            <Popover>
              <PopoverTrigger as-child>
                <edge-shad-button variant="outline" class="h-10 gap-2 md:w-auto">
                  <SlidersHorizontal class="h-4 w-4" />
                  Filter
                </edge-shad-button>
              </PopoverTrigger>
              <PopoverContent align="end" class="w-[320px] space-y-4">
                <edge-shad-select
                  v-model="state.templatePageSearchType"
                  name="templatePageSearchType"
                  label="Search Type"
                  :items="TEMPLATE_PAGE_SEARCH_TYPE_OPTIONS"
                  item-title="label"
                  item-value="value"
                  placeholder="Select search type"
                />
                <edge-shad-select-tags
                  v-model="state.templatePageTags"
                  :items="templatePageTagFilterOptions"
                  :disabled="true"
                  name="templatePageTags"
                  label="Tags"
                  placeholder="Coming soon"
                />
              </PopoverContent>
            </Popover>
          </div>
        </div>
      </template>
      <template #list="slotProps">
        <div class="w-full pt-2 h-[calc(100vh-290px)] overflow-y-auto">
          <div
            v-if="slotProps.filtered.length"
            class="grid gap-4 w-full pb-2"
            style="grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));"
          >
            <div
              v-for="item in slotProps.filtered"
              :key="item.docId"
              role="button"
              tabindex="0"
              class="w-full h-full"
              @click="openTemplatePage(item.docId)"
              @keyup.enter="openTemplatePage(item.docId)"
            >
              <Card class="h-full cursor-pointer border border-slate-300/70 bg-white/70 transition hover:border-slate-500 hover:shadow-[0_22px_55px_-24px_rgba(0,0,0,0.4)] dark:border-slate-700 dark:bg-slate-900/50">
                <CardContent class="flex h-full flex-col gap-4 p-4 sm:p-5">
                  <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0 flex-1">
                      <p class="text-lg font-semibold leading-snug line-clamp-2 text-slate-900 dark:text-slate-100">
                        {{ getTemplatePageName(item) }}
                      </p>
                      <div class="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <span class="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 dark:border-slate-700 dark:bg-slate-800">
                          {{ item.docId }}
                        </span>
                        <span
                          v-if="item.post"
                          class="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-amber-800 dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
                        >
                          Post Template
                        </span>
                      </div>
                    </div>
                    <div class="flex items-center gap-1">
                      <edge-shad-button
                        size="icon"
                        variant="ghost"
                        class="h-8 w-8 text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                        @click.stop="openTemplatePage(item.docId)"
                      >
                        <FilePenLine class="h-4 w-4" />
                      </edge-shad-button>
                      <edge-shad-button
                        size="icon"
                        variant="ghost"
                        class="h-8 w-8 text-slate-600 hover:bg-slate-200 hover:text-red-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-red-300"
                        @click.stop="slotProps.deleteItem(item.docId)"
                      >
                        <Trash2 class="h-4 w-4" />
                      </edge-shad-button>
                    </div>
                  </div>
                  <div class="template-page-preview-surface">
                    <div class="template-page-preview-scale-wrapper">
                      <div class="template-page-preview-scale-inner">
                        <div class="template-page-preview-content space-y-4">
                          <template v-if="state.pagePreviewsLoading">
                            <div class="flex h-32 flex-col items-center justify-center gap-3 mt-[100px] text-muted-foreground">
                              <Loader2 class="h-100 w-100 animate-spin" />
                              <span class="text-sm font-medium">Loading preview…</span>
                            </div>
                          </template>
                          <template v-else-if="templatePageHasPreview(item) && selectedTemplatePreviewThemeReady">
                            <div
                              v-for="(row, rowIndex) in templatePreviewRows(item)"
                              :key="`${item.docId}-row-${row.id || rowIndex}`"
                              class="w-full"
                            >
                              <div :class="previewGridClass(row)">
                                <div
                                  v-for="(column, colIndex) in row.columns"
                                  :key="`${item.docId}-row-${row.id || rowIndex}-col-${column.id || colIndex}`"
                                  class="min-w-0"
                                  :style="previewColumnStyle(column)"
                                >
                                  <div
                                    v-for="(blockRef, blockIdx) in column.blocks || []"
                                    :key="`${item.docId}-row-${row.id || rowIndex}-col-${column.id || colIndex}-block-${blockIdx}`"
                                    class="relative"
                                  >
                                    <edge-cms-override-block-badge
                                      :is-override-block="resolveTemplateBlockForPreview(item, blockRef)?.isOverrideBlock === true"
                                      :scale-compensation="1 / 0.18"
                                    />
                                    <edge-cms-block-api
                                      v-if="resolveTemplateBlockForPreview(item, blockRef)"
                                      :key="getPagePreviewBlockRenderKey(getTemplatePagePreviewKey(item.docId), item, blockRef, blockIdx)"
                                      :draft-post-preview="draftPostPreviewContext(item, item.docId, organizationId, props.site)"
                                      :site-id="selectedTemplatePreviewSiteId"
                                      :content="resolveTemplateBlockForPreview(item, blockRef).content"
                                      :template-version="resolveTemplateBlockForPreview(item, blockRef).templateVersion"
                                      :template="resolveTemplateBlockForPreview(item, blockRef).template"
                                      :schema="resolveTemplateBlockForPreview(item, blockRef).schema"
                                      :data-sources="resolveTemplateBlockForPreview(item, blockRef).dataSources"
                                      :values="resolveTemplateBlockForPreview(item, blockRef).values"
                                      :meta="resolveTemplateBlockForPreview(item, blockRef).meta"
                                      :theme="selectedTemplatePreviewTheme"
                                      :render-context="state.templatePageRenderContext"
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>
                          </template>
                          <template v-else>
                            <div class="flex h-32 items-center justify-center text-[100px] mt-[100px] text-muted-foreground">
                              No blocks yet
                            </div>
                          </template>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div class="mt-auto space-y-2 text-xs text-slate-500 dark:text-slate-400">
                    <div v-if="getTemplatePageDescription(item)" class="line-clamp-2">
                      {{ getTemplatePageDescription(item) }}
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <div class="flex flex-wrap items-center gap-2">
                        <span
                          v-for="themeId in getTemplatePageAllowedThemes(item).slice(0, 2)"
                          :key="themeId"
                          class="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 dark:border-slate-700 dark:bg-slate-800"
                        >
                          {{ themeOptionsMap.get(themeId)?.label || themeId }}
                        </span>
                        <span
                          v-if="getTemplatePageAllowedThemes(item).length > 2"
                          class="rounded-full bg-muted px-2 py-0.5 text-muted-foreground"
                        >
                          +{{ getTemplatePageAllowedThemes(item).length - 2 }} themes
                        </span>
                      </div>
                      <span v-if="getTemplatePageLastUpdated(item)">
                        {{ formatTemplatePageDate(getTemplatePageLastUpdated(item)) }}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
          <div
            v-else
            class="flex h-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-muted-foreground/40 px-6 py-10 text-center"
          >
            <FileStack class="h-8 w-8 text-muted-foreground/60" />
            <div class="space-y-1">
              <h3 class="text-base font-medium">
                No templates found
              </h3>
              <p class="text-sm text-muted-foreground">
                Adjust search or create a new page template.
              </p>
            </div>
            <edge-shad-button variant="outline" class="gap-2" @click="openNewTemplatePage">
              <Plus class="h-4 w-4" />
              Add Page
            </edge-shad-button>
          </div>
        </div>
      </template>
    </edge-dashboard>
    <div v-else class="flex flex-col" :class="(props.page && !isTemplateSite) ? 'min-h-0 flex-1 overflow-hidden' : 'h-[calc(100vh-78px)] overflow-visible'">
      <div
        class="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-2 border border-slate-300 bg-slate-100 text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        :class="isTemplateSite ? 'min-h-[68px]' : ''"
      >
        <div class="flex min-w-0 flex-1 basis-48 items-center gap-3">
          <FileStack class="w-5 h-5 shrink-0" />
          <div class="min-w-0">
            <div class="flex min-w-0 items-center gap-2">
              <div class="min-w-0 truncate text-lg font-normal" :title="siteData.name || 'Templates'">
                {{ siteData.name || 'Templates' }}
              </div>
              <edge-cms-domain-status
                v-if="!isTemplateSite && isSiteSettingPublished && requestedHeaderDomains.length"
                :status="headerDomainState"
                :error="activeDomainError"
                :checked-at="headerDomainLastChecked"
                :checking="checkingHeaderDomains"
                :can-edit="canEditSiteSettings"
                @open="open => open && fetchHeaderDomainRegistryError()"
                @check="checkHeaderDomains"
                @settings="state.siteSettings = true"
              />
            </div>
            <a
              v-if="!isTemplateSite && publishedSiteOrigin"
              :href="publishedSiteOrigin"
              target="_blank" rel="noopener noreferrer"
              class="inline-flex h-6 items-center gap-1.5 text-[11px] text-slate-600 hover:text-slate-900 hover:underline dark:text-slate-400 dark:hover:text-slate-100"
            >
              <ExternalLink class="h-3 w-3" aria-hidden="true" />
              View Published Site
            </a>
            <span v-else-if="!isTemplateSite" class="inline-flex" :title="publishedSitePreviewUnavailableReason || 'Copy the published site preview URL'">
              <edge-shad-button
                type="button"
                variant="ghost"
                size="sm"
                class="h-6 gap-1.5 px-0 text-[11px] text-slate-600 hover:bg-transparent hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                :disabled="Boolean(publishedSitePreviewUnavailableReason) || copyingPublishedSitePreview"
                aria-label="Copy published site preview URL"
                @click="copyPublishedSitePreview"
              >
                <Loader2 v-if="copyingPublishedSitePreview" class="h-3 w-3 animate-spin" aria-hidden="true" />
                <Check v-else-if="publishedSitePreviewCopied" class="h-3 w-3" aria-hidden="true" />
                <Copy v-else class="h-3 w-3" aria-hidden="true" />
                <span aria-live="polite">{{ publishedSitePreviewCopied ? 'Copied!' : 'Published Site Preview' }}</span>
              </edge-shad-button>
            </span>
          </div>

        </div>
        <div class="relative flex items-center gap-3 justify-end">
          <input
            ref="pageImportInputRef"
            type="file"
            multiple
            accept=".json,application/json"
            class="hidden"
            @change="handlePageImport"
          >
          <template v-if="!isTemplateSite && !hidePublishStatusAndActions">
            <div class="relative flex flex-col items-end">
              <Transition name="fade" mode="out-in">
                <div v-if="isSiteDiff || isAnyPagesDiff" key="unpublished" class="flex gap-2 items-center">
                  <div class="flex flex-col items-center gap-1" data-cms-unpublished-preview>
                    <edge-shad-button
                      v-if="isSiteDiff"
                      variant="outline"
                      class="flex gap-1 items-center border-yellow-300 bg-yellow-100 px-3 py-1 text-xs text-yellow-800 hover:bg-yellow-100 hover:text-yellow-900"
                      @click="state.showSiteSettingsDiffDialog = true"
                    >
                      <CircleAlert class="!text-yellow-800 w-3 h-6" />
                      <span class="font-medium text-[10px]">
                        {{ useMenuPublishLabels ? 'Unpublished Menu' : 'Unpublished Settings' }}
                      </span>
                    </edge-shad-button>
                    <div v-else class="flex gap-1 items-center bg-yellow-100 text-xs py-1 px-3 text-yellow-800 rounded">
                      <CircleAlert class="!text-yellow-800 w-3 h-6" />
                      <span class="font-medium text-[10px]">
                        Unpublished Pages
                      </span>
                    </div>
                    <a
                      v-if="draftSitePreviewUrl"
                      :href="draftSitePreviewUrl"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] text-amber-700 underline underline-offset-2 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-200"
                      title="Open saved draft settings and pages. Sign in to preview; unsaved edits are not included."
                    >
                      <ExternalLink class="h-3 w-3" aria-hidden="true" />
                      Preview Changes
                    </a>
                  </div>
                  <edge-shad-button
                    class="h-8 px-4 text-xs gap-2 bg-slate-700 text-white hover:bg-slate-800 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300 shadow-sm"
                    :disabled="state.publishSiteLoading"
                    @click="publishSiteAndSettings"
                  >
                    <Loader2 v-if="state.publishSiteLoading" class="h-3.5 w-3.5 animate-spin" />
                    <FolderUp v-else class="h-3.5 w-3.5" />
                    Publish Site
                  </edge-shad-button>
                </div>
                <div v-else key="published" class="flex gap-2 items-center">
                  <div class="flex gap-1 items-center bg-green-100 text-xs py-1 px-3 text-green-800 rounded">
                    <FileCheck class="!text-green-800 w-3 h-6" />
                    <span class="font-medium text-[10px]">
                      {{ useMenuPublishLabels ? 'Menu Published' : 'Settings Published' }}
                    </span>
                  </div>
                </div>
              </Transition>
            </div>
            <edge-shad-button
              v-if="siteReviewEnabled"
              type="button"
              variant="outline"
              class="h-9 gap-2 border-indigo-200 bg-indigo-50 px-3 text-sm text-indigo-900 hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950 dark:text-indigo-100 dark:hover:bg-indigo-900"
              @click="siteReviewPanel?.openReview()"
            >
              <MessageSquare class="h-4 w-4" aria-hidden="true" />
              Site Review
            </edge-shad-button>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <edge-shad-button variant="outline" size="icon" class="h-9 w-9" aria-label="Site actions">
                  <MoreHorizontal />
                </edge-shad-button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start">
                <DropdownMenuLabel class="flex items-center gap-2">
                  <FileStack class="w-5 h-5" />{{ siteData.name || 'Templates' }}
                </DropdownMenuLabel>

                <DropdownMenuSeparator v-if="isSiteDiff" />
                <DropdownMenuLabel v-if="isSiteDiff" class="flex items-center gap-2">
                  Site Settings
                </DropdownMenuLabel>

                <DropdownMenuItem v-if="isSiteDiff" class="pl-4 text-xs" @click="publishSiteSettings">
                  <FolderUp />
                  Publish
                </DropdownMenuItem>
                <DropdownMenuItem v-if="isSiteDiff && isSiteSettingPublished" class="pl-4 text-xs" @click="discardSiteSettings">
                  <FolderX />
                  Discard Changes
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem v-if="isAnyPagesDiff" @click="publishSite">
                  <FolderUp />
                  Publish All Pages
                </DropdownMenuItem>
                <DropdownMenuItem v-if="canEditSiteSettings && (isSiteSettingPublished || isAnyPagesPublished)" class="text-red-700" :disabled="state.unpublishing" @click="openUnpublishDialog">
                  <FolderDown />
                  Unpublish Site
                </DropdownMenuItem>
                <DropdownMenuItem v-if="canEditSiteSettings" @click="state.siteSettings = true">
                  <FolderCog />
                  <span>Settings</span>
                </DropdownMenuItem>
                <DropdownMenuItem v-if="!isTemplateSite" @click="state.siteReadiness = true">
                  <ClipboardCheck />
                  <span>Check Readiness</span>
                </DropdownMenuItem>
                <DropdownMenuItem :disabled="state.importingPages" @click="triggerPageImport">
                  <Loader2 v-if="state.importingPages" class="animate-spin" />
                  <Upload v-else />
                  <span>Import Pages</span>
                </DropdownMenuItem>
                <DropdownMenuItem :disabled="state.exportingPages || !Object.keys(pages || {}).length" @click="exportAllPages">
                  <Loader2 v-if="state.exportingPages" class="animate-spin" />
                  <Download v-else />
                  <span>{{ state.exportingPages ? 'Exporting Pages...' : 'Export All Pages' }}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <SiteReview
              v-if="siteReviewEnabled && !isTemplateSite && organizationId && props.site !== 'new'"
              :key="`${organizationId}:${props.site}`"
              ref="siteReviewPanel"
              :org-id="organizationId"
              :site-id="props.site"
              :site-name="siteData.name || 'This site'"
              :pages="publishedPages"
              :published="isSiteSettingPublished"
            />
          </template>
          <edge-shad-button
            v-if="!props.page && !isTemplateSite"
            variant="outline"
            size="icon"
            class="h-9 w-9"
            to="/app/dashboard/sites?forceList=1"
            title="Close Site"
            aria-label="Close Site"
          >
            <X class="h-4 w-4" />
          </edge-shad-button>
        </div>
      </div>
      <div class="flex flex-col flex-1 min-h-0">
        <nav v-if="!isTemplateSite && (canViewPagesTab || canViewPostsTab || canViewInboxTab || canViewAnalyticsTab || canViewRestrictedTab || canViewMediaTab)" aria-label="Site navigation" class="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-background px-4">
          <edge-shad-button
            v-if="canViewPagesTab"
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 whitespace-nowrap rounded-md px-3 text-xs gap-1.5"
            :class="state.viewMode === 'pages'
              ? 'bg-slate-800 text-white hover:bg-slate-700 hover:text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'"
            :aria-current="state.viewMode === 'pages' ? 'page' : undefined"
            @click="setViewMode('pages')"
          >
            <FileStack class="h-4 w-4" />
            Pages
          </edge-shad-button>
          <edge-shad-button
            v-if="canViewMediaTab"
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 whitespace-nowrap rounded-md px-3 text-xs gap-1.5"
            :class="state.viewMode === 'media'
              ? 'bg-slate-800 text-white hover:bg-slate-700 hover:text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'"
            :aria-current="state.viewMode === 'media' ? 'page' : undefined"
            @click="setViewMode('media')"
          >
            <ImagePlus class="h-4 w-4" />
            Media
          </edge-shad-button>
          <edge-shad-button
            v-if="canViewInboxTab"
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 whitespace-nowrap rounded-md px-3 text-xs gap-1.5"
            :class="state.viewMode === 'submissions'
              ? 'bg-slate-800 text-white hover:bg-slate-700 hover:text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'"
            :aria-current="state.viewMode === 'submissions' ? 'page' : undefined"
            @click="setViewMode('submissions')"
          >
            <Inbox class="h-4 w-4" />
            Inbox
            <span
              v-if="unreadSubmissionsCount"
              class="ml-1 rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white dark:bg-slate-100 dark:text-slate-900"
            >
              {{ unreadSubmissionsCount }}
            </span>
          </edge-shad-button>
          <edge-shad-button
            v-if="canViewAnalyticsTab"
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 whitespace-nowrap rounded-md px-3 text-xs gap-1.5"
            :class="state.viewMode === 'analytics'
              ? 'bg-slate-800 text-white hover:bg-slate-700 hover:text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'"
            :aria-current="state.viewMode === 'analytics' ? 'page' : undefined"
            @click="setViewMode('analytics')"
          >
            <BarChart3 class="h-4 w-4" aria-hidden="true" />
            Analytics
          </edge-shad-button>
          <edge-shad-button
            v-if="canViewRestrictedTab"
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 whitespace-nowrap rounded-md px-3 text-xs gap-1.5"
            :class="state.viewMode === 'restricted'
              ? 'bg-slate-800 text-white hover:bg-slate-700 hover:text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'"
            :aria-current="state.viewMode === 'restricted' ? 'page' : undefined"
            @click="setViewMode('restricted')"
          >
            <Users class="h-4 w-4" />
            Members
          </edge-shad-button>
          <template v-if="canViewPostsTab && customPostTypes.length">
            <span class="mx-2 h-5 shrink-0 border-l border-border" aria-hidden="true" />
            <edge-shad-button v-for="type in customPostTypes" :key="type.id" variant="ghost" size="sm" class="h-7 shrink-0 gap-1.5 whitespace-nowrap rounded-md px-3 text-xs" :class="state.viewMode === 'custom' && selectedCustomPostType?.id === type.id
              ? 'bg-slate-800 text-white hover:bg-slate-700 hover:text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'" :aria-current="state.viewMode === 'custom' && selectedCustomPostType?.id === type.id ? 'page' : undefined" @click="selectCustomPostType(type.id)">
              <component :is="postTypeIcons[type.icon] || FileText" class="h-3.5 w-3.5" />{{ type.name }}
            </edge-shad-button>
          </template>
        </nav>

        <div class="min-w-0 min-h-0 flex-1">
        <Transition name="fade" mode="out-in">
          <edge-cms-typed-posts v-if="selectedCustomPostType && canViewPostsTab && state.viewMode === 'custom'" :key="`${site}:${selectedCustomPostType.id}`" :site="site" :definition="selectedCustomPostType" :can-manage-restrictions="canManageRestrictedContent" @open-existing-post="handlePostSelect" />
          <div v-else-if="route.query.postType && !selectedCustomPostType && canViewPostsTab" role="alert" class="p-8 text-sm text-muted-foreground">This post type is unavailable. Restore or re-enable its defining page to edit its saved entries.</div>
          <div v-else-if="isViewingSubmissions" class="w-full min-w-0 flex-1 overflow-y-auto p-3 sm:p-5">
            <edge-dashboard
              :collection="submissionsCollection"
              query-field="action"
              :query-value="INBOX_ACTIONS"
              query-operator="in"
              sort-field="timestamp"
              sort-direction="desc"
              class="pt-0 flex-1"
            >
              <template #header-start>
                <Inbox class="mr-2 h-4 w-4" />
                Inbox
              </template>
              <template #header-center>
                <div class="w-full px-4 md:px-6">
                  <edge-shad-input
                    v-model="state.submissionFilter"
                    name="submissionFilter"
                    placeholder="Search names, emails, or answers…"
                    class="w-full"
                  />
                </div>
              </template>
              <template #header-end>
                <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {{ Object.values(submissionsMap).filter(matchesInboxBucket).length }} total • {{ unreadSubmissionsCount }} unread
                </span>
              </template>
              <template #list="slotProps">
                <div class="grid w-full min-w-0 items-start gap-4 py-4 lg:grid-cols-[minmax(15rem,18rem)_minmax(0,1fr)] xl:grid-cols-[19rem_minmax(0,1fr)]">
                  <div v-if="inboxBuckets.length" class="lg:hidden">
                    <edge-shad-select :model-value="activeInboxFolderKey" :items="inboxBuckets" item-title="label" item-value="key" label="Inbox folder" @update:model-value="state.submissionBucket = $event" />
                  </div>
                  <nav aria-label="Inbox folders" class="hidden space-y-4 rounded-xl border bg-card p-3.5 shadow-sm lg:block">
                    <p v-if="!inboxBuckets.length" class="px-2 text-sm text-muted-foreground">
                      Folders appear when submissions arrive.
                    </p>
                    <section v-for="section in inboxSections.filter(item => inboxBuckets.some(bucket => bucket.kind === item.id))" :key="section.id" class="space-y-1">
                      <h3 class="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {{ section.label }}
                      </h3>
                      <button v-for="bucket in inboxBuckets.filter(item => item.kind === section.id)" :key="bucket.key" type="button" class="flex min-h-10 w-full items-start gap-2 rounded-lg px-2.5 py-2.5 text-left text-sm leading-snug hover:bg-muted" :class="activeInboxFolderKey === bucket.key ? 'bg-muted font-semibold' : ''" :aria-current="activeInboxFolderKey === bucket.key ? 'true' : undefined" @click="state.submissionBucket = bucket.key">
                        <CalendarDays v-if="section.id === 'event'" class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <FileText v-else class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span class="min-w-0 flex-1 break-words">{{ bucket.label }}</span>
                        <Badge v-if="bucket.unread" variant="secondary" class="shrink-0" :aria-label="`${bucket.unread} unread`">
                          {{ bucket.unread }}
                        </Badge>
                      </button>
                    </section>
                  </nav>

                  <section class="min-w-0 overflow-hidden rounded-xl border bg-card shadow-sm" aria-label="Inbox messages">
                    <div class="flex flex-wrap items-baseline justify-between gap-2 border-b bg-muted/25 px-4 py-3 sm:px-5">
                      <h2 class="min-w-0 break-words text-base font-semibold">
                        {{ activeInboxFolder?.label || 'Inbox' }}
                      </h2>
                      <span class="text-xs text-muted-foreground">{{ Object.keys(inboxRows).length }} in view</span>
                    </div>
                    <p v-if="!slotProps.filtered.some(item => inboxRows[item.docId])" class="px-4 py-12 text-center text-sm text-muted-foreground">
                      {{ state.submissionFilter ? 'No submissions match your search.' : 'No submissions in this folder yet.' }}
                    </p>
                    <ul v-else class="divide-y">
                      <li v-for="item in slotProps.filtered.filter(item => inboxRows[item.docId])" :key="item.docId">
                        <button
                          type="button"
                          class="group relative grid w-full min-w-0 items-start gap-x-3 gap-y-2 px-4 py-3 text-left transition hover:bg-muted/70 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5 xl:grid-cols-[minmax(8rem,0.8fr)_minmax(0,2fr)_auto]"
                          :class="isSubmissionUnread(item) ? 'bg-muted/35' : ''"
                          @click="openSubmission($event, item.docId)"
                        >
                          <span class="flex min-w-0 items-start gap-2">
                            <span class="mt-1.5 size-2 shrink-0 rounded-full" :class="isSubmissionUnread(item) ? 'bg-primary ring-1 ring-primary/40' : ''" aria-hidden="true" />
                            <span class="min-w-0">
                              <span class="sr-only">{{ isSubmissionUnread(item) ? 'Unread: ' : '' }}</span>
                              <span class="block truncate text-sm" :class="isSubmissionUnread(item) ? 'font-bold' : 'font-semibold'">{{ inboxRows[item.docId].sender }}</span>
                              <span class="block break-words text-xs text-muted-foreground">{{ inboxRows[item.docId].source }}</span>
                            </span>
                          </span>
                          <span v-if="inboxRows[item.docId].preview.length" class="flex min-w-0 flex-wrap gap-x-4 gap-y-1 pl-4 text-sm xl:pl-0">
                            <span v-for="field in inboxRows[item.docId].preview" :key="field.label + field.value" class="min-w-0 max-w-full truncate text-muted-foreground">
                              <span class="font-medium text-foreground">{{ formatSubmissionKey(field.label) }}:</span> {{ field.value }}
                            </span>
                          </span>
                          <span v-else class="hidden xl:block" aria-hidden="true" />
                          <span class="flex min-w-0 flex-wrap items-center gap-2 pl-4 text-xs text-muted-foreground xl:justify-end xl:pl-0">
                            <Badge v-if="isSpamSubmission(item)" variant="destructive">Spam</Badge>
                            <Badge v-if="item.data?.paymentStatus === 'paid' || item.data?.sandbox" variant="outline">{{ item.data.sandbox ? 'Sandbox' : 'Paid' }}</Badge>
                            <span>{{ formatSubmissionTimestamp(item.timestamp) }}</span>
                            <ChevronRight class="size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5" aria-hidden="true" />
                          </span>
                        </button>
                      </li>
                    </ul>
                  </section>
                </div>
              </template>
            </edge-dashboard>
            <Dialog v-model:open="state.submissionOpen">
              <DialogContent class="flex max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-3xl flex-col gap-0 overflow-hidden rounded-xl p-0" @close-auto-focus="restoreSubmissionFocus">
                <DialogHeader class="shrink-0 border-b px-5 py-4 pr-12 text-left sm:px-6 sm:pr-12">
                  <p class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {{ selectedSubmission ? inboxBucketLabel(selectedSubmission) : 'Inbox' }}
                  </p>
                  <DialogTitle class="break-words">
                    {{ selectedSubmission ? inboxSummary(selectedSubmission).sender : 'Submission' }}
                  </DialogTitle>
                  <DialogDescription>{{ formatSubmissionTimestamp(selectedSubmission?.timestamp) }}</DialogDescription>
                </DialogHeader>
                <div v-if="selectedSubmission" class="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
                  <div v-if="selectedSubmission.action === 'Event Registration' || isSpamSubmission(selectedSubmission)" class="flex flex-wrap gap-2">
                    <Badge v-if="selectedSubmission.action === 'Event Registration'" variant="outline">
                      {{ selectedSubmission.data?.paymentStatus === 'paid' ? (selectedSubmission.data.sandbox ? 'Sandbox payment' : 'Paid registration') : (selectedSubmission.data?.sandbox ? 'Sandbox free registration' : 'Free registration') }}
                    </Badge>
                    <Badge v-if="selectedSubmission.action === 'Event Registration' && selectedSubmission.data?.quantity" variant="secondary">
                      {{ selectedSubmission.data.quantity }} {{ selectedSubmission.data.quantity === 1 ? 'ticket' : 'tickets' }}
                    </Badge>
                    <Badge v-for="ticket in selectedSubmission.data?.tickets || []" :key="ticket.label" variant="secondary">
                      {{ ticket.quantity }} × {{ ticket.label }}
                    </Badge>
                    <Badge v-if="isSpamSubmission(selectedSubmission)" variant="destructive">
                      Spam
                    </Badge>
                  </div>
                  <dl class="grid gap-3 sm:grid-cols-2">
                    <div v-for="entry in collectSubmissionEntries(selectedSubmission.data)" :key="entry.key" class="min-w-0 rounded-lg border bg-muted/15 p-3" :class="String(entry.value).length > 100 ? 'sm:col-span-2' : ''">
                      <dt class="break-words text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {{ entry.label || formatSubmissionKey(entry.key) }}
                      </dt>
                      <dd class="mt-1 whitespace-pre-wrap break-words text-sm">
                        {{ formatSubmissionValue(entry.value) }}
                      </dd>
                    </div>
                  </dl>
                  <section v-for="(attendee, index) in selectedSubmission.data?.attendees || []" :key="index" class="space-y-2">
                    <h3 class="text-sm font-semibold">Attendee {{ index + 1 }}<template v-if="attendee.ticketLabel"> · {{ attendee.ticketLabel }}</template></h3>
                    <dl class="grid gap-3 sm:grid-cols-2">
                      <div v-for="field in attendee.fields" :key="field.id" class="min-w-0 rounded-lg border bg-muted/15 p-3">
                        <dt class="break-words text-xs font-semibold text-muted-foreground">{{ field.name }}</dt>
                        <dd class="mt-1 whitespace-pre-wrap break-words text-sm">{{ formatSubmissionValue(field.value) }}</dd>
                      </div>
                    </dl>
                  </section>
                  <details v-if="contactSpamClassifierEnabled && (isSpamSubmission(selectedSubmission) || selectedSubmission.data?.aiSpamConclusion)" class="rounded-lg border p-3 text-xs">
                    <summary class="cursor-pointer font-semibold">
                      Spam classification
                      <span v-if="getSubmissionAiSpamConfidence(selectedSubmission)" class="text-muted-foreground"> · Confidence: {{ getSubmissionAiSpamConfidence(selectedSubmission) }}</span>
                    </summary>
                    <p v-if="getSubmissionAiSpamConclusion(selectedSubmission)" class="mt-2 font-semibold">{{ getSubmissionAiSpamConclusion(selectedSubmission) }}</p>
                    <p class="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{{ getSubmissionAiSpamReason(selectedSubmission) }}</p>
                  </details>
                  <details v-if="selectedSubmission.sendgrid" class="rounded-lg border p-3 text-xs">
                    <summary class="cursor-pointer font-semibold">Email delivery log</summary>
                    <pre class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-3">{{ formatSendgridLog(selectedSubmission.sendgrid) }}</pre>
                  </details>
                </div>
                <DialogFooter class="shrink-0 gap-2 border-t bg-background px-5 py-3 sm:px-6">
                  <edge-shad-button v-if="selectedSubmission && isSubmissionUnread(selectedSubmission)" type="button" variant="outline" @click="markSubmissionRead(selectedSubmission.docId)">
                    <MailOpen class="mr-1 size-4" /> Mark read
                  </edge-shad-button>
                  <edge-shad-button v-else-if="selectedSubmission" type="button" variant="outline" @click="markSubmissionUnread(selectedSubmission.docId)">
                    <Mail class="mr-1 size-4" /> Mark unread
                  </edge-shad-button>
                  <edge-shad-button type="button" @click="state.submissionOpen = false">
                    Done
                  </edge-shad-button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
          <div v-else-if="state.viewMode === 'analytics' && canViewAnalyticsTab" class="h-full min-h-0 flex-1 overflow-hidden">
            <edge-cms-site-analytics
              :site="props.site"
              :site-doc="siteData"
            />
          </div>
          <div v-else-if="state.viewMode === 'restricted' && canViewRestrictedTab" class="flex-1 min-h-0 overflow-hidden p-6">
            <edge-cms-restricted-content
              :site-id="props.site"
              :site-doc="siteData"
              :can-manage="canManageRestrictedContent"
              :focus-member-user-id="String(route.query?.userId || '')"
              :focus-member-audience-user-id="String(route.query?.audienceUserId || '')"
              @open-usage-target="handleRestrictedUsageTarget"
            />
          </div>
          <div v-else-if="state.viewMode === 'media' && canViewMediaTab" class="flex-1 min-h-0 !h-[calc(100vh-110px)] overflow-hidden p-6">
            <div class="w-full h-full min-h-0">
              <edge-cms-media-manager
                :site="props.site"
                :include-files="true"
                :include-videos="true"
                :read-only="!canEditMediaTab"
                :show-cms-site-filter="true"
                :mark-pdf-as-flipbook="true"
                cms-site-filter-default="current"
                cms-site-only-title="Current Site"
                class="h-full min-h-0"
              />
            </div>
          </div>
          <div v-else-if="isEditingPost" class="w-full h-full">
            <edge-cms-posts
              mode="editor"
              :site="props.site"
              :selected-post-id="state.selectedPostId"
              @update:selected-post-id="clearPostSelection"
            />
          </div>
          <div v-else-if="props.page && !state.updating" :key="props.page" class="flex h-full min-h-0 w-full flex-col">
            <NuxtPage class="flex min-h-0 flex-1 flex-col px-0 mx-0 pt-0" />
          </div>
          <ResizablePanelGroup v-else-if="showSplitView" direction="horizontal" class="w-full h-full flex-1 min-h-0">
            <ResizablePanel class="bg-slate-100 text-slate-900 min-h-0 overflow-hidden dark:bg-slate-900 dark:text-slate-100" :default-size="20">
              <SidebarGroup class="mt-0 pt-0 h-full min-h-0">
                <SidebarGroupContent class="h-full min-h-0 overflow-y-auto">
                  <SidebarMenu class="pb-4 edge-cms-site-menu">
                    <template v-if="isTemplateSite || (canViewPagesTab && state.viewMode === 'pages')">
                      <edge-cms-menu
                        v-if="state.menus"
                        ref="pageMenuRef"
                        v-model="state.menus"
                        :site="props.site"
                        :page="props.page"
                        :is-template-site="isTemplateSite"
                        :theme-options="themeOptions"
                        @page-settings-update="pageSettingsUpdated"
                      />
                    </template>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </ResizablePanel>
            <ResizablePanel ref="mainPanel" class="min-h-0">
              <Transition name="fade" mode="out-in">
                <div
                  v-if="!state.updating && !props.page && !isTemplateSite && canViewPagesTab && state.viewMode === 'pages'"
                  class="w-full h-[calc(100vh-100px)] overflow-y-auto p-4"
                >
                  <div
                    v-if="sitePageGridItems.length"
                    class="grid gap-4 w-full pb-2"
                    style="grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));"
                  >
                    <div
                      v-for="item in sitePageGridItems"
                      :key="item.docId"
                      v-preview-visible="item.docId"
                      role="button"
                      tabindex="0"
                      class="w-full h-full"
                      @click="openSitePage(item.docId)"
                      @keyup.enter="openSitePage(item.docId)"
                    >
                      <Card class="h-full cursor-pointer border border-slate-300/70 bg-white/70 transition hover:border-slate-500 hover:shadow-[0_22px_55px_-24px_rgba(0,0,0,0.4)] dark:border-slate-700 dark:bg-slate-900/50">
                        <CardContent class="flex h-full flex-col gap-4 p-4 sm:p-5">
                          <div class="flex items-start justify-between gap-3">
                            <div class="min-w-0 flex-1">
                              <p class="text-lg font-semibold leading-snug line-clamp-2 text-slate-900 dark:text-slate-100">
                                {{ item.name }}
                              </p>
                              <div class="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                <a
                                  v-if="!isTemplateSite && getSitePageStatusPreviewUrl(item)"
                                  :href="getSitePageStatusPreviewUrl(item)"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  class="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
                                  :title="isPublishedPageDiff(item.docId) ? 'Preview saved draft changes; unsaved edits are not included.' : 'View the published page.'"
                                  @click.stop
                                  @keyup.enter.stop
                                >
                                  <ExternalLink class="h-3 w-3" aria-hidden="true" />
                                  {{ isPublishedPageDiff(item.docId) ? 'Preview Changes' : 'View Published Page' }}
                                </a>
                                <span :class="getSitePageMenuBadgeClass(item)">
                                  {{ getSitePageMenuLabel(item) }}
                                </span>
                                <span
                                  v-if="item.post"
                                  class="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-amber-800 dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
                                >
                                  Index + Detail
                                </span>
                              </div>
                            </div>
                            <DropdownMenu>
                              <DropdownMenuTrigger as-child>
                                <edge-shad-button
                                  size="icon"
                                  variant="ghost"
                                  class="h-8 w-8 text-slate-600 hover:bg-slate-200 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                                  @click.stop
                                >
                                  <MoreHorizontal class="h-4 w-4" />
                                </edge-shad-button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent side="right" align="start">
                                <DropdownMenuLabel class="flex items-center gap-2">
                                  <File class="w-5 h-5" /> {{ item.menuPath }}/{{ item.name }}
                                </DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem :disabled="edgeGlobal.edgeState.cmsPageWithUnsavedChanges === item.docId" @click="openSitePageSettings(item)">
                                  <FileCog />
                                  <div class="flex flex-col">
                                    <span>Settings</span>
                                    <span v-if="edgeGlobal.edgeState.cmsPageWithUnsavedChanges === item.docId" class="text-xs text-red-500">(Unsaved Changes)</span>
                                  </div>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  v-if="getSitePageLiveUrl(item)"
                                  as-child
                                >
                                  <a :href="getSitePageLiveUrl(item)" target="_blank" rel="noopener noreferrer" @click.stop>
                                    <ExternalLink />
                                    <span>View Published Page</span>
                                  </a>
                                </DropdownMenuItem>
                                <DropdownMenuItem v-else disabled>
                                  <ExternalLink />
                                  <span>View Published Page</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem v-if="isPublishedPageDiff(item.docId) && getSitePageDraftUrl(item)" as-child>
                                  <a :href="getSitePageDraftUrl(item)" target="_blank" rel="noopener noreferrer" @click.stop>
                                    <ExternalLink />
                                    <span>Preview Changes</span>
                                  </a>
                                </DropdownMenuItem>
                                <DropdownMenuItem @click="exportSitePage(item)">
                                  <Download />
                                  <span>Export Page</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem @click="openSitePageVersions(item)">
                                  <FileStack />
                                  <span>Versions</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem v-if="isPublishedPageDiff(item.docId)" @click="publishSitePage(item)">
                                  <FileUp />
                                  <span>Publish</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem :disabled="isSitePageRenameDisabled(item)" @click="openSitePageRename(item)">
                                  <FilePen />
                                  <span>Rename</span>
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem v-if="isPublishedPageDiff(item.docId) && isSitePagePublished(item)" @click="discardSitePageChanges(item)">
                                  <FileX />
                                  <span>Discard Changes</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem v-if="isSitePagePublished(item)" @click="unPublishSitePage(item)">
                                  <FileDown />
                                  <span>Unpublish</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem class="text-destructive" :disabled="isSitePageDeleteDisabled(item)" @click="openSitePageDelete(item)">
                                  <FileMinus2 />
                                  <span>Delete</span>
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                          <div
                            v-if="isSitePagePreviewDecisionPending(item)"
                            class="template-scale-wrapper"
                          >
                            <div class="flex h-full min-h-40 w-full items-center justify-center bg-slate-100 text-xs font-medium uppercase tracking-wide text-slate-400 dark:bg-slate-900/60 dark:text-slate-500">
                              Loading preview
                            </div>
                          </div>
                          <div
                            v-else-if="visibleSitePagePreviewIds.has(item.docId)"
                            :ref="element => setSitePagePreviewSnapshotRef(item, element)"
                            class="template-scale-wrapper"
                            data-cms-standalone-preview="true"
                          >
                            <div class="template-scale-inner">
                              <div class="template-scale-content space-y-4" :style="sitePagePreviewScaleStyle(item)">
                                <edge-cms-page-canvas
                                  v-if="templatePageHasPreview(item) && sitePreviewThemeReady"
                                  :key="getSitePagePreviewKey(item.docId)"
                                  enabled
                                  :theme="sitePreviewTheme || {}"
                                  :head="sitePreviewHead"
                                  fit="viewport"
                                >
                                  <div class="space-y-4">
                                    <div
                                      v-for="(row, rowIndex) in templatePreviewRows(item)"
                                      :key="`${item.docId}-row-${row.id || rowIndex}`"
                                      class="w-full"
                                    >
                                      <div :class="previewGridClass(row)">
                                        <div
                                          v-for="(column, colIndex) in row.columns"
                                          :key="`${item.docId}-row-${row.id || rowIndex}-col-${column.id || colIndex}`"
                                          class="min-w-0"
                                          :style="previewColumnStyle(column)"
                                        >
                                          <div
                                            v-for="(blockRef, blockIdx) in column.blocks || []"
                                            :key="`${item.docId}-row-${row.id || rowIndex}-col-${column.id || colIndex}-block-${blockIdx}`"
                                            class="relative"
                                          >
                                            <edge-cms-override-block-badge
                                              :is-override-block="resolveTemplateBlockForPreview(item, blockRef)?.isOverrideBlock === true"
                                              :scale-compensation="1 / getSitePagePreviewScale(item)"
                                            />
                                            <edge-cms-block-api
                                              v-if="resolveTemplateBlockForPreview(item, blockRef)"
                                              :key="getPagePreviewBlockRenderKey(getSitePagePreviewKey(item.docId), item, blockRef, blockIdx)"
                                                :draft-post-preview="draftPostPreviewContext(item, item.docId, organizationId, props.site)"
                                              :site-id="props.site"
                                              :content="resolveTemplateBlockForPreview(item, blockRef).content"
                                              :template-version="resolveTemplateBlockForPreview(item, blockRef).templateVersion"
                                              :template="resolveTemplateBlockForPreview(item, blockRef).template"
                                              :schema="resolveTemplateBlockForPreview(item, blockRef).schema"
                                              :data-sources="resolveTemplateBlockForPreview(item, blockRef).dataSources"
                                              :values="resolveTemplateBlockForPreview(item, blockRef).values"
                                              :meta="resolveTemplateBlockForPreview(item, blockRef).meta"
                                              :theme="sitePreviewTheme"
                                              :render-context="state.sitePageRenderContext"
                                              @pending="setSitePagePreviewBlockPending(item, getSitePagePreviewBlockPendingKey(row, rowIndex, column, colIndex, blockIdx), $event)"
                                            />
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </edge-cms-page-canvas>
                                <template v-else-if="state.pagePreviewsLoading">
                                  <div class="flex h-32 flex-col items-center justify-center gap-3 mt-[100px] text-muted-foreground">
                                    <Loader2 class="h-100 w-100 animate-spin" />
                                    <span class="text-sm font-medium">Loading preview…</span>
                                  </div>
                                </template>
                                <template v-else>
                                  <div class="flex h-32 items-center justify-center text-[100px] mt-[100px] text-muted-foreground">
                                    No blocks yet
                                  </div>
                                </template>
                              </div>
                            </div>
                          </div>
                          <div
                            v-else
                            class="template-scale-wrapper"
                            aria-label="Page preview loads when this card comes into view"
                          >
                            <div class="flex h-full min-h-40 w-full items-center justify-center bg-slate-100 text-xs font-medium text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
                              Preview available on scroll
                            </div>
                          </div>
                          <div
                            v-if="showPreviewRenderTools"
                            class="mt-2 flex items-center justify-between gap-2 text-[11px] font-medium uppercase tracking-wide text-slate-400"
                          >
                            <span
                              v-if="showPreviewSnapshotStatus"
                              class="min-w-0 flex-1 truncate"
                              :title="getSitePagePreviewSnapshotTitle(item)"
                            >
                              {{ getSitePagePreviewSnapshotLabel(item) }}
                            </span>
                            <span v-else class="min-w-0 flex-1 truncate">
                              Preview render
                            </span>
                            <div class="flex shrink-0 items-center gap-1">
                              <button
                                v-if="hasFreshSitePagePreviewImage(item)"
                                type="button"
                                class="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                                @click.stop="toggleSitePagePreviewRendered(item)"
                              >
                                {{ isSitePagePreviewForcedRendered(item) ? 'jpg' : 'rendered' }}
                              </button>
                              <button
                                type="button"
                                class="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                                :disabled="isSitePagePreviewBackendRefreshPending(item)"
                                @click.stop="recaptureSitePagePreviewSnapshot(item)"
                              >
                                {{ isSitePagePreviewBackendRefreshPending(item) ? 'working' : 're-jpg' }}
                              </button>
                            </div>
                          </div>
                          <div class="mt-auto space-y-2 text-xs text-slate-500 dark:text-slate-400">
                            <div v-if="item.description" class="line-clamp-2">
                              {{ item.description }}
                            </div>
                            <div class="flex flex-wrap items-center justify-between gap-2">
                              <span>{{ item.docId }}</span>
                              <span v-if="item.lastUpdated">
                                {{ formatTemplatePageDate(item.lastUpdated) }}
                              </span>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    </div>
                  </div>
                  <div
                    v-else
                    class="flex h-full flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-muted-foreground/40 px-6 py-10 text-center"
                  >
                    <FileStack class="h-8 w-8 text-muted-foreground/60" />
                    <div class="space-y-1">
                      <h3 class="text-base font-medium">
                        No pages found
                      </h3>
                      <p class="text-sm text-muted-foreground">
                        Add a page from the menu to get started.
                      </p>
                    </div>
                  </div>
                </div>
                <div v-else class="p-4 text-center flex text-slate-500 h-[calc(100vh-4rem)] justify-center items-center overflow-y-auto">
                  <div class="text-4xl">
                    Select a page to get started.
                  </div>
                </div>
              </Transition>
            </ResizablePanel>
          </ResizablePanelGroup>
          <div v-else class="grid h-full min-h-0 place-items-center px-6 text-center text-sm text-muted-foreground">
            No content sections are available.
          </div>
        </Transition>
        </div>
      </div>
    </div>
    <edge-shad-dialog :model-value="state.unpublishDialogOpen" @update:model-value="value => { if (!state.unpublishing) state.unpublishDialogOpen = value }">
      <DialogContent @escape-key-down="event => { if (state.unpublishing) event.preventDefault() }" @interact-outside="event => { if (state.unpublishing) event.preventDefault() }">
        <DialogHeader>
          <DialogTitle>Take this entire site offline?</DialogTitle>
          <DialogDescription>Unpublishing {{ unpublishSiteName }} removes its published pages and settings. Visitors will no longer be able to use the site. Drafts and domain connections are retained so it can be republished.</DialogDescription>
        </DialogHeader>
        <p class="break-words text-sm font-medium">{{ (publishedSiteSettings.domains || []).join(', ') || 'No custom domains' }}</p>
        <label for="cms-unpublish-site-name" class="text-sm">Type <strong>{{ unpublishSiteName }}</strong> to confirm.</label>
        <Input id="cms-unpublish-site-name" v-model="state.unpublishConfirmation" autocomplete="off" :disabled="state.unpublishing" @keydown.enter.prevent="unPublishSite" />
        <p v-if="state.unpublishError" class="text-sm text-red-700" role="alert">{{ state.unpublishError }}</p>
        <DialogFooter>
          <edge-shad-button type="button" variant="outline" :disabled="state.unpublishing" @click="state.unpublishDialogOpen = false">Keep site online</edge-shad-button>
          <edge-shad-button type="button" variant="destructive" :disabled="!canConfirmUnpublish" @click="unPublishSite">
            <Loader2 v-if="state.unpublishing" class="h-4 w-4 animate-spin" />
            {{ state.unpublishing ? 'Unpublishing…' : 'Unpublish entire site' }}
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>
    <edge-cms-site-readiness-dialog
      v-if="!isTemplateSite"
      v-model="state.siteReadiness"
      :site-id="props.site"
      :site-name="siteData.name || ''"
    />
    <edge-cms-json-export-progress-dialog
      v-model="state.exportDialogOpen"
      title="Exporting Pages"
      :status="state.exportDialogStatus"
      :processed="state.exportDialogProcessed"
      :total="state.exportDialogTotal"
      :current-item="state.exportDialogCurrentItem"
      @cancel="cancelPagesExport"
      @update:model-value="closePagesExportDialog"
    />
    <edge-shad-dialog v-model="state.orphanDeleteDialogOpen">
      <DialogContent class="pt-8">
        <DialogHeader>
          <DialogTitle class="text-left">
            Delete Orphaned Page "{{ state.orphanDeleteTarget?.name || state.orphanDeleteTarget?.docId || 'Page' }}"?
          </DialogTitle>
          <DialogDescription class="text-left">
            This page is not referenced in any menu and will be permanently deleted.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter class="pt-2 flex justify-between">
          <edge-shad-button variant="outline" @click="closeDeleteOrphanSitePageDialog">
            Cancel
          </edge-shad-button>
          <edge-shad-button variant="destructive" class="text-white" @click="confirmDeleteOrphanSitePage">
            Delete Page
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>
    <edge-shad-dialog v-model="state.showSiteSettingsDiffDialog">
      <DialogContent class="max-w-4xl max-h-[85vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle class="text-left">
            {{ useMenuPublishLabels ? 'Unpublished Menu' : 'Unpublished Settings' }}
          </DialogTitle>
          <DialogDescription class="text-left">
            Review what changed between the published site settings and the current site settings.
          </DialogDescription>
        </DialogHeader>
        <div class="mt-2 flex-1 overflow-y-auto pr-1">
          <div v-if="siteSettingsDiffDetails.length" class="space-y-3">
            <div
              v-for="change in siteSettingsDiffDetails"
              :key="change.key"
              class="rounded-md border border-slate-300 bg-slate-200 p-3 text-left dark:border-slate-700 dark:bg-slate-800"
            >
              <div class="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {{ change.label }}
              </div>
              <div class="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                <div class="rounded border border-gray-200 bg-white/80 p-2 dark:border-white/15 dark:bg-gray-800">
                  <div class="mb-1 text-[11px] uppercase tracking-wide text-gray-500">
                    Published
                  </div>
                  <div class="whitespace-pre-wrap break-words text-gray-900 dark:text-gray-100">
                    {{ change.published }}
                  </div>
                </div>
                <div class="rounded border border-gray-200 bg-white/80 p-2 dark:border-white/15 dark:bg-gray-800">
                  <div class="mb-1 text-[11px] uppercase tracking-wide text-gray-500">
                    Current
                  </div>
                  <div class="whitespace-pre-wrap break-words text-gray-900 dark:text-gray-100">
                    {{ change.current }}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div v-else class="text-sm text-gray-600 dark:text-gray-300 text-left">
            No unpublished site settings differences detected.
          </div>
        </div>
        <DialogFooter class="pt-4">
          <edge-shad-button class="w-full" variant="outline" @click="state.showSiteSettingsDiffDialog = false">
            Close
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>
    <edge-shad-dialog v-model="state.importPageDocIdDialogOpen">
      <DialogContent class="pt-8">
        <DialogHeader>
          <DialogTitle class="text-left">
            Enter Page Doc ID
          </DialogTitle>
          <DialogDescription>
            This file does not include a <code>docId</code>. Enter the doc ID you want to import into this site.
          </DialogDescription>
        </DialogHeader>
        <edge-shad-input
          v-model="state.importPageDocIdValue"
          name="site-page-import-doc-id"
          label="Doc ID"
          placeholder="example-page-id"
        />
        <DialogFooter class="pt-2 flex justify-between">
          <edge-shad-button variant="outline" @click="resolvePageImportDocId('')">
            Cancel
          </edge-shad-button>
          <edge-shad-button @click="resolvePageImportDocId(state.importPageDocIdValue)">
            Continue
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>
    <edge-shad-dialog v-model="state.importPageConflictDialogOpen">
      <DialogContent class="pt-8">
        <DialogHeader>
          <DialogTitle class="text-left">
            Page Already Exists
          </DialogTitle>
          <DialogDescription>
            <code>{{ state.importPageConflictDocId }}</code> already exists in this {{ isTemplateSite ? 'template library' : 'site' }}. Choose to overwrite it or import as a new page.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter class="pt-2 flex justify-between">
          <edge-shad-button variant="outline" @click="resolvePageImportConflict('cancel')">
            Cancel
          </edge-shad-button>
          <edge-shad-button variant="outline" @click="resolvePageImportConflict('new')">
            Add As New
          </edge-shad-button>
          <edge-shad-button @click="resolvePageImportConflict('overwrite')">
            Overwrite
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>
    <edge-shad-dialog v-model="state.importPageErrorDialogOpen">
      <DialogContent class="pt-8">
        <DialogHeader>
          <DialogTitle class="text-left">
            Import Failed
          </DialogTitle>
          <DialogDescription class="text-left">
            {{ state.importPageErrorMessage }}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter class="pt-2">
          <edge-shad-button @click="state.importPageErrorDialogOpen = false">
            Close
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>
    <Sheet v-if="canEditSiteSettings" v-model:open="state.siteSettings">
      <SheetContent side="left" class="w-full max-w-none sm:w-[min(760px,calc(100vw-2rem))] sm:max-w-none">
        <SheetHeader>
          <SheetTitle>{{ siteData.name || 'Site' }}</SheetTitle>
          <SheetDescription />
        </SheetHeader>
        <edge-editor
          collection="sites"
          :save-handler="saveSiteSettingsDocument"
          :doc-id="props.site"
          :schema="schemas.sites"
          :new-doc-schema="state.newDocs.sites"
          class="w-full mx-auto flex-1 bg-transparent flex flex-col border-none px-0 mx-0 shadow-none"
          :show-footer="false"
          :show-header="false"
          :save-function-override="onSubmit"
          :working-doc-overrides="state.siteSettingsWorkingDoc"
          card-content-class="px-0"
          @working-doc="siteSettingsWorkingDocUpdates"
          @error="formErrors"
        >
          <template #main="slotProps">
            <div class="p-6 h-[calc(100vh-140px)] overflow-y-auto">
              <edge-cms-site-settings-form
                :settings="slotProps.workingDoc"
                :theme-options="themeOptions"
                :splash-theme="parseThemeDoc(themeCollection[slotProps.workingDoc?.theme])"
                :user-options="userOptions"
                :has-users="userOptions.length > 0"
                :show-users="!cmsMultiOrg"
                :show-theme-fields="true"
                :is-admin="isOrgAdmin"
                :site-review-enabled="siteReviewEnabled"
                :site-review-busy="siteReviewBusy"
                :site-review-error="siteReviewError"
                :enable-media-picker="true"
                :site-id="props.site"
                :organization-sites="sitesCollection || {}"
                :domain-error="domainError"
                :settings-open="state.siteSettings"
                :show-sitemaps="isPersistedSiteRoute"
                :sitemap-pages="pages"
                :theme-contact-spam-defaults="getThemeContactSpamDefaults(slotProps.workingDoc?.theme)"
                :contact-spam-has-persisted-value="siteHasPersistedContactSpam"
                contact-spam-target-type="site"
                :contact-spam-target-id="props.site"
                @update:site-review-enabled="setSiteReviewEnabled"
              />
            </div>
            <SheetFooter class="pt-2 flex justify-between">
              <edge-shad-button variant="destructive" class="text-white" @click="state.siteSettings = false">
                Cancel
              </edge-shad-button>
              <edge-shad-button :disabled="slotProps.submitting || isJsonInvalid(slotProps.workingDoc?.structuredData)" type="submit" class=" bg-slate-800 hover:bg-slate-400 w-full">
                <Loader2 v-if="slotProps.submitting" class=" h-4 w-4 animate-spin" />
                Update
              </edge-shad-button>
            </SheetFooter>
          </template>
        </edge-editor>
      </SheetContent>
    </Sheet>
  </div>
</template>

<style scoped>
:global(.edge-cms-site-menu) {
  --cms-menu-item-bg: transparent;
  --cms-menu-item-foreground: #0f172a;
  --cms-menu-item-hover-bg: rgba(15, 23, 42, 0.08);
  --cms-menu-item-hover-foreground: #0f172a;
  --cms-menu-item-active-bg: #0f172a;
  --cms-menu-item-active-foreground: #ffffff;
  --cms-menu-item-border: rgba(15, 23, 42, 0.08);
}
:global(.dark .edge-cms-site-menu) {
  --cms-menu-item-foreground: #e2e8f0;
  --cms-menu-item-hover-bg: rgba(255, 255, 255, 0.08);
  --cms-menu-item-hover-foreground: #e2e8f0;
  --cms-menu-item-active-bg: #374151;
  --cms-menu-item-active-foreground: #ffffff;
  --cms-menu-item-border: rgba(255, 255, 255, 0.08);
}
:global(.edge-cms-site-menu [data-sidebar="menu-sub-button"]) {
  background-color: var(--cms-menu-item-bg) !important;
  color: var(--cms-menu-item-foreground) !important;
  border-color: var(--cms-menu-item-border) !important;
  box-shadow: none !important;
  transition: background-color 0.15s ease, color 0.15s ease;
}
:global(.edge-cms-site-menu [data-sidebar="menu-sub-button"][data-active="true"]) {
  background-color: var(--cms-menu-item-active-bg) !important;
  color: var(--cms-menu-item-active-foreground) !important;
  outline: none !important;
}
:global(.edge-cms-site-menu [data-sidebar="menu-sub-button"]:not([data-active="true"]):hover),
:global(.edge-cms-site-menu [data-sidebar="menu-sub-button"]:not([data-active="true"]):focus-visible) {
  background-color: var(--cms-menu-item-hover-bg) !important;
  color: var(--cms-menu-item-hover-foreground) !important;
}

:global(.edge-cms-site-menu [data-sidebar="menu-sub-button"][data-active="true"]) span,
:global(.edge-cms-site-menu [data-sidebar="menu-sub-button"][data-active="true"]) svg {
  color: var(--cms-menu-item-active-foreground) !important;
}

.template-scale-wrapper,
.template-page-preview-surface,
.template-page-preview-scale-wrapper {
  width: 100%;
  overflow: hidden;
  position: relative;
  border-radius: 0 !important;
  height: 400px;
}

.template-scale-wrapper > img {
  border-radius: 0 !important;
}

.template-scale-wrapper :deep(*),
.template-page-preview-surface :deep(*) {
  pointer-events: none !important;
  user-select: none;
}

.template-page-preview-surface {
  background: hsl(var(--background) / 0.8);
}

.template-scale-inner,
.template-page-preview-scale-inner {
  transform-origin: top left;
  display: block;
  width: 100%;
  height: 400px;
  overflow: hidden;
  position: relative;
}

.template-scale-content {
  box-sizing: border-box;
  width: 1600px;
  min-height: 820px;
  padding: 1.5rem;
  transform-origin: top center;
  position: absolute;
  top: 0;
  left: 50%;
  margin-bottom: -1312px;
}

.template-page-preview-content {
  width: 1600px;
  min-height: 820px;
  padding: 1.5rem;
  transform-origin: top left;
  margin-bottom: -1312px;
}

.template-page-preview-content {
  transform: scale(0.18);
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
