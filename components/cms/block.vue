<script setup>
import { useVModel } from '@vueuse/core'
import { renderTemplate } from '@edgedev/template-engine'
import { ChevronDown, FilePen, GripVertical, ImagePlus, Loader2, LockKeyhole, LockOpen, Maximize2, Monitor, Pencil, Plus, Smartphone, Sparkles, Tablet, X } from 'lucide-vue-next'
import { loadLibraryBlockForEditing, saveLibraryBlockEdit, saveWithBaseCheck } from '../../lib/cmsBlockRevisionClient'
import { safeParseTagConfig } from '../../lib/cmsTagConfig'
const props = defineProps({
  previewBlock: {
    type: Object,
    default: null,
  },
  customPostTypeDetail: {
    type: Boolean,
    default: false,
  },
  allowPostContent: Boolean,
  contentEditorAdapter: {
    type: Object,
    default: null,
  },
  draftPostPreview: {
    type: Object,
    default: null,
  },
  modelValue: {
    type: Object,
    required: true,
  },
  blockId: {
    type: String,
    required: true,
  },
  editMode: {
    type: Boolean,
    default: true,
  },
  theme: {
    type: Object,
    default: null,
  },
  siteId: {
    type: String,
    default: '',
  },
  routeLastSegment: {
    type: String,
    default: '',
  },
  viewportMode: {
    type: String,
    default: 'auto',
  },
  renderContext: {
    type: Object,
    default: null,
  },
  standalonePreview: {
    type: Boolean,
    default: false,
  },
  allowDelete: {
    type: Boolean,
    default: true,
  },
  containFixed: {
    type: Boolean,
    default: false,
  },
  disableInteractivePreviewInEdit: {
    type: Boolean,
    default: true,
  },
  overrideClicksInEditMode: {
    type: Boolean,
    default: false,
  },
  allowPreviewContentEdit: {
    type: Boolean,
    default: false,
  },
  suppressInteractiveClicksExceptAllowed: {
    type: Boolean,
    default: false,
  },
  interactivePreviewAllowSelector: {
    type: String,
    default: '',
  },
  allowProtectionEditor: {
    type: Boolean,
    default: true,
  },
  allowRichtextImageTools: {
    type: Boolean,
    default: false,
  },
  allowRichtextArticleTools: {
    type: Boolean,
    default: false,
  },
  previewAuthLoggedIn: {
    type: Boolean,
    default: true,
  },
})
const emit = defineEmits(['update:modelValue', 'delete'])
const edgeFirebase = inject('edgeFirebase')
const blockSourceSnapshotPending = useState('edge-cms-block-source-snapshot-pending', () => ({}))
const { getPublicationPageOutputs } = usePublicationMedia()
const BLOCK_INSTRUCTIONS_FIELD_KEY = 'Instructions'
const BLOCK_AI_INSTRUCTIONS_FIELD_KEY = 'aiInstructions'
const PROTECTION_ACCESS_MODES = [
  { name: 'loggedIn', title: 'Any Logged-In User' },
  { name: 'paidPlan', title: 'Paid Access Plan' },
]
const PROTECTION_UNAUTH_BEHAVIORS = [
  { name: 'hide', title: 'Hide Block' },
  { name: 'showLogin', title: 'Show Login' },
  { name: 'blurWithLoginPrompt', title: 'Blur + Login Prompt' },
]
const showRichtextImageToggle = computed(() => props.allowRichtextImageTools === true)
const showRichtextArticleTools = computed(() => props.allowRichtextArticleTools === true)
const BLOCK_EDITOR_PANEL_STORAGE_KEYS = {
  page: 'edge-cms-block-editor-panel-width:page',
  post: 'edge-cms-block-editor-panel-width:post',
}
const BLOCK_EDITOR_PANEL_DEFAULTS = {
  page: 26,
  post: 34,
}
const BLOCK_EDITOR_PANEL_MIN = 20

const createBlockProtectionDefaults = () => ({
  enabled: false,
  access: 'loggedIn',
  ruleId: '',
  unauthBehavior: 'hide',
  loginPromptTitle: 'Members only',
  loginPromptMessage: 'Log in to view this content.',
  loginPromptButtonLabel: 'Log In',
})

const normalizeBlockProtection = (value = {}, options = {}) => {
  const allowPaidPlan = options.allowPaidPlan !== false
  const next = {
    ...createBlockProtectionDefaults(),
    ...((value && typeof value === 'object') ? value : {}),
  }
  next.enabled = next.enabled === true
  next.access = next.access === 'paidPlan' ? 'paidPlan' : 'loggedIn'
  next.ruleId = String(next.ruleId || '').trim()
  next.unauthBehavior = PROTECTION_UNAUTH_BEHAVIORS.some(item => item.name === next.unauthBehavior)
    ? next.unauthBehavior
    : 'hide'
  next.loginPromptTitle = String(next.loginPromptTitle || '').trim() || 'Members only'
  next.loginPromptMessage = String(next.loginPromptMessage || '').trim() || 'Log in to view this content.'
  next.loginPromptButtonLabel = String(next.loginPromptButtonLabel || '').trim() || 'Log In'

  if (!allowPaidPlan) {
    next.access = 'loggedIn'
    next.ruleId = ''
  }
  else if (next.access !== 'paidPlan') {
    next.ruleId = ''
  }
  delete next.alternateBlockId
  return next
}

const resolveSiteRestrictedSettings = () => {
  const siteId = String(props.siteId || '').trim()
  if (!siteId)
    return {}
  const siteDoc = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites`]?.[siteId] || {}
  const restrictedContent = (siteDoc?.restrictedContent && typeof siteDoc.restrictedContent === 'object')
    ? siteDoc.restrictedContent
    : {}
  return restrictedContent
}

const resolveSiteAllowsSelfRegistration = () => {
  return resolveSiteRestrictedSettings()?.allowSelfRegistration !== false
}

function findMatchingBrace(str, startIdx) {
  let depth = 0
  let inString = false
  let quote = null
  let escape = false

  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i]
    if (inString) {
      if (escape) {
        escape = false
        continue
      }
      if (ch === '\\') {
        escape = true
        continue
      }
      if (ch === quote) {
        inString = false
        quote = null
      }
      continue
    }

    if (ch === '"' || ch === '\'') {
      inString = true
      quote = ch
      continue
    }
    if (ch === '{')
      depth++
    else if (ch === '}') {
      depth--
      if (depth === 0)
        return i
    }
  }

  return -1
}

const BLOCK_EDITOR_IGNORED_TAG_TYPES = new Set(['renderblocks'])
const shouldIgnoreTagType = (type) => {
  if (!type)
    return false
  return BLOCK_EDITOR_IGNORED_TAG_TYPES.has(String(type).toLowerCase())
}
const shouldIgnoreMeta = (meta) => {
  if (!meta)
    return false
  return shouldIgnoreTagType(meta.type)
}
const removeIgnoredMetaEntries = (obj) => {
  if (!obj)
    return
  for (const key of Object.keys(obj)) {
    if (shouldIgnoreMeta(obj[key]))
      delete obj[key]
  }
}

function extractFieldsInOrder(template) {
  if (!template || typeof template !== 'string')
    return []

  const fields = []
  const seen = new Set()

  const TAG_START_RE = /\{\{\{\#([A-Za-z0-9_-]+)\s*\{/g
  TAG_START_RE.lastIndex = 0

  for (;;) {
    const m = TAG_START_RE.exec(template)
    if (!m)
      break

    const type = m[1]
    if (shouldIgnoreTagType(type))
      continue
    const configStart = TAG_START_RE.lastIndex - 1
    if (configStart < 0 || template[configStart] !== '{')
      continue

    const configEnd = findMatchingBrace(template, configStart)
    if (configEnd === -1)
      continue

    const rawCfg = template.slice(configStart, configEnd + 1)
    const parsedCfg = safeParseTagConfig(rawCfg)

    let field = typeof parsedCfg?.field === 'string'
      ? parsedCfg.field.trim()
      : ''

    if (!field) {
      const fm = rawCfg.match(/["']?field["']?\s*:\s*["']([^"']+)["']/)
      field = fm?.[1]?.trim() || ''
    }

    if (field && !seen.has(field)) {
      fields.push(field)
      seen.add(field)
    }

    const closeTriple = template.indexOf('}}}', configEnd + 1)
    TAG_START_RE.lastIndex = closeTriple !== -1 ? closeTriple + 3 : configEnd + 1
  }

  return fields
}

const addOrderedField = (items, seen, field, index) => {
  const normalizedField = String(field || '').trim()
  if (!normalizedField || seen.has(normalizedField))
    return
  items.push({ field: normalizedField, index })
  seen.add(normalizedField)
}

const expressionMatchesTemplateV2Field = (expression, field) => {
  const expr = String(expression || '').trim()
  const key = String(field || '').trim()
  if (!expr || !key)
    return false
  if (expr === key || expr.startsWith(`${key}.`))
    return true

  const functionMatch = expr.match(/^[A-Za-z_$][\w$]*\s*\((.*)\)$/)
  if (!functionMatch)
    return false

  const firstArg = String(functionMatch[1] || '').split(',')[0]?.trim()
  return firstArg === key || firstArg?.startsWith(`${key}.`)
}

function extractTemplateV2FieldsInOrder(template, fields = []) {
  if (!template || typeof template !== 'string')
    return []

  const fieldSet = new Set(fields.map(field => String(field || '').trim()).filter(Boolean))
  const ordered = []
  const seen = new Set()

  const TAG_START_RE = /\{\{\{\#([A-Za-z0-9_-]+)\s*\{/g
  TAG_START_RE.lastIndex = 0
  for (;;) {
    const m = TAG_START_RE.exec(template)
    if (!m)
      break

    const type = String(m[1] || '').toLowerCase()
    if (shouldIgnoreTagType(type))
      continue

    const configStart = TAG_START_RE.lastIndex - 1
    if (configStart < 0 || template[configStart] !== '{')
      continue

    const configEnd = findMatchingBrace(template, configStart)
    if (configEnd === -1)
      continue

    const rawCfg = template.slice(configStart, configEnd + 1)
    const parsedCfg = safeParseTagConfig(rawCfg)
    const field = String(parsedCfg?.field || '').trim()
    if (fieldSet.has(field))
      addOrderedField(ordered, seen, field, m.index)

    const closeTriple = template.indexOf('}}}', configEnd + 1)
    TAG_START_RE.lastIndex = closeTriple !== -1 ? closeTriple + 3 : configEnd + 1
  }

  const forRe = /\{\{\#for\s+([A-Za-z_$][\w$]*)\s+in\s+([^}]+?)\s*\}\}/g
  for (;;) {
    const m = forRe.exec(template)
    if (!m)
      break

    const sourceExpression = String(m[2] || '').trim()
    const sourceMatch = sourceExpression.match(/^source\(\s*["']([^"']+)["']\s*\)$/)
    const field = sourceMatch?.[1] || sourceExpression
    if (fieldSet.has(field))
      addOrderedField(ordered, seen, field, m.index)
  }

  const tokenRe = /\{\{\s*([^{}#/][^{}]*?)\s*\}\}/g
  for (;;) {
    const m = tokenRe.exec(template)
    if (!m)
      break

    const expression = String(m[1] || '').trim()
    for (const field of fieldSet) {
      if (expressionMatchesTemplateV2Field(expression, field)) {
        addOrderedField(ordered, seen, field, m.index)
        break
      }
    }
  }

  return ordered
    .sort((a, b) => a.index - b.index)
    .map(item => item.field)
}

const modelValue = useVModel(props, 'modelValue', emit)
const blockFormRef = ref(null)
const previewContentEditorRef = ref(null)
const fieldEditorPreviewRef = ref(null)
// Prototype canvas: block content lives in the canvas iframe's document.
const resolvePreviewContentRoot = (root) => {
  const canvasRoot = root?.querySelector?.('iframe[data-cms-canvas]')?.contentDocument?.getElementById('cms-canvas-root')
  return canvasRoot || root
}
const editorSplitContainerRef = ref(null)
const activePreviewField = ref('')
const fieldEditorPreviewLoadedTick = ref(0)
const previewBlockRef = ref(null)
const previewToolbarRef = ref(null)
const previewToolbarPosition = ref(null)
const savedPreviewToolbarPosition = ref(null)
const previewToolbarDragging = ref(false)
const previewToolbarOverflow = ref(false)
const previewToolbarHovered = ref(false)
const previewToolbarFocused = ref(false)
const previewToolbarRaised = computed(() => previewToolbarOverflow.value && (previewToolbarHovered.value || previewToolbarFocused.value || previewToolbarDragging.value))
let stopPreviewToolbarDrag = () => {}
const sourceBlockDocId = computed(() => {
  const direct = String(modelValue.value?.blockId || '').trim()
  if (direct)
    return direct
  return String(props.blockId || '').trim()
})
const previewToolbarStorageKey = computed(() => {
  const uid = edgeFirebase?.user?.uid
  const orgPath = edgeGlobal.edgeState.organizationDocPath
  const blockId = sourceBlockDocId.value
  return (uid && orgPath && blockId)
    ? `edge:cms:preview-toolbar:v1:${JSON.stringify([uid, orgPath, blockId])}`
    : ''
})

const previewToolbarMetrics = () => {
  const surface = previewBlockRef.value
  const toolbar = previewToolbarRef.value
  if (!surface || !toolbar)
    return null
  const surfaceRect = surface.getBoundingClientRect()
  const toolbarRect = toolbar.getBoundingClientRect()
  const scaleX = surfaceRect.width / (surface.offsetWidth || surfaceRect.width) || 1
  const scaleY = surfaceRect.height / (surface.offsetHeight || surfaceRect.height) || scaleX
  const navHeight = surface.querySelector('.cms-nav-main, [data-cms-nav-main]')?.getBoundingClientRect().height || 0
  const height = Math.max(surface.clientHeight, navHeight / scaleY)
  const overlappingNavigation = [...surface.ownerDocument.querySelectorAll('.cms-nav-main, [data-cms-nav-main]')]
    .filter(nav => !surface.contains(nav))
    .map(nav => nav.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0 && rect.right > surfaceRect.left && rect.left < surfaceRect.right && rect.bottom > surfaceRect.top && rect.top < surfaceRect.bottom)
  return {
    left: surfaceRect.left,
    top: surfaceRect.top,
    x: (toolbarRect.left - surfaceRect.left) / scaleX,
    y: (toolbarRect.top - surfaceRect.top) / scaleY,
    scaleX,
    scaleY,
    toolbarWidth: toolbar.offsetWidth,
    toolbarHeight: toolbar.offsetHeight,
    height,
    overlappingNavigation,
    maxX: Math.max(0, surface.clientWidth - toolbar.offsetWidth),
    maxY: Math.max(0, height - toolbar.offsetHeight),
  }
}

const movePreviewToolbar = (x, y, metrics = previewToolbarMetrics()) => {
  if (!metrics)
    return
  const nextX = Math.max(0, Math.min(metrics.maxX, x))
  let nextY = Math.max(0, Math.min(metrics.maxY, y))
  for (const nav of metrics.overlappingNavigation) {
    const left = metrics.left + nextX * metrics.scaleX
    const top = metrics.top + nextY * metrics.scaleY
    if (left < nav.right && left + metrics.toolbarWidth * metrics.scaleX > nav.left && top < nav.bottom && top + metrics.toolbarHeight * metrics.scaleY > nav.top)
      nextY = (nav.bottom - metrics.top) / metrics.scaleY + 8
  }
  previewToolbarOverflow.value = nextY + metrics.toolbarHeight > metrics.height
  previewToolbarPosition.value = { x: nextX, y: nextY }
}

const initializePreviewToolbarPosition = (event) => {
  previewToolbarHovered.value = true
  if (previewToolbarDragging.value)
    return
  const metrics = previewToolbarMetrics()
  if (!metrics)
    return
  if (savedPreviewToolbarPosition.value) {
    movePreviewToolbar(savedPreviewToolbarPosition.value.x, savedPreviewToolbarPosition.value.y, metrics)
    return
  }
  movePreviewToolbar(
    (event.clientX - metrics.left) / metrics.scaleX + 12,
    (event.clientY - metrics.top) / metrics.scaleY + 12,
    metrics,
  )
}

const savePreviewToolbarPosition = () => {
  if (!previewToolbarStorageKey.value || !previewToolbarPosition.value)
    return
  savedPreviewToolbarPosition.value = { ...previewToolbarPosition.value }
  try {
    localStorage.setItem(previewToolbarStorageKey.value, JSON.stringify(savedPreviewToolbarPosition.value))
  }
  catch {}
}

watch(previewToolbarStorageKey, (key) => {
  stopPreviewToolbarDrag()
  previewToolbarPosition.value = null
  previewToolbarOverflow.value = false
  savedPreviewToolbarPosition.value = null
  if (!key)
    return
  try {
    const position = JSON.parse(localStorage.getItem(key))
    if (Number.isFinite(position?.x) && Number.isFinite(position?.y)) {
      savedPreviewToolbarPosition.value = { x: position.x, y: position.y }
      previewToolbarPosition.value = { ...savedPreviewToolbarPosition.value }
      movePreviewToolbar(position.x, position.y)
    }
  }
  catch {}
}, { immediate: true })

const previewToolbarStyle = computed(() => ({
  ...(previewToolbarPosition.value
    ? { left: `${previewToolbarPosition.value.x}px`, top: `${previewToolbarPosition.value.y}px`, right: 'auto', transform: 'none', translate: 'none' }
    : {}),
  ...(previewToolbarDragging.value ? { opacity: '1' } : {}),
  ...(previewToolbarRaised.value ? { zIndex: '10002' } : {}),
}))

const nudgePreviewToolbar = (x, y) => {
  const metrics = previewToolbarMetrics()
  if (!metrics)
    return
  const position = previewToolbarPosition.value || metrics
  movePreviewToolbar(position.x + x, position.y + y, metrics)
  savePreviewToolbarPosition()
}

const startPreviewToolbarDrag = (event) => {
  if (event.button !== 0)
    return
  const metrics = previewToolbarMetrics()
  if (!metrics)
    return
  stopPreviewToolbarDrag()
  const handle = event.currentTarget
  const doc = handle.ownerDocument
  const { clientX, clientY, pointerId } = event
  movePreviewToolbar(metrics.x, metrics.y, metrics)
  previewToolbarDragging.value = true
  handle.setPointerCapture(pointerId)
  let moved = false
  const onMove = (moveEvent) => {
    if (moveEvent.pointerId !== pointerId)
      return
    moved = true
    movePreviewToolbar(
      metrics.x + (moveEvent.clientX - clientX) / metrics.scaleX,
      metrics.y + (moveEvent.clientY - clientY) / metrics.scaleY,
    )
  }
  const onEnd = (endEvent) => {
    if (endEvent.pointerId === pointerId) {
      if (moved && endEvent.type === 'pointerup')
        savePreviewToolbarPosition()
      stopPreviewToolbarDrag()
    }
  }
  stopPreviewToolbarDrag = () => {
    doc.removeEventListener('pointermove', onMove)
    doc.removeEventListener('pointerup', onEnd)
    doc.removeEventListener('pointercancel', onEnd)
    if (handle.hasPointerCapture(pointerId))
      handle.releasePointerCapture(pointerId)
    previewToolbarDragging.value = false
    stopPreviewToolbarDrag = () => {}
  }
  doc.addEventListener('pointermove', onMove)
  doc.addEventListener('pointerup', onEnd)
  doc.addEventListener('pointercancel', onEnd)
}

watch([previewBlockRef, previewToolbarRef], ([surface, toolbar], _old, onCleanup) => {
  if (!surface || !toolbar)
    return
  const observer = new ResizeObserver(() => {
    const position = savedPreviewToolbarPosition.value || previewToolbarPosition.value
    if (position && !previewToolbarDragging.value)
      movePreviewToolbar(position.x, position.y)
  })
  observer.observe(surface)
  observer.observe(toolbar)
  surface.ownerDocument.querySelectorAll('.cms-nav-main, [data-cms-nav-main]').forEach(nav => observer.observe(nav))
  onCleanup(() => observer.disconnect())
})

const editorPanelRightWidth = ref(BLOCK_EDITOR_PANEL_DEFAULTS.page)
const editorPanelResizing = ref(false)
const editorPanelPointerMove = ref(null)
const editorPanelPointerUp = ref(null)
const aiDialogSpotlightTimer = ref(null)
const aiGenerateButtonSpotlightTimer = ref(null)

const state = reactive({
  open: false,
  useForCustomPost: false,
  editorMode: 'fields',
  previewViewport: 'full',
  previewScale: '100',
  previewAuthLoggedIn: true,
  draft: {},
  delete: false,
  meta: {},
  arrayItems: {},
  arrayAddPopoverOpenByField: {},
  arrayAddPopoverAllowCloseByField: {},
  reload: false,
  metaUpdate: {},
  afterLoad: false,
  imageOpen: false,
  imageOpenByField: {},
  publicationOpenByKey: {},
  aiDialogOpen: false,
  aiDialogSpotlightActive: false,
  aiGenerateButtonSpotlightActive: false,
  aiDialogSession: 0,
  aiInstructions: '',
  aiSelectedFields: {},
  aiGenerating: false,
  aiError: '',
  validationErrors: [],
  protectionDraft: createBlockProtectionDefaults(),
  protectionPanelOpen: false,
  blockContentDraft: '',
  blockContentDocId: '',
  // The library block this content editor opened: its unreleased draft
  // definition when there is one, otherwise the released one.
  blockContentSourceView: null,
  blockContentDraftRevision: null,
  blockContentBaseHash: null,
  blockChangedConflict: null,
  blockContentUpdating: false,
  blockContentError: '',
})

const showFieldEditorPreview = computed(() => props.editMode || !props.standalonePreview)
const isPostEditorContext = computed(() => props.allowRichtextImageTools === true)
const editorPanelStorageKey = computed(() => isPostEditorContext.value
  ? BLOCK_EDITOR_PANEL_STORAGE_KEYS.post
  : BLOCK_EDITOR_PANEL_STORAGE_KEYS.page)
const editorPanelDefaultWidth = computed(() => isPostEditorContext.value
  ? BLOCK_EDITOR_PANEL_DEFAULTS.post
  : BLOCK_EDITOR_PANEL_DEFAULTS.page)
const editorPanelMaxByLeftMin = computed(() => 100 - BLOCK_EDITOR_PANEL_MIN)
const effectiveEditorPanelMaxWidth = computed(() => editorPanelMaxByLeftMin.value)
const editorPanelGridTemplateColumns = computed(() => {
  const numeric = Number(editorPanelRightWidth.value) || editorPanelDefaultWidth.value
  const minClamped = Math.max(BLOCK_EDITOR_PANEL_MIN, numeric)
  const right = Math.min(effectiveEditorPanelMaxWidth.value, minClamped)
  return `minmax(0, 1fr) 12px minmax(320px, ${right}%)`
})

const clampEditorPanelRightWidth = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric))
    return editorPanelDefaultWidth.value
  const minClamped = Math.max(BLOCK_EDITOR_PANEL_MIN, numeric)
  return Math.min(effectiveEditorPanelMaxWidth.value, minClamped)
}

const persistEditorPanelWidth = () => {
  if (typeof window === 'undefined')
    return
  window.localStorage.setItem(editorPanelStorageKey.value, String(clampEditorPanelRightWidth(editorPanelRightWidth.value)))
}

const loadEditorPanelWidth = () => {
  if (typeof window === 'undefined') {
    editorPanelRightWidth.value = editorPanelDefaultWidth.value
    return
  }
  const raw = window.localStorage.getItem(editorPanelStorageKey.value)
  if (!raw) {
    editorPanelRightWidth.value = editorPanelDefaultWidth.value
    return
  }
  editorPanelRightWidth.value = clampEditorPanelRightWidth(Number.parseFloat(raw))
}

const nudgeEditorPanelWidth = (delta) => {
  editorPanelRightWidth.value = clampEditorPanelRightWidth(editorPanelRightWidth.value + delta)
  persistEditorPanelWidth()
}

const startEditorPanelResize = (event) => {
  if (!showFieldEditorPreview.value)
    return
  const container = editorSplitContainerRef.value
  if (!container)
    return
  event.preventDefault()
  const rect = container.getBoundingClientRect()
  if (!rect.width)
    return
  editorPanelResizing.value = true
  const onMove = (moveEvent) => {
    const relativeX = moveEvent.clientX - rect.left
    const leftPercent = (relativeX / rect.width) * 100
    const rightPercent = 100 - leftPercent
    editorPanelRightWidth.value = clampEditorPanelRightWidth(rightPercent)
  }
  const onUp = () => {
    editorPanelResizing.value = false
    persistEditorPanelWidth()
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    editorPanelPointerMove.value = null
    editorPanelPointerUp.value = null
  }
  editorPanelPointerMove.value = onMove
  editorPanelPointerUp.value = onUp
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

const INTERACTIVE_CLICK_SELECTOR = [
  '[data-cms-interactive]',
  '.cms-block-interactive',
  '.cms-nav-toggle',
  '.cms-nav-overlay',
  '.cms-nav-panel',
  '.cms-nav-close',
  '.cms-nav-link',
  '.cms-nav-folder-toggle',
  '.cms-nav-folder-menu',
  '[data-cms-nav-folder-toggle]',
  '[data-cms-nav-folder-menu]',
].join(', ')
const DEFAULT_INTERACTIVE_PREVIEW_ALLOW_SELECTOR = [
  '.cms-nav-toggle',
  '.cms-nav-close',
  '.cms-nav-overlay',
  '[data-cms-nav-toggle]',
  '[data-cms-nav-close]',
  '[data-cms-nav-overlay]',
].join(', ')
const EDITOR_CONTROL_CLICK_SELECTOR = [
  '[data-cms-block-control]',
  '[data-cms-block-ignore-editor-click]',
].join(', ')

const shouldAllowSuppressedInteractiveClick = (target) => {
  const selector = String(props.interactivePreviewAllowSelector || '').trim() || DEFAULT_INTERACTIVE_PREVIEW_ALLOW_SELECTOR
  return Boolean(selector && target?.closest?.(selector))
}

const hasFixedPositionInContent = computed(() => {
  const content = String(modelValue.value?.content || '')
  return /\bfixed\b/.test(content)
})

const hasNavigationContent = computed(() => {
  const content = String(modelValue.value?.content || '').toLowerCase()
  return content.includes('cms-nav-') || content.includes('data-cms-nav')
})

const normalizePreviewType = (value) => {
  return value === 'dark' ? 'dark' : 'light'
}

const normalizeBlockTypes = (value, { fallbackToPage = true } = {}) => {
  const hasExplicitTypeValue = !(
    value === undefined
    || value === null
    || value === ''
    || (Array.isArray(value) && value.length === 0)
  )
  const rawTypes = Array.isArray(value) ? value : [value]
  const normalized = rawTypes
    .map((typeValue) => {
      if (typeValue && typeof typeValue === 'object') {
        const objectValue = typeValue.name ?? typeValue.value ?? typeValue.title ?? typeValue.label ?? ''
        return String(objectValue || '')
      }
      return String(typeValue || '')
    })
    .map(typeValue => typeValue.trim().toLowerCase())
    .map((typeValue) => {
      if (typeValue === 'page')
        return 'Page'
      if (typeValue === 'post')
        return 'Post'
      return ''
    })
    .filter(Boolean)

  const uniqueNormalized = [...new Set(normalized)]
  if (!uniqueNormalized.length && fallbackToPage && !hasExplicitTypeValue)
    return ['Page']
  return uniqueNormalized
}

const resolvedPreviewType = computed(() => normalizePreviewType(modelValue.value?.previewType))
const sourceBlocksCollectionPath = computed(() => {
  const orgPath = String(edgeGlobal.edgeState.organizationDocPath || '').trim()
  return orgPath ? `${orgPath}/blocks` : ''
})

const hasObjectEntries = (value) => {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

const ensureSourceBlockSnapshot = async () => {
  const blockDocId = sourceBlockDocId.value
  const blocksPath = sourceBlocksCollectionPath.value
  if (!blockDocId || !blocksPath || edgeFirebase.data?.[blocksPath])
    return

  if (blockSourceSnapshotPending.value[blocksPath])
    return

  blockSourceSnapshotPending.value[blocksPath] = true
  try {
    await edgeFirebase.startSnapshot(blocksPath)
  }
  catch {
    // Non-blocking: the instance can still render its saved copy until the source block snapshot is available.
  }
  finally {
    blockSourceSnapshotPending.value[blocksPath] = false
  }
}

const OWN_DEFINITION_PREVIEW_IDS = new Set(['preview', 'history-preview'])
const isOwnDefinitionPreview = computed(() => props.standalonePreview && OWN_DEFINITION_PREVIEW_IDS.has(String(modelValue.value?.id || '')))

const loadSourceBlockDoc = async () => {
  if (isOwnDefinitionPreview.value)
    return modelValue.value || {}
  const blockDocId = sourceBlockDocId.value
  const blocksPath = sourceBlocksCollectionPath.value
  if (!blockDocId || !blocksPath)
    return null

  if (!edgeFirebase.data?.[blocksPath])
    await edgeFirebase.startSnapshot(blocksPath)

  return edgeFirebase.data?.[blocksPath]?.[blockDocId] || null
}

const inheritedPreviewType = computed(() => {
  const explicit = modelValue.value?.previewType
  if (explicit === 'light' || explicit === 'dark')
    return explicit
  const docId = sourceBlockDocId.value
  if (!docId)
    return null
  const blockDoc = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[docId]
  const inherited = blockDoc?.previewType
  return (inherited === 'light' || inherited === 'dark') ? inherited : null
})

const effectivePreviewType = computed(() => {
  return normalizePreviewType(inheritedPreviewType.value ?? resolvedPreviewType.value)
})

const canOpenFieldEditor = computed(() => props.editMode)
const canOpenPreviewContentEditor = computed(() => !props.editMode && props.allowPreviewContentEdit)
const canShowPreviewContentControl = computed(() => !props.editMode && !props.standalonePreview)
const canShowPreviewDevControls = computed(() => canOpenPreviewContentEditor.value)
const canShowPreviewToolbar = computed(() => canShowPreviewContentControl.value || canShowPreviewDevControls.value)
const canOpenEditor = computed(() => canOpenFieldEditor.value)
const resolvedEditorBlockTypes = computed(() => {
  const instanceTypes = normalizeBlockTypes(modelValue.value?.type, { fallbackToPage: false })
  if (instanceTypes.length)
    return instanceTypes

  const blockDocId = sourceBlockDocId.value
  if (!blockDocId)
    return ['Page']

  const blocksPath = `${edgeGlobal.edgeState.organizationDocPath}/blocks`
  const blockDoc = edgeFirebase.data?.[blocksPath]?.[blockDocId]
  const templateTypes = normalizeBlockTypes(blockDoc?.type, { fallbackToPage: false })
  if (templateTypes.length)
    return templateTypes
  return ['Page']
})
const isPageBlockEditor = computed(() => resolvedEditorBlockTypes.value.includes('Page'))
const siteRestrictedSettings = computed(() => {
  return resolveSiteRestrictedSettings()
})

const siteRestrictedPlanOptions = computed(() => {
  const restrictedContent = siteRestrictedSettings.value
  const plans = Array.isArray(restrictedContent?.rules) ? restrictedContent.rules : []
  return plans
    .map((item, index) => {
      const normalizedItem = (item && typeof item === 'object') ? item : {}
      const id = String(normalizedItem.id || normalizedItem.docId || `rule-${index + 1}`).trim()
      return {
        value: id,
        label: String(normalizedItem.name || id).trim() || id,
      }
    })
    .filter(item => item.value)
    .sort((a, b) => a.label.localeCompare(b.label))
})

const siteAllowsSelfRegistration = computed(() => {
  return siteRestrictedSettings.value?.allowSelfRegistration !== false
})

const protectionAccessModeOptions = computed(() => {
  if (siteAllowsSelfRegistration.value)
    return PROTECTION_ACCESS_MODES
  return PROTECTION_ACCESS_MODES.filter(item => item.name !== 'paidPlan')
})

const previewAuthToggleVisible = computed(() => {
  return Boolean(siteRestrictedSettings.value?.enabled)
})

const showProtectionEditor = computed(() => {
  return !props.standalonePreview && props.allowProtectionEditor && isPageBlockEditor.value
})
const normalizedProtection = computed(() => normalizeBlockProtection(modelValue.value?.protection, {
  allowPaidPlan: resolveSiteAllowsSelfRegistration(),
}))
const showProtectedEditOverlay = computed(() => {
  if (!props.editMode || !showProtectionEditor.value)
    return false
  return normalizedProtection.value.enabled
})
const isLoggedOutPreviewMode = computed(() => {
  return !props.editMode && !props.standalonePreview && props.previewAuthLoggedIn === false
})
const shouldHideForLoggedOutPreview = computed(() => {
  return isLoggedOutPreviewMode.value
    && normalizedProtection.value.enabled
    && normalizedProtection.value.unauthBehavior === 'hide'
})
const showProtectedLoggedOutPreviewOverlay = computed(() => {
  return isLoggedOutPreviewMode.value
    && normalizedProtection.value.enabled
    && normalizedProtection.value.unauthBehavior !== 'hide'
})
const protectionSelfSignupLabel = computed(() => siteAllowsSelfRegistration.value ? 'Yes' : 'No')
const protectionUnauthBehaviorLabel = computed(() => {
  return PROTECTION_UNAUTH_BEHAVIORS.find(item => item.name === normalizedProtection.value.unauthBehavior)?.title || 'Hide Block'
})
const protectionAccessLabel = computed(() => {
  if (normalizedProtection.value.access !== 'paidPlan')
    return 'Any Logged-In User'
  const selectedPlan = siteRestrictedPlanOptions.value.find(option => option.value === normalizedProtection.value.ruleId)
  return selectedPlan?.label ? `Paid Plan: ${selectedPlan.label}` : 'Paid Plan'
})

const shouldContainFixedPreview = computed(() => {
  return (props.editMode || props.containFixed) && hasFixedPositionInContent.value
})

const shouldDisableInteractivePreview = computed(() => {
  return props.editMode && props.disableInteractivePreviewInEdit
})

const blockWrapperClass = computed(() => ({
  'overflow-visible': shouldContainFixedPreview.value,
  'min-h-[88px]': props.editMode && shouldContainFixedPreview.value && shouldDisableInteractivePreview.value,
  'min-h-[calc(100vh-360px)]': props.editMode && shouldContainFixedPreview.value && !shouldDisableInteractivePreview.value,
  'z-[10000]': !props.editMode && hasNavigationContent.value,
  'z-30': shouldContainFixedPreview.value,
  'bg-white text-black': props.editMode && effectivePreviewType.value === 'light',
  'bg-neutral-950 text-neutral-50': props.editMode && effectivePreviewType.value === 'dark',
  'cms-nav-edit-static': shouldDisableInteractivePreview.value,
}))

const blockWrapperStyle = computed(() => {
  return {
    ...((shouldContainFixedPreview.value && props.editMode) ? { transform: 'translateZ(0)' } : {}),
    ...(previewToolbarRaised.value ? { isolation: 'auto', overflow: 'visible' } : {}),
  }
})

const isLightName = (value) => {
  if (!value)
    return false
  return String(value).toLowerCase().includes('light')
}

const previewBackgroundClass = value => (isLightName(value) ? 'bg-neutral-900/90' : 'bg-neutral-100')
const previewViewportOptions = [
  { id: 'full', label: 'Wild Width', width: '100%', icon: Maximize2 },
  { id: 'large', label: 'Large Screen', width: '1280px', icon: Monitor },
  { id: 'medium', label: 'Medium', width: '992px', icon: Tablet },
  { id: 'mobile', label: 'Mobile', width: '420px', icon: Smartphone },
]
const previewScaleOptions = [
  { name: '100', title: '100%' },
  { name: '75', title: '75%' },
  { name: '50', title: '50%' },
  { name: '25', title: '25%' },
]
const publicationEffectOptions = [
  { name: 'flip', title: 'Flip' },
  { name: 'slide', title: 'Slide' },
]
const selectedPreviewViewport = computed(() => previewViewportOptions.find(option => option.id === state.previewViewport) || previewViewportOptions[0])
const previewScaleValue = computed(() => {
  const parsed = Number.parseInt(String(state.previewScale || '100'), 10)
  if (!Number.isFinite(parsed) || parsed <= 0)
    return 100
  return parsed
})
const previewScaleMultiplier = computed(() => previewScaleValue.value / 100)
const previewAuthClass = computed(() => state.previewAuthLoggedIn ? 'cms-auth-preview-logged-in' : 'cms-auth-preview-logged-out')
const previewViewportStyle = computed(() => {
  const selected = selectedPreviewViewport.value
  if (!selected || selected.id === 'full')
    return { maxWidth: '100%' }
  return {
    width: '100%',
    maxWidth: selected.width,
    marginLeft: 'auto',
    marginRight: 'auto',
  }
})
const previewViewportContainStyle = computed(() => {
  return {
    ...(previewViewportStyle.value || {}),
    zoom: previewScaleMultiplier.value,
  }
})
const previewViewportMode = computed(() => {
  if (state.previewViewport === 'full')
    return 'auto'
  return state.previewViewport
})
const setPreviewViewport = (viewportId) => {
  state.previewViewport = viewportId
}
const setPreviewAuthMode = (loggedIn) => {
  state.previewAuthLoggedIn = loggedIn === true
}
const arrayImageDialogKey = (entryField, index, schemaField) => `${entryField}::${index}::${schemaField}`
const normalizeSelectedImageUrl = (url) => {
  if (typeof url === 'string')
    return url
  if (url && typeof url === 'object') {
    if (typeof url.url === 'string')
      return url.url
    const publicUrl = edgeGlobal.getImage(url, 'public')
    if (typeof publicUrl === 'string')
      return publicUrl
  }
  return ''
}
const setArrayImageValue = (entryField, index, schemaField, url) => {
  const list = state.draft?.[entryField]
  if (!Array.isArray(list) || !list[index] || typeof list[index] !== 'object')
    return
  list[index][schemaField] = normalizeSelectedImageUrl(url)
  state.imageOpenByField[arrayImageDialogKey(entryField, index, schemaField)] = false
}

const PLACEHOLDERS = {
  text: 'Lorem ipsum dolor sit amet.',
  textarea: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.',
  richtext: '<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>',
  image: 'https://imagedelivery.net/h7EjKG0X9kOxmLp41mxOng/f1f7f610-dfa9-4011-08a3-7a98d95e7500/thumbnail',
}

const BLOCK_CONTENT_SNIPPETS = [
  {
    label: 'Text Field',
    snippet: '{{{#text {"field": "fieldName", "value": "" }}}}',
    description: 'Simple text field placeholder',
  },
  {
    label: 'Text with Options',
    snippet: '{{{#text {"field":"fieldName","title":"Field Label","option":{"field":"fieldName","options":[{"title":"Option 1","name":"option1"},{"title":"Option 2","name":"option2"}],"optionsKey":"title","optionsValue":"name"},"value":"option1"}}}}',
    description: 'Text field with selectable options',
  },
  {
    label: 'Text Area',
    snippet: '{{{#textarea {"field": "fieldName", "value": "" }}}}',
    description: 'Textarea field placeholder',
  },
  {
    label: 'Rich Text',
    snippet: '{{{#richtext {"field": "content", "value": "" }}}}',
    description: 'Rich text field placeholder',
  },
  {
    label: 'Image',
    snippet: '{{{#image {"field": "imageField", "value": "", "tags": ["Backgrounds"] }}}}',
    description: 'Image field placeholder',
  },
  {
    label: 'Array (Basic)',
    snippet: `{{{#array {"field": "items", "value": [] }}}}
  <!-- iterate with {{item}} -->
{{{/array}}}`,
    description: 'Basic repeating array block',
  },
  {
    label: 'Subarray',
    snippet: `{{{#subarray:child {"field": "item.children", "limit": 0 }}}}
  {{child}}
{{{/subarray}}}`,
    description: 'Nested array inside an array item',
  },
  {
    label: 'Render Blocks',
    snippet: '{{{#renderBlocks {"field":"item"}}}}',
    description: 'Render block content from an object field',
  },
  {
    label: 'Post Content Example',
    snippet: `{{{#array {"field":"list","collection":{"path":"posts","uniqueKey":"{orgId}:{siteId}","order":[]},"queryOptions":[],"queryItems":{"name":"{routeLastSegment}"},"limit":1,"value":[]}}}}
  <article>
    <h2>{{item.name}}</h2>
    {{{#renderBlocks {"field":"item"}}}}
  </article>
{{{/array}}}`,
    description: 'Example loop for posts with rendered post blocks',
  },
  {
    label: 'If / Else',
    snippet: `{{{#if {"cond": "condition" }}}}
  <!-- content when condition is true -->
{{{#else}}}
  <!-- content when condition is false -->
{{{/if}}}`,
    description: 'Conditional block with optional else',
  },
]

const insertPreviewSnippet = (snippet) => {
  if (!snippet)
    return
  const editor = previewContentEditorRef.value
  if (!editor || typeof editor.insertSnippet !== 'function')
    return
  editor.insertSnippet(snippet)
}

const previewBlockDisplayName = computed(() => {
  const blockDocId = String(state.blockContentDocId || sourceBlockDocId.value || '').trim()
  const blockDoc = blockDocId
    ? edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[blockDocId]
    : null

  const candidates = [
    blockDoc?.name,
    modelValue.value?.name,
    state.blockContentDocId,
    sourceBlockDocId.value,
  ]
  const found = candidates.find(value => String(value || '').trim())
  return String(found || '').trim() || 'Block'
})

const ensureQueryItemsDefaults = (meta) => {
  Object.keys(meta || {}).forEach((key) => {
    const cfg = meta[key]
    if (!cfg?.queryOptions || cfg.queryOptions.length === 0)
      return

    if (!cfg.queryItems)
      cfg.queryItems = {}

    for (const option of cfg.queryOptions) {
      const hasField = Object.prototype.hasOwnProperty.call(cfg.queryItems, option.field)
      if (!hasField) {
        cfg.queryItems[option.field] = (cfg.collection?.path === 'posts' && option.field === 'tags') ? [] : null
      }
      else if (cfg.queryItems[option.field] === '') {
        // Normalize empty strings from older saves so "(none)" stays unset
        cfg.queryItems[option.field] = null
      }
    }
  })
}

const normalizePublicationEffect = (value) => {
  const effect = String(value || '').trim().toLowerCase()
  return publicationEffectOptions.some(option => option.name === effect) ? effect : 'flip'
}

const isPublicationFieldMeta = (meta) => {
  return meta?.type === 'publication' || meta?.option?.picker === 'publication'
}

const isPublicationPagesValue = (value) => {
  return !!value
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.keys(value).some(key => /^page-\d+$/i.test(String(key || '')))
}

const getPublicationPagesCount = (value) => {
  if (!isPublicationPagesValue(value))
    return 0
  return Object.keys(value).filter(key => /^page-\d+$/i.test(String(key || ''))).length
}

const getPublicationSelectionLabel = (value, label) => {
  const pageCount = getPublicationPagesCount(value)
  if (pageCount)
    return `${pageCount} page${pageCount === 1 ? '' : 's'} selected`
  if (value && typeof value === 'object')
    return `Select ${label}`
  return String(value || '').trim() || `Select ${label}`
}

const getPublicationVariantUrl = (pageData = {}) => {
  const variants = pageData?.variants || {}
  if (Array.isArray(variants)) {
    const urls = variants.map(url => String(url || '').trim()).filter(Boolean)
    return urls.find(url => url.includes('/thumbnail'))
      || urls.find(url => url.includes('/public'))
      || urls.find(url => url.includes('/highres'))
      || urls[0]
      || ''
  }
  if (variants && typeof variants === 'object') {
    return String(variants.thumbnail || variants.public || variants.highres || Object.values(variants).find(Boolean) || '').trim()
  }
  return ''
}

const getPublicationPreviewUrl = (value) => {
  if (!isPublicationPagesValue(value))
    return ''
  const firstPageKey = Object.keys(value)
    .filter(key => /^page-\d+$/i.test(String(key || '')))
    .sort((a, b) => Number(a.match(/(\d+)/)?.[1] || 0) - Number(b.match(/(\d+)/)?.[1] || 0))[0]
  return getPublicationVariantUrl(value[firstPageKey])
}

const sanitizeQueryItems = (meta) => {
  const cleaned = JSON.parse(JSON.stringify(meta || {}))
  for (const key of Object.keys(cleaned)) {
    const cfg = cleaned[key]
    if (isPublicationFieldMeta(cfg)) {
      cfg.effect = normalizePublicationEffect(cfg.effect)
      delete cfg.height
    }

    if (!cfg?.queryItems || typeof cfg.queryItems !== 'object')
      continue

    for (const field of Object.keys(cfg.queryItems)) {
      const value = cfg.queryItems[field]
      const isEmptyArray = Array.isArray(value) && value.length === 0
      if (value === null || value === '' || isEmptyArray) {
        delete cfg.queryItems[field]
      }
    }

    if (cfg.queryItems && Object.keys(cfg.queryItems).length === 0)
      delete cfg.queryItems
  }
  return cleaned
}

const setPublicationQuerySelection = (entryField, optionField, docId, item) => {
  const selectedValue = String(item?.slug || docId || '').trim()
  if (!state.meta?.[entryField])
    return

  if (!state.meta[entryField].queryItems || typeof state.meta[entryField].queryItems !== 'object')
    state.meta[entryField].queryItems = {}

  state.meta[entryField].queryItems[optionField] = selectedValue
  state.draft[entryField] = selectedValue ? [{ [optionField]: selectedValue }] : []
  state.publicationOpenByKey[`${entryField}:${optionField}`] = false
}

const setPublicationFieldSelection = (field, item) => {
  state.draft[field] = getPublicationPageOutputs(item)
  state.publicationOpenByKey[field] = false
}

const getOptionDefaultValue = (schemaItem) => {
  if (schemaItem?.value !== undefined && schemaItem?.value !== null && schemaItem?.value !== '')
    return schemaItem.value
  let option = {}
  if (schemaItem?.option && typeof schemaItem.option === 'object' && !Array.isArray(schemaItem.option))
    option = schemaItem.option
  const itemTitle = option.optionsKey || 'label'
  const itemValue = option.optionsValue || 'value'
  let firstOption = null
  if (Array.isArray(option.options)) {
    firstOption = option.options.find((item) => {
      if (typeof item === 'string')
        return item.trim()
      if (!item || typeof item !== 'object')
        return false
      const value = item[itemValue] ?? item.value ?? item.name ?? item.id ?? item[itemTitle]
      return String(value || '').trim()
    })
  }
  if (typeof firstOption === 'string')
    return firstOption.trim()
  if (firstOption && typeof firstOption === 'object') {
    const value = firstOption[itemValue] ?? firstOption.value ?? firstOption.name ?? firstOption.id ?? firstOption[itemTitle]
    return String(value || '').trim()
  }
  return ''
}

const resetArrayItems = (field, metaSource = null) => {
  const meta = metaSource || modelValue.value?.meta || {}
  const fieldMeta = meta?.[field]
  if (!state.arrayItems?.[field]) {
    state.arrayItems[field] = {}
  }
  for (const schemaItem of (fieldMeta?.schema || [])) {
    if (schemaItem.type === 'text') {
      state.arrayItems[field][schemaItem.field] = ''
    }
    else if (schemaItem.type === 'number') {
      state.arrayItems[field][schemaItem.field] = 0
    }
    else if (schemaItem.type === 'richtext') {
      state.arrayItems[field][schemaItem.field] = ''
    }
    else if (schemaItem.type === 'textarea') {
      state.arrayItems[field][schemaItem.field] = ''
    }
    else if (schemaItem.type === 'image') {
      state.arrayItems[field][schemaItem.field] = ''
    }
    else if (schemaItem.type === 'option') {
      state.arrayItems[field][schemaItem.field] = getOptionDefaultValue(schemaItem)
    }
  }
}

const TAG_START_RE = /\{\{\{\#([A-Za-z0-9_-]+)\s*\{/g

function* iterateTags(html) {
  TAG_START_RE.lastIndex = 0
  for (;;) {
    const m = TAG_START_RE.exec(html)
    if (!m)
      break

    const type = m[1]
    const tagStart = m.index
    if (BLOCK_EDITOR_IGNORED_TAG_TYPES.has(type.toLowerCase()))
      continue
    const configStart = TAG_START_RE.lastIndex - 1
    if (configStart < 0 || html[configStart] !== '{')
      continue

    const configEnd = findMatchingBrace(html, configStart)
    if (configEnd === -1)
      continue

    const rawCfg = html.slice(configStart, configEnd + 1)
    const closeTriple = html.indexOf('}}}', configEnd + 1)
    const tagEnd = closeTriple !== -1 ? closeTriple + 3 : configEnd + 1

    yield { type, rawCfg, tagStart, tagEnd }

    TAG_START_RE.lastIndex = tagEnd
  }
}

const parseBlockContentModel = (html) => {
  const values = {}
  const meta = {}
  if (!html)
    return { values, meta }

  for (const { type, rawCfg } of iterateTags(html)) {
    const cfg = safeParseTagConfig(rawCfg)
    if (!cfg || !cfg.field)
      continue

    const field = String(cfg.field)
    const title = cfg.title != null ? String(cfg.title) : ''
    const { value: _omitValue, field: _omitField, ...rest } = cfg
    meta[field] = { type, ...rest, title }
    if (type === 'publication') {
      meta[field].effect = normalizePublicationEffect(meta[field].effect)
      delete meta[field].height
    }

    let val = cfg.value
    if (type === 'image')
      val = !val ? PLACEHOLDERS.image : String(val)
    else if (type === 'publication')
      val = (val && typeof val === 'object') ? JSON.parse(JSON.stringify(val)) : String(val || '')
    else if (type === 'text')
      val = cfg.picker === 'link' ? String(val || '') : (!val ? PLACEHOLDERS.text : String(val))
    else if (type === 'array') {
      // Keep array fields empty by default instead of injecting placeholder content.
      val = Array.isArray(val) ? JSON.parse(JSON.stringify(val)) : []
    }
    else if (type === 'textarea')
      val = !val ? PLACEHOLDERS.textarea : String(val)
    else if (type === 'richtext')
      val = cfg.picker === 'video' ? String(val || '') : (!val ? PLACEHOLDERS.richtext : String(val))

    values[field] = val
  }

  return { values, meta }
}

const getLegacyAuthoredBlockModel = (blockData, instance) => {
  const authoredContent = String(blockData?.content || instance?.content || '')
  const parsed = parseBlockContentModel(authoredContent)
  return {
    values: {
      ...(blockData?.values || {}),
      ...(instance?.values || {}),
      ...(parsed.values || {}),
    },
    meta: {
      ...(blockData?.meta || {}),
      ...(instance?.meta || {}),
      ...(parsed.meta || {}),
    },
  }
}

const isTemplateV2BlockDoc = doc => Number(doc?.templateVersion) === 2
const hasLegacyInlineTags = content => /\{\{\{#[A-Za-z0-9_-]+\s*\{/.test(String(content || ''))
const hasTemplateV2EditorConfig = (doc) => {
  return hasObjectEntries(doc?.schema) || hasObjectEntries(doc?.dataSources)
}
const getBlockRenderMeta = (templateIsV2, sourceMeta = {}, instanceMeta = {}) => {
  if (templateIsV2)
    return { ...(instanceMeta || {}) }

  return {
    ...(sourceMeta || {}),
    ...(instanceMeta || {}),
  }
}
const isMalformedLegacyTemplateV2Doc = (doc) => {
  if (!isTemplateV2BlockDoc(doc))
    return false
  const source = `${String(doc?.template || '')}\n${String(doc?.content || '')}`
  return hasLegacyInlineTags(source) && !hasTemplateV2EditorConfig(doc)
}
const DATA_SOURCE_CONTROL_FIELD_PREFIX = '__dataSourceControl__'
const DATA_SOURCE_LIMIT_CONTROL_FIELD = '__limit'

const makeDataSourceControlField = (sourceName, controlField) => {
  return `${DATA_SOURCE_CONTROL_FIELD_PREFIX}${sourceName}__${controlField}`
}

const parseDataSourceControlField = (field) => {
  const value = String(field || '')
  if (!value.startsWith(DATA_SOURCE_CONTROL_FIELD_PREFIX))
    return null
  const remainder = value.slice(DATA_SOURCE_CONTROL_FIELD_PREFIX.length)
  const separatorIndex = remainder.indexOf('__')
  if (separatorIndex === -1)
    return null
  return {
    sourceName: remainder.slice(0, separatorIndex),
    controlField: remainder.slice(separatorIndex + 2),
  }
}

const titleFromFieldName = (field) => {
  return String(field || '')
    .replace(/[_-]+/g, ' ')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, char => char.toUpperCase())
}

const normalizeTemplateV2SchemaItem = (field, config = {}) => {
  let rawConfig = { type: String(config || 'text') }
  if (config && typeof config === 'object' && !Array.isArray(config))
    rawConfig = config
  const {
    value: _value,
    label,
    title,
    schema,
    ...rest
  } = rawConfig

  const normalized = {
    ...rest,
    type: rawConfig.type || rawConfig.value || 'text',
    title: title || label || '',
  }

  if (normalized.type === 'video') {
    normalized.type = 'richtext'
    normalized.picker = 'video'
  }
  if (normalized.type === 'link') {
    normalized.type = 'text'
    normalized.picker = 'link'
  }

  if (schema !== undefined)
    normalized.schema = normalizeTemplateV2ArraySchema(schema)

  return normalized
}

function normalizeTemplateV2ArraySchema(schema) {
  if (Array.isArray(schema)) {
    return schema
      .filter(item => item?.field)
      .map(item => ({
        field: String(item.field),
        ...normalizeTemplateV2SchemaItem(item.field, item),
      }))
  }

  if (schema && typeof schema === 'object') {
    return Object.entries(schema).map(([field, config]) => ({
      field,
      ...normalizeTemplateV2SchemaItem(field, config),
    }))
  }

  return []
}

const buildMetaFromTemplateV2Schema = (schema = {}) => {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema))
    return {}

  return Object.entries(schema).reduce((acc, [field, config]) => {
    acc[field] = normalizeTemplateV2SchemaItem(field, config)
    return acc
  }, {})
}

const buildMetaFromTemplateV2DataSourceControls = (dataSources = {}) => {
  if (!dataSources || typeof dataSources !== 'object' || Array.isArray(dataSources))
    return {}

  return Object.entries(dataSources).reduce((acc, [sourceName, sourceConfig]) => {
    const controls = sourceConfig?.controls

    if (controls && typeof controls === 'object' && !Array.isArray(controls)) {
      Object.entries(controls).forEach(([controlField, controlConfig]) => {
        const control = (controlConfig && typeof controlConfig === 'object' && !Array.isArray(controlConfig))
          ? controlConfig
          : { type: 'text' }
        const field = makeDataSourceControlField(sourceName, controlField)
        const controlType = String(control.type || '').trim().toLowerCase()
        const hasOptions = controlType !== 'text' && (Array.isArray(control.options) || typeof control.options === 'string')
        acc[field] = {
          type: hasOptions ? 'option' : (control.type === 'number' ? 'number' : 'text'),
          title: control.label || control.title || titleFromFieldName(controlField),
          placeholder: control.placeholder || '',
          dataSourceControl: {
            sourceName,
            field: controlField,
          },
        }
        if (hasOptions) {
          acc[field].option = {
            field,
            options: control.options || [],
            optionsKey: control.optionsKey || 'label',
            optionsValue: control.optionsValue || 'value',
            multiple: !!control.multiple,
          }
        }
      })
    }

    const sourceLimit = Number(sourceConfig?.limit)
    if (Number.isFinite(sourceLimit) && sourceLimit > 0 && sourceLimit !== 1) {
      const field = makeDataSourceControlField(sourceName, DATA_SOURCE_LIMIT_CONTROL_FIELD)
      acc[field] = {
        type: 'number',
        title: 'Limit',
        dataSourceControl: {
          sourceName,
          field: DATA_SOURCE_LIMIT_CONTROL_FIELD,
          target: 'limit',
        },
      }
    }

    return acc
  }, {})
}

const getTemplateV2DataSourceControlTarget = control => control?.target || (control?.field === DATA_SOURCE_LIMIT_CONTROL_FIELD ? 'limit' : 'queryItem')

const getDataSourceControlDefault = (dataSources, sourceName, controlField, target = 'queryItem', instanceMeta = {}) => {
  const instanceSourceMeta = instanceMeta?.[sourceName]
  if (target === 'limit') {
    if (instanceSourceMeta?.limit !== undefined)
      return edgeGlobal.dupObject(instanceSourceMeta.limit)
    const sourceLimit = dataSources?.[sourceName]?.limit
    return sourceLimit !== undefined ? edgeGlobal.dupObject(sourceLimit) : ''
  }
  const instanceQueryItemValue = instanceSourceMeta?.queryItems?.[controlField]
  if (instanceQueryItemValue !== undefined)
    return edgeGlobal.dupObject(instanceQueryItemValue)
  const queryItemValue = dataSources?.[sourceName]?.queryItems?.[controlField]
  if (queryItemValue !== undefined)
    return edgeGlobal.dupObject(queryItemValue)
  const controlValue = dataSources?.[sourceName]?.controls?.[controlField]?.value
  if (controlValue !== undefined)
    return edgeGlobal.dupObject(controlValue)
  return ''
}

const applyDataSourceControlDraftMeta = (meta = {}, draft = {}) => {
  const nextMeta = edgeGlobal.dupObject(meta || {})
  Object.entries(meta || {}).forEach(([field, fieldMeta]) => {
    const control = fieldMeta?.dataSourceControl || parseDataSourceControlField(field)
    if (!control?.sourceName || !control?.field)
      return
    if (!nextMeta[control.sourceName] || typeof nextMeta[control.sourceName] !== 'object' || Array.isArray(nextMeta[control.sourceName]))
      nextMeta[control.sourceName] = {}
    if (getTemplateV2DataSourceControlTarget(control) === 'limit') {
      nextMeta[control.sourceName].limit = edgeGlobal.dupObject(draft?.[field])
      return
    }
    if (!nextMeta[control.sourceName].queryItems || typeof nextMeta[control.sourceName].queryItems !== 'object' || Array.isArray(nextMeta[control.sourceName].queryItems))
      nextMeta[control.sourceName].queryItems = {}
    nextMeta[control.sourceName].queryItems[control.field] = edgeGlobal.dupObject(draft?.[field])
  })
  return nextMeta
}

const collectTemplateV2SchemaDefaults = (schema = {}) => {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema))
    return {}

  return Object.entries(schema).reduce((acc, [field, config]) => {
    if (config && typeof config === 'object' && Object.prototype.hasOwnProperty.call(config, 'value'))
      acc[field] = edgeGlobal.dupObject(config.value)
    else if (config?.type === 'array')
      acc[field] = []
    else
      acc[field] = ''
    return acc
  }, {})
}

const buildUpdatedBlockDocFromContent = (content, sourceDoc = {}) => {
  const parsed = parseBlockContentModel(content)
  const previousValues = sourceDoc?.values || {}
  const previousMeta = sourceDoc?.meta || {}
  const nextValues = {}
  const nextMeta = {}

  Object.keys(parsed.values || {}).forEach((field) => {
    if (previousValues[field] !== undefined)
      nextValues[field] = previousValues[field]
    else
      nextValues[field] = parsed.values[field]
  })

  Object.keys(parsed.meta || {}).forEach((field) => {
    if (previousMeta[field]) {
      nextMeta[field] = {
        ...previousMeta[field],
        ...parsed.meta[field],
      }
      if (isPublicationFieldMeta(nextMeta[field])) {
        nextMeta[field].effect = normalizePublicationEffect(previousMeta[field].effect ?? parsed.meta[field].effect)
        delete nextMeta[field].height
      }
    }
    else {
      nextMeta[field] = parsed.meta[field]
    }
  })

  return { values: nextValues, meta: nextMeta }
}

const blockContentSourceDoc = computed(() => {
  if (isOwnDefinitionPreview.value)
    return modelValue.value || {}
  const blockDocId = String(state.blockContentDocId || sourceBlockDocId.value || '').trim()
  if (!blockDocId)
    return null
  if (state.blockContentSourceView && state.blockContentDocId === blockDocId)
    return state.blockContentSourceView
  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[blockDocId] || null
})

const resolvedRenderBlock = computed(() => {
  const instance = modelValue.value || {}
  const sourceDoc = blockContentSourceDoc.value || {}
  const sourceIsV2 = isTemplateV2BlockDoc(sourceDoc) && !isMalformedLegacyTemplateV2Doc(sourceDoc)
  const templateIsV2 = (isTemplateV2BlockDoc(instance) && !isMalformedLegacyTemplateV2Doc(instance)) || sourceIsV2
  const templateVersion = templateIsV2 ? 2 : (Number(instance.templateVersion || sourceDoc.templateVersion) || 1)
  // Standalone previews of a specific version (the Block Editor's unsaved
  // work, a Block History snapshot) render their own definition, not the
  // library block's current one.
  const useSourceDefinition = sourceIsV2 && hasObjectEntries(sourceDoc) && !isOwnDefinitionPreview.value

  return {
    ...sourceDoc,
    ...instance,
    content: useSourceDefinition
      ? (sourceDoc.content || sourceDoc.template || '')
      : (instance.content || sourceDoc.content || sourceDoc.template || ''),
    templateVersion,
    template: useSourceDefinition
      ? (sourceDoc.template || '')
      : (instance.template || sourceDoc.template || ''),
    schema: useSourceDefinition
      ? (sourceDoc.schema || {})
      : (hasObjectEntries(instance.schema) ? instance.schema : (sourceDoc.schema || {})),
    dataSources: useSourceDefinition
      ? (sourceDoc.dataSources || {})
      : (hasObjectEntries(instance.dataSources) ? instance.dataSources : (sourceDoc.dataSources || {})),
    values: {
      ...(sourceDoc.values || {}),
      ...(instance.values || {}),
    },
    meta: getBlockRenderMeta(templateIsV2, sourceDoc.meta, instance.meta),
  }
})

// Display-only data for a custom type's detail preview. Field/source editing
// always continues to use the real instance and resolved definition.
const displayRenderBlock = computed(() => (props.customPostTypeDetail && modelValue.value?.useForCustomPost !== true)
  ? resolvedRenderBlock.value
  : (props.previewBlock || resolvedRenderBlock.value))
const customPostFieldsOwnedByEntry = computed(() => props.customPostTypeDetail && state.useForCustomPost)

const isOverrideBlockPreview = computed(() => {
  const instance = modelValue.value || {}
  if (props.standalonePreview && Object.prototype.hasOwnProperty.call(instance, 'isOverrideBlock'))
    return instance.isOverrideBlock === true

  const sourceDoc = blockContentSourceDoc.value
  if (sourceDoc && Object.prototype.hasOwnProperty.call(sourceDoc, 'isOverrideBlock'))
    return sourceDoc.isOverrideBlock === true

  return resolvedRenderBlock.value?.isOverrideBlock === true
})

const blockNameOverlayTopClass = computed(() => {
  return showProtectedEditOverlay.value ? 'top-9' : 'top-2'
})

const editorInstructionsHtml = computed(() => {
  const fromInstance = String(modelValue.value?.[BLOCK_INSTRUCTIONS_FIELD_KEY] || '').trim()
  if (fromInstance)
    return fromInstance
  const fromTemplate = String(blockContentSourceDoc.value?.[BLOCK_INSTRUCTIONS_FIELD_KEY] || '').trim()
  if (fromTemplate)
    return fromTemplate
  return ''
})

const hasEditorInstructions = computed(() => String(editorInstructionsHtml.value || '').trim().length > 0)

const extractAiInstructionText = (value) => {
  const raw = String(value || '').trim()
  if (!raw)
    return ''
  if (typeof document === 'undefined')
    return raw

  const container = document.createElement('div')
  container.innerHTML = raw
  return String(container.textContent || container.innerText || '').trim()
}

const aiInstructionsText = computed(() => {
  const fromInstance = extractAiInstructionText(modelValue.value?.[BLOCK_AI_INSTRUCTIONS_FIELD_KEY])
  if (fromInstance)
    return fromInstance
  const fromTemplate = extractAiInstructionText(blockContentSourceDoc.value?.[BLOCK_AI_INSTRUCTIONS_FIELD_KEY])
  if (fromTemplate)
    return fromTemplate
  return ''
})

const aiBlockInstructions = computed(() => {
  const normalized = aiInstructionsText.value
  return normalized.length > 4000 ? normalized.slice(0, 4000) : normalized
})

const buildAiInstructions = () => {
  const parts = []
  if (aiBlockInstructions.value)
    parts.push(`Block AI Instructions:\n${aiBlockInstructions.value}`)
  const visibleBlockInstructions = extractAiInstructionText(editorInstructionsHtml.value)
  if (visibleBlockInstructions)
    parts.push(`Block Instructions:\n${visibleBlockInstructions}`)
  if (String(state.aiInstructions || '').trim())
    parts.push(`User Instructions:\n${String(state.aiInstructions || '').trim()}`)
  return parts.join('\n\n')
}

const sitePostsCollectionPath = computed(() => {
  const siteId = String(props.siteId || '').trim()
  if (!siteId)
    return ''
  return `${edgeGlobal.edgeState.organizationDocPath}/sites/${siteId}/posts`
})

const sitePublishedPostsCollectionPath = computed(() => {
  const siteId = String(props.siteId || '').trim()
  if (!siteId)
    return ''
  return `${edgeGlobal.edgeState.organizationDocPath}/sites/${siteId}/published_posts`
})

const ensureSitePostSnapshots = async () => {
  const postsPath = sitePostsCollectionPath.value
  const publishedPostsPath = sitePublishedPostsCollectionPath.value
  if (!postsPath || !publishedPostsPath)
    return

  if (!edgeFirebase.data?.[postsPath])
    await edgeFirebase.startSnapshot(postsPath)
  if (!edgeFirebase.data?.[publishedPostsPath])
    await edgeFirebase.startSnapshot(publishedPostsPath)
}

watch(() => [edgeGlobal.edgeState.currentOrganization, props.siteId], async () => {
  await ensureSitePostSnapshots()
}, { immediate: true })

watch(() => [edgeGlobal.edgeState.currentOrganization, sourceBlockDocId.value], async () => {
  await ensureSourceBlockSnapshot()
}, { immediate: true })

const blockContentPreviewBlock = computed(() => {
  const content = String(state.blockContentDraft ?? '')
  const sourceDoc = blockContentSourceDoc.value || modelValue.value || {}
  const templateIsV2 = isTemplateV2BlockDoc(sourceDoc) && !isMalformedLegacyTemplateV2Doc(sourceDoc)
  const { values, meta } = templateIsV2
    ? {
        values: {
          ...(sourceDoc.values || {}),
          ...(modelValue.value?.values || {}),
        },
        meta: getBlockRenderMeta(templateIsV2, sourceDoc.meta, modelValue.value?.meta),
      }
    : buildUpdatedBlockDocFromContent(content, sourceDoc)
  const previewType = modelValue.value?.previewType ?? blockContentSourceDoc.value?.previewType
  return {
    id: modelValue.value?.id || 'preview-content',
    blockId: String(state.blockContentDocId || sourceBlockDocId.value || '').trim(),
    name: previewBlockDisplayName.value,
    previewType: normalizePreviewType(previewType),
    content,
    templateVersion: sourceDoc.templateVersion,
    template: templateIsV2 ? content : sourceDoc.template,
    schema: sourceDoc.schema,
    dataSources: sourceDoc.dataSources,
    values,
    meta,
    synced: !!sourceDoc?.synced,
  }
})

const previewContentSurfaceClass = computed(() => {
  const previewType = normalizePreviewType(blockContentPreviewBlock.value?.previewType)
  return previewType === 'light'
    ? 'bg-white text-black'
    : 'bg-neutral-950 text-neutral-50'
})

const previewContentCanvasClass = computed(() => {
  const content = String(blockContentPreviewBlock.value?.content || '')
  const hasFixedContent = /\bfixed\b/.test(content)
  return hasFixedContent ? 'min-h-[calc(100vh-380px)]' : 'min-h-[220px]'
})

const fieldEditorPreviewBlock = computed(() => {
  if (props.contentEditorAdapter?.preview) {
    const preview = props.contentEditorAdapter.preview(JSON.parse(JSON.stringify(state.draft || {})))
    return { ...preview, meta: { ...(preview?.meta || {}), ...state.meta } }
  }
  if (customPostFieldsOwnedByEntry.value && props.previewBlock)
    return JSON.parse(JSON.stringify(props.previewBlock))
  const dataSourceControlFields = Object.keys(state.meta || {}).filter(field => state.meta[field]?.dataSourceControl)
  const previewValues = JSON.parse(JSON.stringify(state.draft || {}))
  dataSourceControlFields.forEach((field) => {
    delete previewValues[field]
  })
  let previewMeta = sanitizeQueryItems(state.meta)
  previewMeta = applyDataSourceControlDraftMeta(previewMeta, state.draft)
  dataSourceControlFields.forEach((field) => {
    delete previewMeta[field]
  })
  previewMeta = sanitizeQueryItems(previewMeta)
  return {
    ...JSON.parse(JSON.stringify(resolvedRenderBlock.value || {})),
    previewType: effectivePreviewType.value,
    values: previewValues,
    meta: previewMeta,
  }
})

const isSingleRichtextOnlyFieldEditor = computed(() => {
  const meta = fieldEditorPreviewBlock.value?.meta || {}
  const entries = Object.entries(meta).filter(([_field, cfg]) => cfg && !shouldIgnoreMeta(cfg))
  return entries.length === 1 && entries[0]?.[1]?.type === 'richtext'
})

const selectedSiteRenderContext = computed(() => {
  const siteId = String(props.siteId || '').trim()
  if (!siteId)
    return null
  const siteDoc = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites`]?.[siteId]
  if (!siteDoc || typeof siteDoc !== 'object' || Array.isArray(siteDoc))
    return {
      siteId,
      docId: siteId,
      id: siteId,
    }
  return {
    ...edgeGlobal.dupObject(siteDoc),
    siteId,
    docId: siteDoc.docId || siteId,
    id: siteDoc.id || siteId,
  }
})

const effectiveRenderContext = computed(() => {
  if (props.renderContext && typeof props.renderContext === 'object' && !Array.isArray(props.renderContext))
    return props.renderContext
  return selectedSiteRenderContext.value
})
const fieldEditorRenderContext = computed(() => fieldEditorPreviewBlock.value?.renderContext || effectiveRenderContext.value)

const fieldEditorRenderValues = computed(() => {
  const baseValues = fieldEditorPreviewBlock.value?.values || {}
  if (!fieldEditorRenderContext.value)
    return baseValues

  return {
    ...fieldEditorRenderContext.value,
    renderBlocks: fieldEditorRenderContext.value,
    renderItem: fieldEditorRenderContext.value,
    ...baseValues,
  }
})

const fieldEditorPreviewSurfaceClass = computed(() => {
  return effectivePreviewType.value === 'light'
    ? 'bg-white text-black'
    : 'bg-neutral-950 text-neutral-50'
})

const fieldEditorPreviewCanvasClass = computed(() => {
  return hasFixedPositionInContent.value ? 'min-h-[calc(100vh-260px)]' : 'min-h-[220px]'
})

const clearActivePreviewHighlights = () => {
  const root = resolvePreviewContentRoot(fieldEditorPreviewRef.value)
  if (!root || typeof document === 'undefined')
    return

  root.querySelectorAll('[data-cms-preview-highlight="text"]').forEach((el) => {
    const parent = el.parentNode
    if (!parent)
      return
    while (el.firstChild)
      parent.insertBefore(el.firstChild, el)
    parent.removeChild(el)
  })

  root.querySelectorAll('[data-cms-preview-highlight="element"]').forEach((el) => {
    el.removeAttribute('data-cms-preview-highlight')
  })
}

const normalizeHighlightText = (value) => {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

const collectFieldRenderedOutputs = (field) => {
  const outputs = []
  const content = String(fieldEditorPreviewBlock.value?.content || '')
  const meta = fieldEditorPreviewBlock.value?.meta || {}
  const values = fieldEditorRenderValues.value || {}

  for (const { rawCfg, tagStart, tagEnd } of iterateTags(content)) {
    const cfg = safeParseTagConfig(rawCfg)
    if (!cfg?.field || String(cfg.field).trim() !== field)
      continue

    const snippet = content.slice(tagStart, tagEnd)
    try {
      const rendered = renderTemplate(snippet, values, meta)
      if (typeof rendered === 'string' && rendered.trim())
        outputs.push(rendered)
    }
    catch {}
  }

  return Array.from(new Set(outputs))
}

const collectFieldValueTargets = (field, fieldMeta) => {
  const textTargets = new Set()
  const mediaTargets = new Set()
  const rawValue = state.draft?.[field]

  if (fieldMeta?.type === 'image') {
    const mediaValue = String(rawValue || '').trim()
    if (mediaValue)
      mediaTargets.add(mediaValue)
    return { textTargets, mediaTargets }
  }

  if (fieldMeta?.type === 'richtext') {
    const container = document.createElement('div')
    container.innerHTML = String(rawValue || '')
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node) {
      const value = normalizeHighlightText(node.textContent)
      if (value.length >= 2)
        textTargets.add(value)
      node = walker.nextNode()
    }
    container.querySelectorAll('[src],[srcset],[style]').forEach((el) => {
      const src = String(el.getAttribute('src') || '').trim()
      const srcset = String(el.getAttribute('srcset') || '').trim()
      const style = String(el.getAttribute('style') || '').trim()
      if (src)
        mediaTargets.add(src)
      if (srcset)
        mediaTargets.add(srcset)
      if (style)
        mediaTargets.add(style)
    })
    return { textTargets, mediaTargets }
  }

  const textValue = normalizeHighlightText(rawValue)
  if (textValue.length >= 2)
    textTargets.add(textValue)
  return { textTargets, mediaTargets }
}

const buildHighlightTargets = (field, outputs, fieldMeta) => {
  const textTargets = new Set()
  const mediaTargets = new Set()
  const directTargets = collectFieldValueTargets(field, fieldMeta)

  directTargets.textTargets.forEach(target => textTargets.add(target))
  directTargets.mediaTargets.forEach(target => mediaTargets.add(target))

  outputs.forEach((output) => {
    const html = String(output || '')
    if (!html.trim())
      return

    if (fieldMeta?.type === 'image') {
      mediaTargets.add(html.trim())
      return
    }

    const container = document.createElement('div')
    container.innerHTML = html

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node) {
      const value = normalizeHighlightText(node.textContent)
      if (value.length >= 2)
        textTargets.add(value)
      node = walker.nextNode()
    }

    container.querySelectorAll('[src],[srcset],[style]').forEach((el) => {
      const src = String(el.getAttribute('src') || '').trim()
      const srcset = String(el.getAttribute('srcset') || '').trim()
      const style = String(el.getAttribute('style') || '').trim()
      if (src)
        mediaTargets.add(src)
      if (srcset)
        mediaTargets.add(srcset)
      if (style)
        mediaTargets.add(style)
    })
  })

  return {
    textTargets: Array.from(textTargets).sort((a, b) => b.length - a.length),
    mediaTargets: Array.from(mediaTargets),
  }
}

const wrapTextMatchesInPreview = (root, target) => {
  if (!target || target.trim().length < 3)
    return 0

  const textNodes = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node?.textContent?.trim())
        return NodeFilter.FILTER_REJECT
      if (node.parentElement?.closest?.('[data-cms-preview-highlight="text"]'))
        return NodeFilter.FILTER_REJECT
      if (node.parentElement?.closest?.('script,style,noscript'))
        return NodeFilter.FILTER_REJECT
      if (node.parentElement?.closest?.('[contenteditable="true"],.ProseMirror,.tiptap,.edge-shad-html-content'))
        return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })

  let current = walker.nextNode()
  while (current) {
    textNodes.push(current)
    current = walker.nextNode()
  }

  let matches = 0
  textNodes.forEach((textNode) => {
    let node = textNode
    while (node?.nodeType === Node.TEXT_NODE) {
      const value = String(node.textContent || '')
      const index = value.indexOf(target)
      if (index === -1)
        break

      if (index > 0)
        node = node.splitText(index)

      const tail = node.splitText(target.length)
      const mark = document.createElement('span')
      mark.setAttribute('data-cms-preview-highlight', 'text')
      node.parentNode?.insertBefore(mark, node)
      mark.appendChild(node)
      matches++
      node = tail
    }
  })

  return matches
}

const highlightElementTextMatches = (root, targets) => {
  let matches = 0
  if (!targets.length)
    return matches

  const elements = Array.from(root.querySelectorAll('*')).filter((el) => {
    if (el.closest('script,style,noscript'))
      return false
    if (el.closest('[contenteditable="true"],.ProseMirror,.tiptap,.edge-shad-html-content'))
      return false
    const text = normalizeHighlightText(el.textContent)
    return text.length >= 2
  })

  targets.forEach((target) => {
    const normalizedTarget = normalizeHighlightText(target)
    if (!normalizedTarget)
      return

    const candidates = elements.filter((el) => {
      const text = normalizeHighlightText(el.textContent)
      if (!text.includes(normalizedTarget))
        return false
      return !Array.from(el.children || []).some((child) => {
        return normalizeHighlightText(child.textContent).includes(normalizedTarget)
      })
    })

    candidates.forEach((el) => {
      el.setAttribute('data-cms-preview-highlight', 'element')
      matches++
    })
  })

  return matches
}

const highlightPreviewMediaMatches = (root, targets) => {
  let matches = 0
  if (!targets.length)
    return matches

  root.querySelectorAll('img, source, video, iframe, [style]').forEach((el) => {
    if (el.closest('[contenteditable="true"],.ProseMirror,.tiptap,.edge-shad-html-content'))
      return
    const src = String(el.getAttribute('src') || '').trim()
    const srcset = String(el.getAttribute('srcset') || '').trim()
    const style = String(el.getAttribute('style') || '').trim()
    if (targets.some(target => target && (src === target || srcset.includes(target) || style.includes(target)))) {
      el.setAttribute('data-cms-preview-highlight', 'element')
      matches++
    }
  })

  return matches
}

const syncActivePreviewHighlight = () => {
  clearActivePreviewHighlights()

  if (typeof document === 'undefined')
    return
  if (isSingleRichtextOnlyFieldEditor.value)
    return

  const field = String(activePreviewField.value || '').trim()
  if (!field)
    return

  const root = resolvePreviewContentRoot(fieldEditorPreviewRef.value)
  if (!root)
    return

  const fieldMeta = fieldEditorPreviewBlock.value?.meta?.[field]
  if (!fieldMeta || fieldMeta.type === 'array')
    return

  const outputs = collectFieldRenderedOutputs(field)
  if (!outputs.length && !state.draft?.[field])
    return

  const { textTargets, mediaTargets } = buildHighlightTargets(field, outputs, fieldMeta)
  let matchCount = 0

  textTargets.forEach((target) => {
    matchCount += wrapTextMatchesInPreview(root, target)
  })

  if (matchCount === 0)
    matchCount += highlightElementTextMatches(root, textTargets)

  matchCount += highlightPreviewMediaMatches(root, mediaTargets)

  if (matchCount > 0)
    return

  if (fieldMeta.type === 'image') {
    const directValue = String(state.draft?.[field] || '').trim()
    if (directValue)
      highlightPreviewMediaMatches(root, [directValue])
  }
}

const setActivePreviewField = (field) => {
  if (isSingleRichtextOnlyFieldEditor.value) {
    activePreviewField.value = ''
    clearActivePreviewHighlights()
    return
  }
  activePreviewField.value = String(field || '').trim()
}

const handleFieldEditorPreviewLoaded = () => {
  fieldEditorPreviewLoadedTick.value++
}

const clearAiGenerateButtonSpotlight = () => {
  if (aiGenerateButtonSpotlightTimer.value) {
    clearTimeout(aiGenerateButtonSpotlightTimer.value)
    aiGenerateButtonSpotlightTimer.value = null
  }
  state.aiGenerateButtonSpotlightActive = false
}

const triggerAiGenerateButtonSpotlight = () => {
  clearAiGenerateButtonSpotlight()
  state.aiGenerateButtonSpotlightActive = true
  aiGenerateButtonSpotlightTimer.value = setTimeout(() => {
    state.aiGenerateButtonSpotlightActive = false
    aiGenerateButtonSpotlightTimer.value = null
  }, 4000)
}

watch(editorPanelStorageKey, () => {
  loadEditorPanelWidth()
}, { immediate: true })

watch(
  () => [activePreviewField.value, fieldEditorPreviewLoadedTick.value, state.open, state.editorMode, showFieldEditorPreview.value, state.draft],
  async () => {
    await nextTick()
    if (!showFieldEditorPreview.value || !state.open || state.editorMode !== 'fields') {
      clearActivePreviewHighlights()
      return
    }
    syncActivePreviewHighlight()
  },
  { deep: true },
)

watch(() => state.open, (open) => {
  if (!open) {
    activePreviewField.value = ''
    clearActivePreviewHighlights()
  }
})

watch(
  () => [state.open, state.editorMode],
  ([open, editorMode], [prevOpen, prevEditorMode]) => {
    const enteringFields = open && editorMode === 'fields' && (!prevOpen || prevEditorMode !== 'fields')
    if (enteringFields) {
      triggerAiGenerateButtonSpotlight()
      return
    }
    if (!open || editorMode !== 'fields')
      clearAiGenerateButtonSpotlight()
  },
)

onBeforeUnmount(() => {
  stopPreviewToolbarDrag()
  if (editorPanelPointerMove.value)
    window.removeEventListener('pointermove', editorPanelPointerMove.value)
  if (editorPanelPointerUp.value)
    window.removeEventListener('pointerup', editorPanelPointerUp.value)
  if (aiDialogSpotlightTimer.value) {
    clearTimeout(aiDialogSpotlightTimer.value)
    aiDialogSpotlightTimer.value = null
  }
  if (aiGenerateButtonSpotlightTimer.value) {
    clearTimeout(aiGenerateButtonSpotlightTimer.value)
    aiGenerateButtonSpotlightTimer.value = null
  }
  clearActivePreviewHighlights()
})

const openPreviewContentEditor = async () => {
  const blockDocId = sourceBlockDocId.value
  if (!blockDocId)
    return

  const blocksPath = `${edgeGlobal.edgeState.organizationDocPath}/blocks`
  if (!edgeFirebase.data?.[blocksPath])
    await edgeFirebase.startSnapshot(blocksPath)

  // Edit the unreleased draft when there is one, so saving never drops it.
  let loaded = null
  try {
    loaded = await loadLibraryBlockForEditing({
      edgeFirebase,
      organizationDocPath: edgeGlobal.edgeState.organizationDocPath,
      blockId: blockDocId,
    })
  }
  catch {
    loaded = null
  }
  const blockData = loaded?.view
  if (!blockData) {
    state.blockContentError = 'Unable to load block content.'
    edgeFirebase?.toast?.error?.('Unable to load block content.')
    return
  }

  state.editorMode = 'content'
  state.blockContentDocId = blockDocId
  state.blockContentSourceView = blockData
  state.blockContentDraftRevision = loaded.draft ? loaded.stored.draftRevision : null
  state.blockContentBaseHash = loaded.baseHash
  const blockDataIsTemplateV2 = isTemplateV2BlockDoc(blockData) && !isMalformedLegacyTemplateV2Doc(blockData)
  state.blockContentDraft = String(blockDataIsTemplateV2
    ? (blockData.template || blockData.content || '')
    : (modelValue.value?.content || blockData.content || ''))
  state.blockContentError = ''
  state.blockContentUpdating = false
  state.validationErrors = []
  state.open = true
  state.afterLoad = true
}

// A save refused because the library block changed after the dialog loaded
// it; resolves true to replace the newer version.
let resolveBlockChangedPrompt = null
const confirmBlockChanged = details => new Promise((resolve) => {
  state.blockChangedConflict = { details, blockId: state.blockContentDocId, blockName: state.blockContentSourceView?.name || '' }
  resolveBlockChangedPrompt = resolve
})
const resolveBlockChanged = (confirmed) => {
  const resolve = resolveBlockChangedPrompt
  state.blockChangedConflict = null
  resolveBlockChangedPrompt = null
  resolve?.(confirmed === true)
}

// Saves the edited template as the library block's unreleased draft
// revision. No page changes, including this one, until the draft is released.
const updateBlockContent = async () => {
  if (state.blockContentUpdating)
    return
  const blockDocId = String(state.blockContentDocId || sourceBlockDocId.value || '').trim()
  if (!blockDocId)
    return

  const blockData = state.blockContentSourceView
    || edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[blockDocId]
    || {}
  const nextContent = String(state.blockContentDraft || '')
  const templateIsV2 = isTemplateV2BlockDoc(blockData) && !isMalformedLegacyTemplateV2Doc(blockData)
  const nextDoc = { ...edgeGlobal.dupObject(blockData), content: nextContent }
  if (templateIsV2) {
    nextDoc.templateVersion = 2
    nextDoc.template = nextContent
  }
  else {
    const { values, meta } = buildUpdatedBlockDocFromContent(nextContent, blockData)
    nextDoc.values = values
    nextDoc.meta = meta
  }

  state.blockContentError = ''
  state.blockContentUpdating = true
  try {
    const { view, revision, baseHash } = await saveWithBaseCheck({
      blockId: blockDocId,
      baseHash: state.blockContentBaseHash,
      confirm: confirmBlockChanged,
      save: base => saveLibraryBlockEdit({
        edgeFirebase,
        organizationDocPath: edgeGlobal.edgeState.organizationDocPath,
        orgId: edgeGlobal.edgeState.currentOrganization,
        blockId: blockDocId,
        nextDoc,
        source: 'page-editor',
        baseHash: base,
      }),
    })
    state.blockContentSourceView = view
    state.blockContentDraftRevision = revision.draftRevision ?? null
    state.blockContentBaseHash = baseHash
    if (revision.status === 'saved')
      edgeFirebase?.toast?.success?.(`Saved as unreleased changes to this library block (revision ${revision.draftRevision}). Pages, including this one, are unchanged until it's released.`)
    else if (revision.status === 'discarded')
      edgeFirebase?.toast?.success?.('The template matches the released block again, so its unreleased changes were discarded.')
    else
      edgeFirebase?.toast?.success?.('No template changes to save.')
    state.open = false
  }
  catch (error) {
    state.blockContentError = error?.message || 'Unable to save block content.'
    edgeFirebase?.toast?.error?.(state.blockContentError)
  }
  finally {
    state.blockContentUpdating = false
  }
}

const postContentOpen = ref(false)
const standalonePostContent = computed(() => {
  if (!props.allowPostContent)
    return null
  const fields = Object.entries(props.contentEditorAdapter?.schema || {})
  if (fields.length === 1 && fields[0][1]?.type === 'postContent') {
    const [name, field] = fields[0]
    return { name, label: field.label || 'Post Content' }
  }
  return null
})
const applyStandalonePostContent = (layout) => {
  const field = standalonePostContent.value?.name
  if (field) {
    modelValue.value = {
      ...modelValue.value,
      values: { ...props.contentEditorAdapter.values, [field]: layout },
    }
  }
  postContentOpen.value = false
}

const openEditor = async (event, options = {}) => {
  const allowPreviewFieldEditor = options?.allowPreviewFieldEditor === true && canShowPreviewContentControl.value
  if (!canOpenFieldEditor.value && !allowPreviewFieldEditor)
    return
  const target = event?.target
  const shouldSuppressClick = props.suppressInteractiveClicksExceptAllowed && !shouldAllowSuppressedInteractiveClick(target)
  if (target?.closest?.(EDITOR_CONTROL_CLICK_SELECTOR))
    return
  const shouldOverrideEditClicks = props.editMode && props.overrideClicksInEditMode
  if (shouldSuppressClick) {
    event?.preventDefault?.()
    event?.stopPropagation?.()
  }
  if (shouldOverrideEditClicks) {
    event?.preventDefault?.()
    event?.stopPropagation?.()
  }
  if (!shouldOverrideEditClicks && target?.closest?.(INTERACTIVE_CLICK_SELECTOR)) {
    if (!shouldSuppressClick) {
      return
    }
  }
  if (standalonePostContent.value) {
    postContentOpen.value = true
    return
  }
  let blockData = null
  if (props.contentEditorAdapter) {
    blockData = { ...modelValue.value, templateVersion: 2, schema: props.contentEditorAdapter.schema, values: props.contentEditorAdapter.values, dataSources: {} }
  }
  else {
    try {
      blockData = await loadSourceBlockDoc()
    }
    catch {
      blockData = null
    }
  }
  if (!blockData)
    blockData = modelValue.value || {}
  const templateIsV2 = (isTemplateV2BlockDoc(blockData) && !isMalformedLegacyTemplateV2Doc(blockData))
    || (isTemplateV2BlockDoc(modelValue.value) && !isMalformedLegacyTemplateV2Doc(modelValue.value))
  const legacyAuthoredModel = templateIsV2 ? { values: {}, meta: {} } : getLegacyAuthoredBlockModel(blockData, modelValue.value)
  const templateSchema = blockData?.schema || modelValue.value?.schema || {}
  const templateDataSources = blockData?.dataSources || modelValue.value?.dataSources || {}
  const templateMeta = templateIsV2
    ? {
        ...buildMetaFromTemplateV2Schema(templateSchema),
        ...buildMetaFromTemplateV2DataSourceControls(templateDataSources),
      }
    : (legacyAuthoredModel.meta || {})
  const storedMeta = modelValue.value?.meta || {}
  const mergedMeta = edgeGlobal.dupObject(templateMeta) || {}
  const schemaDefaults = templateIsV2 ? collectTemplateV2SchemaDefaults(templateSchema) : {}

  for (const key of Object.keys(mergedMeta)) {
    const storedField = storedMeta?.[key]
    if (!storedField || typeof storedField !== 'object')
      continue
    if (storedField.queryItems && typeof storedField.queryItems === 'object') {
      mergedMeta[key].queryItems = edgeGlobal.dupObject(storedField.queryItems)
    }
    if (storedField.limit !== undefined) {
      mergedMeta[key].limit = storedField.limit
    }
    if (isPublicationFieldMeta(mergedMeta[key])) {
      mergedMeta[key].effect = normalizePublicationEffect(storedField.effect ?? mergedMeta[key].effect)
      delete mergedMeta[key].height
    }
  }

  for (const key of Object.keys(mergedMeta || {})) {
    if (mergedMeta[key]?.type === 'array' && mergedMeta[key]?.schema) {
      if (!mergedMeta[key]?.api) {
        resetArrayItems(key, mergedMeta)
      }
    }
  }

  state.draft = JSON.parse(JSON.stringify(buildCmsBlockEditorDraftValues({
    schemaDefaults,
    legacyValues: templateIsV2 ? {} : legacyAuthoredModel.values,
    blockValues: blockData?.values,
    instanceValues: props.contentEditorAdapter?.values || modelValue.value?.values,
  })))
  if (templateIsV2) {
    Object.entries(mergedMeta).forEach(([field, fieldMeta]) => {
      const control = fieldMeta?.dataSourceControl
      if (!control?.sourceName || !control?.field)
        return
      state.draft[field] = getDataSourceControlDefault(
        templateDataSources,
        control.sourceName,
        control.field,
        getTemplateV2DataSourceControlTarget(control),
        storedMeta,
      )
    })
  }
  state.meta = JSON.parse(JSON.stringify(mergedMeta || {}))
  ensureQueryItemsDefaults(state.meta)
  removeIgnoredMetaEntries(state.meta)
  state.metaUpdate = edgeGlobal.dupObject(mergedMeta) || {}
  removeIgnoredMetaEntries(state.metaUpdate)
  if (!templateIsV2 && blockData?.values) {
    for (const key of Object.keys(blockData.values)) {
      if (!(key in state.draft)) {
        state.draft[key] = blockData.values[key]
      }
    }
  }
  if (!props.contentEditorAdapter)
    modelValue.value.blockUpdatedAt = new Date().toISOString()
  state.validationErrors = []
  state.protectionDraft = normalizeBlockProtection(modelValue.value?.protection, {
    allowPaidPlan: siteAllowsSelfRegistration.value,
  })
  state.useForCustomPost = modelValue.value?.useForCustomPost === true
  state.editorMode = 'fields'
  state.open = true
  state.afterLoad = true
}

const openPreviewFieldEditor = () => openEditor(null, { allowPreviewFieldEditor: true })

const getAuthoredFieldMeta = (field) => {
  const normalizedField = String(field || '').trim()
  if (!normalizedField)
    return null

  const blockData = isOwnDefinitionPreview.value ? modelValue.value : edgeFirebase.data[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[modelValue.value?.blockId]
  const authoredContent = String(blockData?.content || modelValue.value?.content || '').trim()
  if (!authoredContent)
    return null

  const parsed = parseBlockContentModel(authoredContent)
  return parsed?.meta?.[normalizedField] || null
}

const hasAuthoredLimit = (field) => {
  const authoredMeta = getAuthoredFieldMeta(field)
  return !!authoredMeta && Object.prototype.hasOwnProperty.call(authoredMeta, 'limit')
}

const isLimitOne = (field) => {
  const limit = Number(state.meta?.[field]?.limit)
  return Number.isFinite(limit) && limit === 1
}

const normalizeValidationNumber = (value) => {
  if (value === null || value === undefined || value === '')
    return null
  const parsed = Number(value)
  return Number.isNaN(parsed) ? null : parsed
}

const stringLength = (value) => {
  if (value === null || value === undefined)
    return 0
  return String(value).trim().length
}

const validateValueAgainstRules = (value, rules, label, typeHint) => {
  if (!rules || typeof rules !== 'object')
    return []

  const errors = []
  if (rules.required) {
    const isEmptyArray = Array.isArray(value) && value.length === 0
    const isEmptyString = typeof value === 'string' && stringLength(value) === 0
    if (value === null || value === undefined || isEmptyArray || isEmptyString) {
      errors.push(`${label} is required.`)
      return errors
    }
  }

  if (typeHint === 'number') {
    const numericValue = normalizeValidationNumber(value)
    if (numericValue !== null) {
      if (rules.min !== undefined && numericValue < rules.min)
        errors.push(`${label} must be at least ${rules.min}.`)
      if (rules.max !== undefined && numericValue > rules.max)
        errors.push(`${label} must be ${rules.max} or less.`)
    }
    return errors
  }

  const length = Array.isArray(value) ? value.length : stringLength(value)
  if (rules.min !== undefined && length < rules.min) {
    errors.push(`${label} must be at least ${rules.min} ${Array.isArray(value) ? 'items' : 'characters'}.`)
  }
  if (rules.max !== undefined && length > rules.max) {
    errors.push(`${label} must be ${rules.max} ${Array.isArray(value) ? 'items' : 'characters'} or less.`)
  }
  return errors
}

const orderedMeta = computed(() => {
  const metaObj = state.metaUpdate || {}
  const blockData = isOwnDefinitionPreview.value ? modelValue.value : edgeFirebase.data[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[modelValue.value?.blockId]
  const templateIsV2 = (isTemplateV2BlockDoc(blockData) && !isMalformedLegacyTemplateV2Doc(blockData))
    || (isTemplateV2BlockDoc(modelValue.value) && !isMalformedLegacyTemplateV2Doc(modelValue.value))
  const tpl = templateIsV2
    ? (blockData?.template || modelValue.value?.template || '')
    : (blockData?.content || modelValue.value?.content || '')
  const orderedFields = templateIsV2
    ? extractTemplateV2FieldsInOrder(unwrapPreparedPostTemplate(tpl), Object.keys(metaObj))
    : extractFieldsInOrder(tpl)

  return orderCmsBlockEditorMeta({
    meta: metaObj,
    orderedFields,
    includeUnreferenced: templateIsV2,
    shouldIgnore: shouldIgnoreMeta,
  })
})

const hasEditableArrayControls = (entry) => {
  if (!entry?.meta)
    return false

  // Manual arrays are editable through the schema/list UI.
  if (!entry.meta?.api && !entry.meta?.collection)
    return true

  const collectionPath = entry.meta?.collection?.path
  const supportsQueryControls = collectionPath !== 'post'
  const queryOptions = Array.isArray(entry.meta?.queryOptions) ? entry.meta.queryOptions : []
  const hasQueryOptions = supportsQueryControls && queryOptions.length > 0
  const hasLimitControl = supportsQueryControls && hasAuthoredLimit(entry.field) && !isLimitOne(entry.field)

  return hasQueryOptions || hasLimitControl
}

const editableMetaEntries = computed(() => {
  if (customPostFieldsOwnedByEntry.value)
    return []
  return orderedMeta.value.filter((entry) => {
    if (entry?.meta?.type === 'array')
      return hasEditableArrayControls(entry)
    return true
  })
})

const genTitleFromField = (field) => {
  if (field?.title)
    return field.title
  if (field?.meta?.title)
    return field.meta.title
  // Insert space before a capital only if it's followed by a lowercase
  return field.field
    // Insert space before a capital only if it's followed by a lowercase
    .replace('_', ' ')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, str => str.toUpperCase())
}

const collectValidationErrors = () => {
  const errors = []
  for (const entry of orderedMeta.value) {
    const label = genTitleFromField(entry)
    const value = state.draft?.[entry.field]

    if (entry.meta?.type === 'array' && !entry.meta?.api && !entry.meta?.collection) {
      const itemCount = Array.isArray(value) ? value.length : 0
      if (itemCount < 1) {
        errors.push(`${label} requires at least one item.`)
      }

      if (Array.isArray(value) && entry.meta?.schema) {
        value.forEach((item, index) => {
          for (const schemaItem of entry.meta.schema) {
            const itemLabel = `${label} ${index + 1} · ${genTitleFromField(schemaItem)}`
            const itemValue = item?.[schemaItem.field]
            errors.push(...validateValueAgainstRules(itemValue, schemaItem.validation, itemLabel, schemaItem.type))
          }
        })
      }
    }

    const topLevelErrors = validateValueAgainstRules(value, entry.meta?.validation, label, entry.meta?.type)
    errors.push(...topLevelErrors)
  }
  return errors
}

const save = () => {
  const validationErrors = customPostFieldsOwnedByEntry.value ? [] : collectValidationErrors()
  if (validationErrors.length) {
    state.validationErrors = validationErrors
    return
  }
  state.validationErrors = []
  const dataSourceControlFields = Object.keys(state.meta || {}).filter(field => state.meta[field]?.dataSourceControl)
  const draftValues = JSON.parse(JSON.stringify(state.draft))
  dataSourceControlFields.forEach((field) => {
    delete draftValues[field]
  })
  const updatedValues = draftValues
  let updatedMeta = sanitizeQueryItems(state.meta)
  updatedMeta = applyDataSourceControlDraftMeta(updatedMeta, state.draft)
  dataSourceControlFields.forEach((field) => {
    delete updatedMeta[field]
  })
  updatedMeta = sanitizeQueryItems(updatedMeta)
  const updated = {
    ...modelValue.value,
    ...(customPostFieldsOwnedByEntry.value ? {} : { values: updatedValues, meta: updatedMeta }),
    ...(props.customPostTypeDetail ? { useForCustomPost: state.useForCustomPost === true } : {}),
  }
  const normalizedProtection = normalizeBlockProtection(state.protectionDraft, {
    allowPaidPlan: siteAllowsSelfRegistration.value,
  })
  if (normalizedProtection.enabled)
    updated.protection = normalizedProtection
  else
    delete updated.protection
  modelValue.value = updated
  state.open = false
}

watch(siteAllowsSelfRegistration, (allowed) => {
  if (!allowed && state.protectionDraft.access === 'paidPlan') {
    state.protectionDraft.access = 'loggedIn'
    state.protectionDraft.ruleId = ''
  }
})

const aiFieldOptions = computed(() => {
  return editableMetaEntries.value
    .map(entry => ({
      id: entry.field,
      label: genTitleFromField(entry),
      type: entry.meta?.type || 'text',
      picker: entry.meta?.picker || '',
    }))
    .filter(option => option.type !== 'postContent' && option.type !== 'image' && option.type !== 'color' && option.picker !== 'video' && option.picker !== 'link' && !/url/i.test(option.id) && !/color/i.test(option.id))
})

const selectedAiFieldIds = computed(() => {
  return aiFieldOptions.value
    .filter(option => state.aiSelectedFields?.[option.id])
    .map(option => option.id)
})

const allAiFieldsSelected = computed({
  get: () => {
    if (!aiFieldOptions.value.length)
      return false
    return aiFieldOptions.value.every(option => state.aiSelectedFields?.[option.id])
  },
  set: (value) => {
    const next = {}
    aiFieldOptions.value.forEach((option) => {
      next[option.id] = value
    })
    state.aiSelectedFields = next
  },
})

const resetAiSelections = () => {
  const next = {}
  aiFieldOptions.value.forEach((option) => {
    next[option.id] = true
  })
  state.aiSelectedFields = next
}

const clearAiDialogSpotlightTimer = () => {
  if (!aiDialogSpotlightTimer.value)
    return
  clearTimeout(aiDialogSpotlightTimer.value)
  aiDialogSpotlightTimer.value = null
}

const triggerAiDialogSpotlight = () => {
  clearAiDialogSpotlightTimer()
  state.aiDialogSpotlightActive = false
  requestAnimationFrame(() => {
    state.aiDialogSpotlightActive = true
    aiDialogSpotlightTimer.value = setTimeout(() => {
      state.aiDialogSpotlightActive = false
      aiDialogSpotlightTimer.value = null
    }, 2200)
  })
}

const openAiDialog = () => {
  state.aiError = ''
  state.aiInstructions = ''
  state.aiDialogSession += 1
  resetAiSelections()
  state.aiDialogOpen = true
  triggerAiDialogSpotlight()
}

const closeAiDialog = () => {
  clearAiDialogSpotlightTimer()
  state.aiDialogSpotlightActive = false
  state.aiDialogOpen = false
}

const generateWithAi = async () => {
  if (state.aiGenerating)
    return
  const selectedFields = selectedAiFieldIds.value
  if (!selectedFields.length) {
    state.aiError = 'Select at least one field for AI generation.'
    return
  }

  state.aiGenerating = true
  state.aiError = ''

  try {
    const fields = aiFieldOptions.value.filter(option => selectedFields.includes(option.id))
    const currentValues = selectedFields.reduce((acc, field) => {
      acc[field] = state.draft?.[field]
      return acc
    }, {})
    const meta = selectedFields.reduce((acc, field) => {
      acc[field] = state.meta?.[field]
      return acc
    }, {})

    const response = await edgeFirebase.runFunction('cms-generateBlockFields', {
      orgId: edgeGlobal.edgeState.currentOrganization,
      uid: edgeFirebase?.user?.uid || '',
      blockId: modelValue.value?.blockId || props.blockId,
      blockName: modelValue.value?.name || '',
      content: modelValue.value?.content || '',
      instructions: buildAiInstructions(),
      fields,
      currentValues,
      meta,
    })

    const aiFields = response?.data?.fields || {}
    Object.keys(aiFields).forEach((field) => {
      if (selectedFields.includes(field)) {
        state.draft[field] = aiFields[field]
        blockFormRef.value?.setFieldValue?.(field, aiFields[field])
      }
    })

    const missingFields = selectedFields.filter(field => !(field in aiFields))
    if (missingFields.length) {
      state.aiError = `AI skipped: ${missingFields.join(', ')}`
      return
    }

    closeAiDialog()
  }
  catch (error) {
    console.error('Failed to generate block fields with AI', error)
    state.aiError = 'AI generation failed. Try again.'
  }
  finally {
    state.aiGenerating = false
  }
}
const setArrayAddPopoverOpen = (field, nextOpen) => {
  if (nextOpen) {
    state.arrayAddPopoverOpenByField[field] = true
    return
  }

  if (state.arrayAddPopoverAllowCloseByField[field]) {
    state.arrayAddPopoverOpenByField[field] = false
    state.arrayAddPopoverAllowCloseByField[field] = false
  }
}

const closeArrayAddPopover = (field) => {
  state.arrayAddPopoverAllowCloseByField[field] = true
  state.arrayAddPopoverOpenByField[field] = false
}

const addToArray = async (field) => {
  state.reload = true
  state.draft[field].push(JSON.parse(JSON.stringify(state.arrayItems[field])))
  resetArrayItems(field)
  closeArrayAddPopover(field)
  await nextTick()
  state.reload = false
}

const postsList = computed(() => {
  const postsCollectionPath = sitePostsCollectionPath.value
  return Object.values(edgeFirebase.data[postsCollectionPath] || {}).sort((a, b) => {
    if (a.publishDate && b.publishDate) {
      return new Date(b.publishDate).getTime() - new Date(a.publishDate).getTime()
    }
    return 0
  })
})
const getTagsFromPosts = computed(() => {
  const tagMap = new Map()
  postsList.value.forEach((post) => {
    if (Array.isArray(post.tags)) {
      post.tags.forEach((tag) => {
        if (tag && typeof tag === 'string' && !tagMap.has(tag)) {
          tagMap.set(tag, { name: tag, title: tag })
        }
      })
    }
  })
  return Array.from(tagMap.values()).sort((a, b) => a.title.localeCompare(b.title))
})
</script>

<template>
  <!-- data-cms-chrome: Hub editor controls; a page canvas scopes Hub CSS here. -->
  <div data-cms-chrome>
    <div
      v-if="!shouldHideForLoggedOutPreview"
      ref="previewBlockRef"
      :class="[{ 'cursor-pointer': canOpenEditor }, blockWrapperClass]"
      :style="blockWrapperStyle"
      class="relative group isolate"
      @pointerenter="initializePreviewToolbarPosition"
      @pointerleave="previewToolbarHovered = false"
      @focusin="previewToolbarFocused = true"
      @focusout="previewToolbarFocused = $event.currentTarget.contains($event.relatedTarget)"
      @click.capture="openEditor($event)"
    >
      <slot v-if="canShowPreviewToolbar" name="preview-edit-header" :open-editor="openPreviewFieldEditor" :post-content="!!standalonePostContent" />
      <!-- Content -->
      <div class="relative z-0" :class="props.editMode && props.overrideClicksInEditMode ? 'pointer-events-none' : ''">
        <edge-cms-block-api :draft-post-preview="props.draftPostPreview" :site-id="props.siteId" :route-last-segment="props.routeLastSegment" :theme="props.theme" :content="displayRenderBlock.content" :template-version="displayRenderBlock.templateVersion" :template="displayRenderBlock.template" :schema="displayRenderBlock.schema" :data-sources="displayRenderBlock.dataSources" :values="displayRenderBlock.values" :meta="displayRenderBlock.meta" :viewport-mode="props.viewportMode" :render-context="effectiveRenderContext" :standalone-preview="props.standalonePreview" :preview-auth-logged-in="props.previewAuthLoggedIn" />
      </div>
      <edge-cms-override-block-badge :is-override-block="isOverrideBlockPreview" />
      <div v-if="showProtectedEditOverlay" class="pointer-events-none absolute inset-0 z-[9998] bg-black/20">
        <div class="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-black/75 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-white">
          <LockKeyhole class="h-3.5 w-3.5" />
          Protected
        </div>
      </div>
      <div v-if="showProtectedLoggedOutPreviewOverlay" class="pointer-events-none absolute inset-0 z-[9998] bg-red-600/35">
        <div class="flex h-full w-full items-center justify-center p-4">
          <div class="max-w-[420px] rounded-lg border border-white/20 bg-black/75 px-4 py-3 text-center text-white shadow-lg">
            <div class="mb-2 flex items-center justify-center gap-2 text-sm font-semibold uppercase tracking-wide">
              <LockKeyhole class="h-4 w-4" />
              Protected Content
            </div>
            <div class="space-y-1 text-xs text-white/90">
              <div>Allow self signup: {{ protectionSelfSignupLabel }}</div>
              <div>Access: {{ protectionAccessLabel }}</div>
              <div>When not logged in: {{ protectionUnauthBehaviorLabel }}</div>
            </div>
          </div>
        </div>
      </div>
      <slot v-if="canShowPreviewToolbar && !$slots['preview-edit-header']" name="preview-edit-control" :open-editor="openPreviewFieldEditor">
        <div
          ref="previewToolbarRef"
          data-cms-block-control
          class="pointer-events-none absolute right-8 top-2 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100"
          :class="hasNavigationContent ? 'z-[10001]' : 'z-[9999]'"
          :style="previewToolbarStyle"
        >
          <div class="pointer-events-auto flex min-w-[180px] flex-col rounded-md border border-slate-300 bg-white/95 p-1 shadow-lg backdrop-blur dark:border-slate-700 dark:bg-slate-950/95">
            <button
              type="button"
              class="flex w-full min-w-0 cursor-grab touch-none select-none items-center justify-center gap-1 px-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-slate-500 active:cursor-grabbing dark:text-slate-400"
              aria-label="Move block edit controls"
              title="Drag to move edit controls. Arrow keys also move them."
              @pointerdown.stop.prevent="startPreviewToolbarDrag"
              @click.stop.prevent
              @keydown.left.stop.prevent="nudgePreviewToolbar(-16, 0)"
              @keydown.right.stop.prevent="nudgePreviewToolbar(16, 0)"
              @keydown.up.stop.prevent="nudgePreviewToolbar(0, -16)"
              @keydown.down.stop.prevent="nudgePreviewToolbar(0, 16)"
            >
              <GripVertical class="h-3 w-3 shrink-0" aria-hidden="true" />
              <span class="truncate">{{ previewBlockDisplayName }}</span>
            </button>
            <div class="flex w-full items-center justify-center gap-1 border-t border-slate-200 pt-1 dark:border-slate-800">
              <edge-shad-button
                v-if="canShowPreviewDevControls"
                type="button"
                size="sm"
                variant="ghost"
                class="h-7 px-2 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                @click.stop.prevent="openPreviewContentEditor"
              >
                <FilePen class="h-3.5 w-3.5" />
                Edit Block Template
              </edge-shad-button>
              <div
                v-if="canShowPreviewDevControls && canShowPreviewContentControl"
                class="h-5 w-px bg-slate-300 dark:bg-slate-700"
                aria-hidden="true"
              />
              <edge-shad-button
                v-if="canShowPreviewContentControl"
                type="button"
                size="sm"
                variant="ghost"
                class="h-7 px-2 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                :class="canShowPreviewDevControls ? '' : 'w-full justify-center'"
                @click.stop.prevent="openEditor(null, { allowPreviewFieldEditor: true })"
              >
                <Pencil class="h-3.5 w-3.5" />
                {{ canShowPreviewDevControls ? 'Edit Block Contents' : 'Edit Block' }}
              </edge-shad-button>
            </div>
          </div>
        </div>
      </slot>
      <!-- Shade blocks only when the preview is being used for layout editing. -->
      <div v-if="shouldDisableInteractivePreview" class="pointer-events-none absolute inset-0 bg-black/50 opacity-0 transition-opacity duration-200 group-hover:opacity-100 z-10" />

      <!-- Hover controls -->
      <div
        v-if="props.editMode"
        class="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200 z-20"
      >
        <div class="absolute left-2" :class="blockNameOverlayTopClass">
          <span class="inline-flex items-center rounded bg-black px-2 py-1 text-[11px] font-medium leading-none text-white">
            {{ previewBlockDisplayName }}
          </span>
        </div>

        <!-- Delete button top right -->
        <div v-if="props.allowDelete" data-cms-block-control class="pointer-events-auto absolute top-2 right-2">
          <edge-shad-button
            variant="destructive"
            size="icon"
            @click.stop.prevent="state.delete = true"
          >
            <Trash class="h-4 w-4" />
          </edge-shad-button>
        </div>

        <!-- Edit button centered -->
        <div class="flex items-center justify-center h-full">
          <!-- <edge-shad-button class="text-xl py-6 px-8" @click.stop.prevent="openEditor">
            <Pencil class="w-4 h-4 mr-1" />
            Edit
          </edge-shad-button> -->
        </div>
      </div>
    </div>
    <edge-cms-block-changed-dialog v-if="state.blockChangedConflict" :conflict="state.blockChangedConflict" @resolve="resolveBlockChanged" />
    <edge-shad-dialog v-model="state.delete">
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>Delete Block</DialogTitle>
        </DialogHeader>
        <DialogDescription>
          Are you sure you want to delete this block?
        </DialogDescription>
        <DialogFooter class="pt-2 flex justify-between">
          <edge-shad-button class="text-white bg-slate-800 hover:bg-slate-400" @click="state.delete = false">
            Cancel
          </edge-shad-button>
          <edge-shad-button variant="destructive" class="text-white w-full" @click="emit('delete', props.blockId); state.delete = false">
            Delete
          </edge-shad-button>
        </DialogFooter>
      </DialogContent>
    </edge-shad-dialog>

    <Dialog v-if="standalonePostContent" v-model:open="postContentOpen">
      <DialogContent class="flex max-h-[90dvh] w-11/12 flex-col sm:max-w-5xl">
        <edge-cms-post-content-editor
          v-if="postContentOpen"
          :label="standalonePostContent.label"
          :model-value="props.contentEditorAdapter.values[standalonePostContent.name]"
          :site="props.siteId"
          :theme="props.theme"
          @apply="applyStandalonePostContent"
          @cancel="postContentOpen = false"
        />
      </DialogContent>
    </Dialog>
    <Sheet v-model:open="state.open">
      <edge-cms-block-sheet-content
        v-if="state.afterLoad"
        :side="state.editorMode === 'content' ? 'left' : 'right'"
        class="flex h-full min-h-0 flex-col overflow-hidden bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-50"
        :class="state.editorMode === 'content' || showFieldEditorPreview
          ? 'w-full max-w-none sm:max-w-none md:max-w-none'
          : 'w-full md:w-1/2 max-w-none sm:max-w-none max-w-2xl'"
      >
        <template v-if="state.editorMode === 'content'">
          <SheetHeader>
            <div class="flex flex-col gap-2 pr-10">
              <div class="min-w-0">
                <SheetTitle>Edit Block Content: {{ previewBlockDisplayName }}</SheetTitle>
                <SheetDescription class="text-sm text-muted-foreground">
                  Edit this library block's template. Saving keeps it as unreleased changes: every
                  page, including this one, keeps the released version until it's released.
                </SheetDescription>
              </div>
            </div>
          </SheetHeader>
          <div class="px-6 pb-1 pt-3 flex h-[calc(100vh-116px)] flex-col gap-2 overflow-hidden">
            <div class="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-2 gap-3">
              <div class="min-h-0">
                <edge-cms-code-editor
                  ref="previewContentEditorRef"
                  v-model="state.blockContentDraft"
                  title="Block Content"
                  language="handlebars"
                  name="preview-block-content"
                  :enable-formatting="Number(blockContentPreviewBlock?.templateVersion) !== 2"
                  format-single-line-on-open
                  height="calc(100vh - 295px)"
                  class="h-full min-h-0"
                >
                  <template #end-actions>
                    <DropdownMenu>
                      <DropdownMenuTrigger as-child>
                        <edge-shad-button
                          type="button"
                          size="sm"
                          variant="outline"
                          class="h-8 px-2 text-[11px] uppercase tracking-wide"
                        >
                          Dynamic Content
                        </edge-shad-button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" class="w-72">
                        <DropdownMenuItem
                          v-for="snippet in BLOCK_CONTENT_SNIPPETS"
                          :key="snippet.label"
                          class="cursor-pointer flex-col items-start gap-0.5"
                          @click="insertPreviewSnippet(snippet.snippet)"
                        >
                          <span class="text-sm font-medium">{{ snippet.label }}</span>
                          <span class="text-xs text-muted-foreground whitespace-normal">{{ snippet.description }}</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </template>
                </edge-cms-code-editor>
              </div>
              <div class="min-h-0 rounded-md border border-border bg-card overflow-hidden flex flex-col">
                <div class="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/40">
                  <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Live Preview</span>
                  <div class="ml-auto flex shrink-0 items-center gap-2">
                    <div class="flex shrink-0 items-center gap-1 flex-nowrap">
                      <edge-shad-select
                        v-model="state.previewScale"
                        :items="previewScaleOptions"
                        placeholder="%"
                        class="w-[84px] shrink-0"
                        trigger-class="!h-7 min-h-7 px-2 py-1 text-xs"
                      />
                      <edge-shad-button
                        v-for="option in previewViewportOptions"
                        :key="option.id"
                        type="button"
                        size="icon"
                        variant="ghost"
                        class="h-7 w-7 shrink-0 text-xs border transition-colors"
                        :class="state.previewViewport === option.id ? 'bg-slate-700 text-white border-slate-700 shadow-sm dark:bg-slate-200 dark:text-slate-900 dark:border-slate-200' : 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-800'"
                        @click="setPreviewViewport(option.id)"
                      >
                        <component :is="option.icon" class="w-3.5 h-3.5" />
                      </edge-shad-button>
                    </div>
                    <label v-if="previewAuthToggleVisible" class="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md border border-slate-300 bg-white/90 px-2.5 py-1 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800">
                      <Checkbox
                        :model-value="!state.previewAuthLoggedIn"
                        aria-label="Block preview logged out"
                        @update:model-value="setPreviewAuthMode(!Boolean($event))"
                      />
                      Preview logged out
                    </label>
                  </div>
                </div>
                <div class="flex-1 min-h-0 overflow-y-auto p-3">
                  <div class="w-full mx-auto rounded-none overflow-visible" :style="previewViewportContainStyle">
                    <div class="relative overflow-visible rounded-none" :class="[previewContentSurfaceClass, previewContentCanvasClass, previewAuthClass]" style="transform: translateZ(0);">
                      <edge-cms-block-api
                        :draft-post-preview="props.draftPostPreview"
                        :site-id="props.siteId"
                        :route-last-segment="props.routeLastSegment"
                        :theme="props.theme"
                        :content="blockContentPreviewBlock.content"
                        :template-version="blockContentPreviewBlock.templateVersion"
                        :template="blockContentPreviewBlock.template"
                        :schema="blockContentPreviewBlock.schema"
                        :data-sources="blockContentPreviewBlock.dataSources"
                        :values="blockContentPreviewBlock.values"
                        :meta="blockContentPreviewBlock.meta"
                        :viewport-mode="previewViewportMode"
                        :render-context="effectiveRenderContext"
                        :standalone-preview="true"
                        :preview-auth-logged-in="state.previewAuthLoggedIn"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <Alert v-if="state.blockContentError" variant="destructive" class="mb-2">
              <AlertTitle>Save failed</AlertTitle>
              <AlertDescription class="text-sm">
                {{ state.blockContentError }}
              </AlertDescription>
            </Alert>
            <SheetFooter class="flex justify-between pt-1 pb-0">
              <edge-shad-button
                variant="destructive"
                class="text-white"
                :disabled="state.blockContentUpdating"
                @click="state.open = false"
              >
                Cancel
              </edge-shad-button>
              <edge-shad-button
                class="bg-slate-800 hover:bg-slate-400 w-full"
                :disabled="state.blockContentUpdating"
                @click="updateBlockContent"
              >
                <Loader2 v-if="state.blockContentUpdating" class="w-4 h-4 mr-2 animate-spin" />
                Save as unreleased changes
              </edge-shad-button>
            </SheetFooter>
          </div>
        </template>
        <template v-else>
          <SheetHeader>
            <div class="flex flex-col gap-3 pr-10 md:flex-row md:items-start md:justify-between">
              <div class="min-w-0">
                <SheetTitle>Edit Block</SheetTitle>
                <SheetDescription v-if="modelValue.synced" class="text-sm text-red-500">
                  This is a synced block. Changes made here will be reflected across all instances of this block on your site.
                </SheetDescription>
              </div>
              <edge-shad-button
                v-if="!customPostFieldsOwnedByEntry"
                type="button"
                size="sm"
                class="h-8 gap-2 md:self-start ai-generate-button"
                :class="{
                  'ai-generate-button--highlight': state.open && state.editorMode === 'fields',
                  'ai-generate-button--spotlight': state.aiGenerateButtonSpotlightActive,
                }"
                variant="outline"
                :disabled="!aiFieldOptions.length"
                @click="openAiDialog"
              >
                <Sparkles class="w-4 h-4" />
                Generate with AI
              </edge-shad-button>
            </div>
          </SheetHeader>

          <edge-shad-form ref="blockFormRef" :class="showFieldEditorPreview ? 'flex min-h-0 flex-1 flex-col' : ''">
            <div
              ref="editorSplitContainerRef"
              :class="showFieldEditorPreview ? 'grid min-h-0 flex-1 overflow-hidden px-6 pb-4 pt-3' : ''"
              :style="showFieldEditorPreview ? { gridTemplateColumns: editorPanelGridTemplateColumns } : undefined"
            >
              <div v-if="showFieldEditorPreview" class="min-h-0 rounded-md border border-border bg-card overflow-hidden flex flex-col">
                <div class="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/40">
                  <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Live Preview</span>
                  <div class="ml-auto flex shrink-0 items-center gap-2">
                    <div class="flex shrink-0 items-center gap-1 flex-nowrap">
                      <edge-shad-select
                        v-model="state.previewScale"
                        :items="previewScaleOptions"
                        placeholder="%"
                        class="w-[84px] shrink-0"
                        trigger-class="!h-7 min-h-7 px-2 py-1 text-xs"
                      />
                      <edge-shad-button
                        v-for="option in previewViewportOptions"
                        :key="option.id"
                        type="button"
                        size="icon"
                        variant="ghost"
                        class="h-7 w-7 shrink-0 text-xs border transition-colors"
                        :class="state.previewViewport === option.id ? 'bg-slate-700 text-white border-slate-700 shadow-sm dark:bg-slate-200 dark:text-slate-900 dark:border-slate-200' : 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-800'"
                        @click="setPreviewViewport(option.id)"
                      >
                        <component :is="option.icon" class="w-3.5 h-3.5" />
                      </edge-shad-button>
                    </div>
                    <label v-if="previewAuthToggleVisible" class="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md border border-slate-300 bg-white/90 px-2.5 py-1 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800">
                      <Checkbox
                        :model-value="!state.previewAuthLoggedIn"
                        aria-label="Block preview logged out"
                        @update:model-value="setPreviewAuthMode(!Boolean($event))"
                      />
                      Preview logged out
                    </label>
                  </div>
                </div>
                <div class="flex-1 min-h-0 overflow-y-auto p-3">
                  <div class="w-full mx-auto rounded-none overflow-visible" :style="previewViewportContainStyle">
                    <div ref="fieldEditorPreviewRef" class="relative overflow-visible rounded-none" :class="[fieldEditorPreviewSurfaceClass, fieldEditorPreviewCanvasClass, previewAuthClass]" style="transform: translateZ(0);">
                      <edge-cms-block-api
                        :draft-post-preview="props.draftPostPreview"
                        :site-id="props.siteId"
                        :route-last-segment="props.routeLastSegment"
                        :theme="props.theme"
                        :content="fieldEditorPreviewBlock.content"
                        :template-version="fieldEditorPreviewBlock.templateVersion"
                        :template="fieldEditorPreviewBlock.template"
                        :schema="fieldEditorPreviewBlock.schema"
                        :data-sources="fieldEditorPreviewBlock.dataSources"
                        :values="fieldEditorPreviewBlock.values"
                        :meta="fieldEditorPreviewBlock.meta"
                        :viewport-mode="previewViewportMode"
                        preview-fixed-min-height="calc(100vh - 360px)"
                        :render-context="fieldEditorRenderContext"
                        :standalone-preview="props.standalonePreview"
                        :preview-auth-logged-in="state.previewAuthLoggedIn"
                        @loaded="handleFieldEditorPreviewLoaded"
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div
                v-if="showFieldEditorPreview"
                class="relative flex h-full items-center justify-center cursor-col-resize"
                role="separator"
                aria-label="Resize editor panels"
                aria-orientation="vertical"
                tabindex="0"
                @pointerdown="startEditorPanelResize"
                @keydown.left.prevent="nudgeEditorPanelWidth(1)"
                @keydown.right.prevent="nudgeEditorPanelWidth(-1)"
              >
                <div class="h-full w-px bg-border/80" />
                <div class="absolute z-10 flex h-8 w-5 items-center justify-center rounded-md border border-border bg-card shadow-sm">
                  <GripVertical class="h-3.5 w-3.5 text-muted-foreground" />
                </div>
              </div>
              <div :class="showFieldEditorPreview ? 'min-h-0 flex flex-col overflow-hidden rounded-md border border-border bg-card' : ''">
                <div v-if="showFieldEditorPreview && editableMetaEntries.length > 0" class="shrink-0 border-b border-border bg-muted/30 px-4 py-2 text-[11px] font-medium text-muted-foreground">
                  Scroll this panel for more fields.
                </div>
                <div
                  :class="showFieldEditorPreview
                    ? 'flex-1 min-h-0 overflow-y-auto p-4 space-y-4'
                    : modelValue.synced
                      ? 'h-[calc(100vh-160px)] p-6 space-y-4 overflow-y-auto'
                      : 'h-[calc(100vh-130px)] p-6 space-y-4 overflow-y-auto'"
                >
                  <div v-if="showProtectionEditor" class="rounded-lg border border-border/60 bg-muted/20">
                    <button
                      type="button"
                      class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left"
                      @click="state.protectionPanelOpen = !state.protectionPanelOpen"
                    >
                      <div class="flex items-center gap-2">
                        <LockKeyhole v-if="state.protectionDraft.enabled" class="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        <LockOpen v-else class="h-4 w-4 text-muted-foreground" />
                        <span class="text-sm font-semibold text-foreground">Protect</span>
                      </div>
                      <div class="flex items-center gap-2">
                        <span class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          {{ state.protectionDraft.enabled ? 'Protected' : 'Public' }}
                        </span>
                        <ChevronDown
                          class="h-4 w-4 text-muted-foreground transition-transform"
                          :class="state.protectionPanelOpen ? 'rotate-180' : ''"
                        />
                      </div>
                    </button>

                    <div v-if="state.protectionPanelOpen" class="space-y-2 border-t border-border/60 p-3">
                      <edge-cms-boolean-card
                        v-model="state.protectionDraft.enabled"
                        name="block-protection-enabled"
                        label="Enable Protection"
                        checked-label="Protected"
                        unchecked-label="Public"
                        class="w-full"
                      />

                      <template v-if="state.protectionDraft.enabled">
                        <div class="grid gap-3 md:grid-cols-2">
                          <edge-shad-select
                            v-model="state.protectionDraft.access"
                            :items="protectionAccessModeOptions"
                            item-title="title"
                            item-value="name"
                            name="block-protection-access"
                            label="Access"
                          />
                          <edge-shad-select
                            v-model="state.protectionDraft.unauthBehavior"
                            :items="PROTECTION_UNAUTH_BEHAVIORS"
                            item-title="title"
                            item-value="name"
                            name="block-protection-unauth"
                            label="When Not Logged In"
                          />
                        </div>
                        <div v-if="!siteAllowsSelfRegistration" class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
                          Site-wide self registration is disabled, so paid plan access is not available.
                        </div>

                        <edge-shad-select
                          v-if="state.protectionDraft.access === 'paidPlan'"
                          v-model="state.protectionDraft.ruleId"
                          :items="siteRestrictedPlanOptions"
                          item-title="label"
                          item-value="value"
                          name="block-protection-plan"
                          label="Paid Access Plan"
                          placeholder="Select a plan"
                        />

                        <div v-if="state.protectionDraft.unauthBehavior === 'blurWithLoginPrompt'" class="space-y-3">
                          <edge-shad-input
                            v-model="state.protectionDraft.loginPromptTitle"
                            name="block-protection-login-prompt-title"
                            label="Prompt Title"
                            placeholder="Members only"
                          />
                          <edge-shad-textarea
                            v-model="state.protectionDraft.loginPromptMessage"
                            name="block-protection-login-prompt-message"
                            label="Prompt Message"
                            placeholder="Log in to view this content."
                          />
                          <edge-shad-input
                            v-model="state.protectionDraft.loginPromptButtonLabel"
                            name="block-protection-login-prompt-button-label"
                            label="Button Label"
                            placeholder="Log In"
                          />
                        </div>
                      </template>
                    </div>
                  </div>
                  <Alert v-if="hasEditorInstructions" variant="info">
                    <AlertTitle>Block Instructions</AlertTitle>
                    <AlertDescription class="text-sm">
                      <div class="prose prose-sm max-w-none" v-html="editorInstructionsHtml" />
                    </AlertDescription>
                  </Alert>
                  <edge-shad-checkbox v-if="props.customPostTypeDetail" v-model="state.useForCustomPost" name="use-for-custom-post" item-class="!mt-0">
                    <span class="block text-sm font-medium">Use for Post Editor</span>
                    <span class="block text-xs font-normal text-muted-foreground">Include this block in the entry form. Its content is edited separately for each post.</span>
                  </edge-shad-checkbox>
                  <Alert v-if="customPostFieldsOwnedByEntry" variant="info">
                    <AlertTitle>Content belongs to each post</AlertTitle>
                    <AlertDescription>The preview uses a sample post, or placeholders when no post exists. Edit these values from the site's custom-post content menu. Save this block and the page to keep the selection.</AlertDescription>
                  </Alert>
                  <Alert v-else-if="editableMetaEntries.length === 0" variant="info" :class="showFieldEditorPreview ? 'mb-4' : 'mt-4 mb-4'">
                    <AlertTitle>No editable fields found</AlertTitle>
                    <AlertDescription class="text-sm">
                      This block does not have any editable fields defined.
                    </AlertDescription>
                  </Alert>
                  <template v-for="entry in editableMetaEntries" :key="entry.field">
                    <div v-if="entry.meta.type === 'array'" @focusin="setActivePreviewField(entry.field)" @mousedown.capture="setActivePreviewField(entry.field)">
                      <div v-if="!entry.meta?.api && !entry.meta?.collection">
                        <div v-if="entry.meta?.schema">
                          <Card v-if="!state.reload" class="mb-4 bg-white shadow-sm border border-gray-200 p-4">
                            <CardHeader class="p-0 mb-2">
                              <div class="relative flex items-center p-2 justify-between sticky top-0 z-10 rounded border border-slate-300 bg-slate-200 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
                                <span class="text-lg font-semibold whitespace-nowrap pr-1"> {{ genTitleFromField(entry) }}</span>
                                <div class="flex w-full items-center">
                                  <div class="w-full border-t border-gray-300 dark:border-white/15" aria-hidden="true" />
                                  <edge-shad-button variant="text" class="text-xs h-[26px] text-slate-700 hover:text-slate-900 dark:text-slate-200 dark:hover:text-white" @click="state.editMode = !state.editMode">
                                    <Popover
                                      :open="!!state.arrayAddPopoverOpenByField[entry.field]"
                                      @update:open="(open) => setArrayAddPopoverOpen(entry.field, open)"
                                    >
                                      <PopoverTrigger as-child>
                                        <edge-shad-button
                                          variant="text"
                                          type="submit"
                                          class="bg-slate-300 text-slate-900 hover:bg-slate-400 text-xs h-[26px] dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600"
                                        >
                                          <Plus class="w-4 h-4" />
                                        </edge-shad-button>
                                      </PopoverTrigger>
                                      <PopoverContent align="start" class="!w-[calc(100vw-3rem)] md:!w-[calc(50vw-3rem)] max-w-none bg-slate-200 border-slate-300">
                                        <Card class="border-none shadow-none p-4 bg-transparent">
                                          <div class="mb-2 flex justify-end">
                                            <edge-shad-button
                                              type="button"
                                              variant="ghost"
                                              size="icon"
                                              class="h-7 w-7"
                                              @click="closeArrayAddPopover(entry.field)"
                                            >
                                              <X class="h-4 w-4" />
                                            </edge-shad-button>
                                          </div>
                                          <template v-for="schemaItem in entry.meta.schema" :key="schemaItem.field">
                                            <edge-cms-block-input
                                              v-model="state.arrayItems[entry.field][schemaItem.field]"
                                              :type="schemaItem.type"
                                              :field="schemaItem.field"
                                              :schema="schemaItem"
                                              :site="props.siteId"
                                              :show-richtext-image-toggle="showRichtextImageToggle"
                                              :show-richtext-article-tools="showRichtextArticleTools"
                                              :label="genTitleFromField(schemaItem)"
                                            />
                                          </template>
                                          <CardFooter class="mt-2 flex justify-end gap-2">
                                            <edge-shad-button
                                              type="button"
                                              variant="outline"
                                              class="text-xs h-[26px]"
                                              @click="closeArrayAddPopover(entry.field)"
                                            >
                                              Cancel
                                            </edge-shad-button>
                                            <edge-shad-button
                                              type="button"
                                              class="bg-slate-700 text-white hover:bg-slate-800 text-xs h-[26px] dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300"
                                              @click="addToArray(entry.field)"
                                            >
                                              Add Entry
                                            </edge-shad-button>
                                          </CardFooter>
                                        </Card>
                                      </PopoverContent>
                                    </Popover>
                                  </edge-shad-button>
                                </div>
                              </div>
                            </CardHeader>
                            <draggable
                              v-if="state.draft?.[entry.field] && state.draft[entry.field].length > 0"
                              v-model="state.draft[entry.field]"
                              handle=".handle"
                              item-key="index"
                            >
                              <template #item="{ element, index }">
                                <div :key="index" class="">
                                  <div class="flex w-full items-start gap-2 border-1 border-dotted py-1 mb-1">
                                    <div class="text-left px-2 shrink-0 pt-1">
                                      <Grip class="handle pointer" />
                                    </div>
                                    <div class="px-2 py-2 flex-1 min-w-0 flex flex-wrap gap-1">
                                      <template v-for="schemaItem in entry.meta.schema" :key="schemaItem.field">
                                        <Dialog v-if="schemaItem.type === 'image'" v-model:open="state.imageOpenByField[arrayImageDialogKey(entry.field, index, schemaItem.field)]">
                                          <DialogTrigger as-child>
                                            <Alert class="w-[200px] text-xs py-1 px-2 cursor-pointer hover:bg-primary hover:text-white">
                                              <AlertTitle>{{ genTitleFromField(schemaItem) }}</AlertTitle>
                                              <AlertDescription class="text-sm truncate max-w-[200px]">
                                                <div class="w-full flex justify-center">
                                                  <div
                                                    v-if="element[schemaItem.field]"
                                                    class="inline-flex h-8 min-w-8 max-w-[72px] items-center justify-center rounded border border-border px-1"
                                                    :class="previewBackgroundClass(element[schemaItem.field])"
                                                  >
                                                    <img
                                                      :src="element[schemaItem.field]"
                                                      class="max-h-7 w-auto max-w-full object-contain"
                                                    >
                                                  </div>
                                                  <span v-else class="inline-flex items-center gap-1 justify-center">
                                                    <ImagePlus class="h-3.5 w-3.5" />
                                                    Select Image
                                                  </span>
                                                </div>
                                              </AlertDescription>
                                            </Alert>
                                          </DialogTrigger>
                                          <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                                            <DialogHeader>
                                              <DialogTitle>Select Image</DialogTitle>
                                              <DialogDescription />
                                            </DialogHeader>
                                            <edge-cms-media-manager
                                              v-if="schemaItem?.tags && schemaItem.tags.length > 0"
                                              :site="props.siteId"
                                              :show-cms-site-filter="true"
                                              cms-site-only-title="Current Site"
                                              :select-mode="true"
                                              :default-tags="schemaItem.tags"
                                              :image-variant="schemaItem.variant || 'public'"
                                              @select="(url) => setArrayImageValue(entry.field, index, schemaItem.field, url)"
                                            />
                                            <edge-cms-media-manager
                                              v-else
                                              :site="props.siteId"
                                              :show-cms-site-filter="true"
                                              cms-site-only-title="Current Site"
                                              :select-mode="true"
                                              :image-variant="schemaItem.variant || 'public'"
                                              @select="(url) => setArrayImageValue(entry.field, index, schemaItem.field, url)"
                                            />
                                          </DialogContent>
                                        </Dialog>
                                        <Popover v-else>
                                          <PopoverTrigger as-child>
                                            <Alert class="w-[200px] text-xs py-1 px-2 cursor-pointer hover:bg-primary hover:text-white">
                                              <AlertTitle> {{ genTitleFromField(schemaItem) }}</AlertTitle>
                                              <AlertDescription class="text-sm truncate max-w-[200px]">
                                                {{ element[schemaItem.field] }}
                                              </AlertDescription>
                                            </Alert>
                                          </PopoverTrigger>
                                          <PopoverContent align="start" class="!w-[calc(100vw-3rem)] md:!w-[calc(50vw-3rem)] max-w-none">
                                            <Card class="border-none shadow-none p-4">
                                              <edge-cms-block-input
                                                v-model="element[schemaItem.field]"
                                                :type="schemaItem.type"
                                                :schema="schemaItem"
                                                :field="`${schemaItem.field}-${index}-entry`"
                                                :site="props.siteId"
                                                :show-richtext-image-toggle="showRichtextImageToggle"
                                                :show-richtext-article-tools="showRichtextArticleTools"
                                                :label="genTitleFromField(schemaItem)"
                                              />
                                            </Card>
                                          </PopoverContent>
                                        </Popover>
                                      </template>
                                    </div>
                                    <div class="text-left px-2 shrink-0 pt-1">
                                      <edge-shad-button
                                        variant="destructive"
                                        size="icon"
                                        class="h-6 w-6"
                                        @click="state.draft[entry.field].splice(index, 1)"
                                      >
                                        <Trash class="h-3.5 w-3.5" />
                                      </edge-shad-button>
                                    </div>
                                  </div>
                                </div>
                              </template>
                            </draggable>
                          </Card>
                        </div>
                        <edge-cms-block-input
                          v-else
                          v-model="state.draft[entry.field]"
                          :type="entry.meta.type"
                          :field="entry.field"
                          :schema="entry.meta"
                          :site="props.siteId"
                          :richtext-auto-height="editableMetaEntries.length === 1 && entry.meta?.type === 'richtext'"
                          :show-richtext-image-toggle="showRichtextImageToggle"
                          :show-richtext-article-tools="showRichtextArticleTools"
                          :allow-post-content="props.allowPostContent"
                          :label="genTitleFromField(entry)"
                          :placeholder="entry.meta?.placeholder || ''"
                        />
                      </div>
                      <div v-else>
                        <template v-if="entry.meta?.queryOptions">
                          <div v-for="option in entry.meta.queryOptions" :key="option.field" class="mb-2">
                            <edge-shad-input
                              v-if="option?.input === 'text'"
                              v-model="state.meta[entry.field].queryItems[option.field]"
                              :name="option.field"
                              :label="genTitleFromField(option)"
                              :placeholder="option?.placeholder || ''"
                            />
                            <edge-shad-select-tags
                              v-else-if="entry.meta?.collection?.path === 'posts' && option.field === 'tags'"
                              v-model="state.meta[entry.field].queryItems[option.field]"
                              :items="getTagsFromPosts"
                              :label="`${genTitleFromField(option)}`"
                              :name="option.field"
                              :placeholder="`Select ${genTitleFromField(option)}`"
                            />
                            <Dialog
                              v-else-if="option?.picker === 'publication'"
                              v-model:open="state.publicationOpenByKey[`${entry.field}:${option.field}`]"
                            >
                              <DialogTrigger as-child>
                                <edge-shad-button
                                  type="button"
                                  variant="outline"
                                  class="w-full justify-between"
                                >
                                  <span>{{ state.meta[entry.field].queryItems[option.field] || `Select ${genTitleFromField(option)}` }}</span>
                                  <span class="text-xs text-muted-foreground">Browse</span>
                                </edge-shad-button>
                              </DialogTrigger>
                              <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                                <DialogHeader>
                                  <DialogTitle>{{ genTitleFromField(option) }}</DialogTitle>
                                  <DialogDescription />
                                </DialogHeader>
                                <edge-cms-media-manager
                                  :site="props.siteId"
                                  :show-cms-site-filter="true"
                                  cms-site-only-title="Current Site"
                                  :select-mode="true"
                                  :include-files="true"
                                  :files-only="true"
                                  file-type-default="pub"
                                  emit-override="edgeMediaState.id"
                                  :hide-file-type-selector="true"
                                  @select="jobId => setPublicationQuerySelection(entry.field, option.field, jobId)"
                                />
                              </DialogContent>
                            </Dialog>
                            <edge-cms-options-select
                              v-else-if="entry.meta?.collection?.path !== 'post'"
                              v-model="state.meta[entry.field].queryItems[option.field]"
                              :option="option"
                              :name="`${entry.field}-${option.field}`"
                              :label="genTitleFromField(option)"
                              :multiple="option?.multiple || false"
                            />
                          </div>
                        </template>
                        <edge-shad-number
                          v-if="entry.meta?.collection?.path !== 'post' && hasAuthoredLimit(entry.field) && !isLimitOne(entry.field)"
                          v-model="state.meta[entry.field].limit"
                          name="limit"
                          label="Limit"
                        />
                      </div>
                    </div>
                    <div v-else-if="entry.meta?.type === 'image'" class="w-full" @focusin="setActivePreviewField(entry.field)" @mousedown.capture="setActivePreviewField(entry.field)">
                      <div class="mb-2 flex w-full items-center justify-between gap-2">
                        <span class="min-w-0 text-sm font-medium text-foreground">{{ genTitleFromField(entry) }}</span>
                        <edge-shad-button
                          v-if="state.draft[entry.field]"
                          type="button"
                          size="sm"
                          variant="ghost"
                          class="ml-auto h-6 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
                          :aria-label="`Clear ${genTitleFromField(entry)}`"
                          title="Clear this field without deleting the image from the media library"
                          @click.stop="state.draft[entry.field] = ''; state.imageOpenByField[entry.field] = false"
                        >
                          <X class="h-3 w-3" />Clear image
                        </edge-shad-button>
                      </div>
                      <div class="relative py-2 rounded-md flex items-center justify-center" :class="previewBackgroundClass(state.draft[entry.field])">
                        <div
                          class="w-full transition-opacity flex items-center justify-center z-10"
                          :class="state.draft[entry.field] ? 'absolute inset-0 h-full bg-black/80 opacity-0 hover:opacity-100 focus-within:opacity-100' : 'relative min-h-20'"
                        >
                          <Dialog v-model:open="state.imageOpenByField[entry.field]">
                            <DialogTrigger as-child>
                              <edge-shad-button type="button" variant="outline" class="bg-white text-black hover:bg-gray-200">
                                <ImagePlus class="h-5 w-5 mr-2" />
                                Select Image
                              </edge-shad-button>
                            </DialogTrigger>
                            <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                              <DialogHeader>
                                <DialogTitle>Select Image</DialogTitle>
                                <DialogDescription />
                              </DialogHeader>
                              <edge-cms-media-manager
                                v-if="entry.meta?.tags && entry.meta.tags.length > 0"
                                :site="props.siteId"
                                :show-cms-site-filter="true"
                                cms-site-only-title="Current Site"
                                :select-mode="true"
                                :default-tags="entry.meta.tags"
                                :image-variant="entry.meta.variant || 'public'"
                                @select="(url) => { state.draft[entry.field] = url; state.imageOpenByField[entry.field] = false }"
                              />
                              <edge-cms-media-manager
                                v-else
                                :site="props.siteId"
                                :show-cms-site-filter="true"
                                cms-site-only-title="Current Site"
                                :select-mode="true"
                                :image-variant="entry.meta.variant || 'public'"
                                @select="(url) => { state.draft[entry.field] = url; state.imageOpenByField[entry.field] = false }"
                              />
                            </DialogContent>
                          </Dialog>
                        </div>
                        <img
                          v-if="state.draft[entry.field]"
                          :src="state.draft[entry.field]"
                          class="max-h-40 max-w-full h-auto w-auto object-contain"
                        >
                      </div>
                    </div>
                    <div v-else-if="entry.meta?.type === 'publication'" @focusin="setActivePreviewField(entry.field)" @mousedown.capture="setActivePreviewField(entry.field)">
                      <div class="space-y-3">
                        <div class="text-sm font-medium text-foreground">
                          {{ genTitleFromField(entry) }}
                        </div>
                        <div class="relative min-h-36 rounded-md border border-border bg-neutral-100 py-3 flex items-center justify-center overflow-hidden">
                          <div class="bg-black/80 absolute left-0 top-0 w-full h-full opacity-0 hover:opacity-100 transition-opacity flex items-center justify-center z-10 cursor-pointer">
                            <Dialog
                              v-model:open="state.publicationOpenByKey[entry.field]"
                            >
                              <DialogTrigger as-child>
                                <edge-shad-button variant="outline" class="bg-white text-black hover:bg-gray-200">
                                  <ImagePlus class="h-5 w-5 mr-2" />
                                  Browse
                                </edge-shad-button>
                              </DialogTrigger>
                              <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                                <DialogHeader>
                                  <DialogTitle>{{ genTitleFromField(entry) }}</DialogTitle>
                                  <DialogDescription />
                                </DialogHeader>
                                <edge-cms-media-manager
                                  :site="props.siteId"
                                  :show-cms-site-filter="true"
                                  cms-site-only-title="Current Site"
                                  :select-mode="true"
                                  :include-files="true"
                                  :files-only="true"
                                  file-type-default="pub"
                                  :hide-file-type-selector="true"
                                  @select="(_value, item) => setPublicationFieldSelection(entry.field, item)"
                                />
                              </DialogContent>
                            </Dialog>
                          </div>
                          <img
                            v-if="getPublicationPreviewUrl(state.draft[entry.field])"
                            :src="getPublicationPreviewUrl(state.draft[entry.field])"
                            class="max-h-40 max-w-full h-auto w-auto object-contain"
                          >
                          <div v-else class="text-sm text-muted-foreground">
                            {{ getPublicationSelectionLabel(state.draft[entry.field], genTitleFromField(entry)) }}
                          </div>
                          <div
                            v-if="getPublicationPagesCount(state.draft[entry.field])"
                            class="absolute bottom-2 left-2 rounded-md bg-slate-900/85 px-2 py-1 text-[10px] font-semibold text-white shadow-sm"
                          >
                            {{ getPublicationSelectionLabel(state.draft[entry.field], genTitleFromField(entry)) }}
                          </div>
                        </div>
                        <edge-shad-select
                          v-model="state.meta[entry.field].effect"
                          :items="publicationEffectOptions"
                          :name="`${entry.field}Effect`"
                          label="Effect"
                        />
                      </div>
                    </div>
                    <div v-else-if="entry.meta?.option" @focusin="setActivePreviewField(entry.field)" @mousedown.capture="setActivePreviewField(entry.field)">
                      <div v-if="entry.meta.option?.picker === 'publication'" class="space-y-3">
                        <div class="text-sm font-medium text-foreground">
                          {{ genTitleFromField(entry) }}
                        </div>
                        <div class="relative min-h-36 rounded-md border border-border bg-neutral-100 py-3 flex items-center justify-center overflow-hidden">
                          <div class="bg-black/80 absolute left-0 top-0 w-full h-full opacity-0 hover:opacity-100 transition-opacity flex items-center justify-center z-10 cursor-pointer">
                            <Dialog
                              v-model:open="state.publicationOpenByKey[entry.field]"
                            >
                              <DialogTrigger as-child>
                                <edge-shad-button variant="outline" class="bg-white text-black hover:bg-gray-200">
                                  <ImagePlus class="h-5 w-5 mr-2" />
                                  Browse
                                </edge-shad-button>
                              </DialogTrigger>
                              <DialogContent class="w-full max-w-[1200px] max-h-[80vh] overflow-hidden">
                                <DialogHeader>
                                  <DialogTitle>{{ genTitleFromField(entry) }}</DialogTitle>
                                  <DialogDescription />
                                </DialogHeader>
                                <edge-cms-media-manager
                                  :site="props.siteId"
                                  :show-cms-site-filter="true"
                                  cms-site-only-title="Current Site"
                                  :select-mode="true"
                                  :include-files="true"
                                  :files-only="true"
                                  file-type-default="pub"
                                  :hide-file-type-selector="true"
                                  @select="(_value, item) => setPublicationFieldSelection(entry.field, item)"
                                />
                              </DialogContent>
                            </Dialog>
                          </div>
                          <img
                            v-if="getPublicationPreviewUrl(state.draft[entry.field])"
                            :src="getPublicationPreviewUrl(state.draft[entry.field])"
                            class="max-h-40 max-w-full h-auto w-auto object-contain"
                          >
                          <div v-else class="text-sm text-muted-foreground">
                            {{ getPublicationSelectionLabel(state.draft[entry.field], genTitleFromField(entry)) }}
                          </div>
                          <div
                            v-if="getPublicationPagesCount(state.draft[entry.field])"
                            class="absolute bottom-2 left-2 rounded-md bg-slate-900/85 px-2 py-1 text-[10px] font-semibold text-white shadow-sm"
                          >
                            {{ getPublicationSelectionLabel(state.draft[entry.field], genTitleFromField(entry)) }}
                          </div>
                        </div>
                        <edge-shad-select
                          v-model="state.meta[entry.field].effect"
                          :items="publicationEffectOptions"
                          :name="`${entry.field}Effect`"
                          label="Effect"
                        />
                      </div>
                      <edge-cms-options-select
                        v-else
                        v-model="state.draft[entry.field]"
                        :option="entry.meta.option"
                        :name="entry.field"
                        :label="genTitleFromField(entry)"
                      />
                    </div>
                    <div v-else @focusin="setActivePreviewField(entry.field)" @mousedown.capture="setActivePreviewField(entry.field)">
                      <edge-cms-block-input
                        v-model="state.draft[entry.field]"
                        :type="entry.meta.type"
                        :field="entry.field"
                        :schema="entry.meta"
                        :site="props.siteId"
                        :richtext-auto-height="editableMetaEntries.length === 1 && entry.meta?.type === 'richtext'"
                        :show-richtext-image-toggle="showRichtextImageToggle"
                        :show-richtext-article-tools="showRichtextArticleTools"
                        :allow-post-content="props.allowPostContent"
                        :label="genTitleFromField(entry)"
                        :placeholder="entry.meta?.placeholder || ''"
                      />
                    </div>
                  </template>
                </div>
                <div :class="showFieldEditorPreview ? 'shrink-0 border-t border-border bg-card px-4 py-3' : 'sticky bottom-0 bg-background px-6 pb-4 pt-2'">
                  <Alert v-if="state.validationErrors.length" variant="destructive" class="mb-3">
                    <AlertTitle>Fix the highlighted fields</AlertTitle>
                    <AlertDescription class="text-sm">
                      <div v-for="(error, index) in state.validationErrors" :key="`${error}-${index}`">
                        {{ error }}
                      </div>
                    </AlertDescription>
                  </Alert>
                  <SheetFooter class="flex justify-between">
                    <edge-shad-button variant="destructive" class="text-white" @click="state.open = false">
                      Cancel
                    </edge-shad-button>
                    <edge-shad-button class="w-full bg-slate-700 text-white hover:bg-slate-800 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300" @click="save">
                      Save changes
                    </edge-shad-button>
                  </SheetFooter>
                </div>
              </div>
            </div>
          </edge-shad-form>

          <edge-shad-dialog v-model="state.aiDialogOpen">
            <DialogContent
              class="max-w-[640px] ai-dialog-content"
              :class="{ 'ai-dialog-content--spotlight': state.aiDialogSpotlightActive }"
            >
              <DialogHeader>
                <DialogTitle>Generate with AI</DialogTitle>
                <DialogDescription>
                  Choose which fields the AI should fill and add any optional instructions.
                </DialogDescription>
              </DialogHeader>
              <div class="space-y-4">
                <edge-shad-textarea
                  :key="`ai-dialog-instructions-${state.aiDialogSession}`"
                  v-model="state.aiInstructions"
                  name="aiInstructionsInput"
                  label="Additional Instructions (Optional)"
                  placeholder="Share tone, audience, and any details the AI should include."
                  autocomplete="off"
                />
                <div class="space-y-2">
                  <div class="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <span>Fields</span>
                    <span>{{ selectedAiFieldIds.length }} selected</span>
                  </div>
                  <edge-shad-checkbox v-model="allAiFieldsSelected" name="aiSelectAll">
                    Select all fields
                  </edge-shad-checkbox>
                  <div v-if="aiFieldOptions.length" class="grid gap-2 md:grid-cols-2">
                    <edge-shad-checkbox
                      v-for="option in aiFieldOptions"
                      :key="option.id"
                      v-model="state.aiSelectedFields[option.id]"
                      :name="`ai-field-${option.id}`"
                    >
                      {{ option.label }}
                      <span class="ml-2 text-xs text-muted-foreground">({{ option.type }})</span>
                    </edge-shad-checkbox>
                  </div>
                  <Alert v-else variant="info">
                    <AlertTitle>No editable fields</AlertTitle>
                    <AlertDescription class="text-sm">
                      Add editable fields to this block to enable AI generation.
                    </AlertDescription>
                  </Alert>
                </div>
                <Alert v-if="state.aiError" variant="destructive">
                  <AlertTitle>AI generation failed</AlertTitle>
                  <AlertDescription class="text-sm">
                    {{ state.aiError }}
                  </AlertDescription>
                </Alert>
              </div>
              <DialogFooter class="pt-4 flex justify-between">
                <edge-shad-button type="button" variant="destructive" class="text-white" @click="closeAiDialog">
                  Cancel
                </edge-shad-button>
                <edge-shad-button
                  type="button"
                  class="w-full"
                  :disabled="state.aiGenerating || !selectedAiFieldIds.length"
                  @click="generateWithAi"
                >
                  <Loader2 v-if="state.aiGenerating" class="w-4 h-4 mr-2 animate-spin" />
                  Generate
                </edge-shad-button>
              </DialogFooter>
            </DialogContent>
          </edge-shad-dialog>
        </template>
      </edge-cms-block-sheet-content>
    </Sheet>
  </div>
</template>

<style scoped>
.cms-nav-edit-static :deep([data-cms-nav-root] .cms-nav-toggle),
.cms-nav-edit-static :deep([data-cms-nav-root] .cms-nav-close),
.cms-nav-edit-static :deep([data-cms-nav-root] .cms-nav-link) {
  pointer-events: none !important;
}

.cms-nav-edit-static :deep([data-cms-nav-root] .cms-nav-overlay),
.cms-nav-edit-static :deep([data-cms-nav-root] .cms-nav-panel) {
  display: none !important;
  pointer-events: none !important;
}

:deep([data-cms-preview-highlight='text']) {
  display: inline-block;
  border-radius: 0.375rem;
  box-shadow: 0 0 0 3px rgb(59 130 246 / 0.95);
  background-color: rgb(59 130 246 / 0.08);
  padding: 0.08em 0.2em;
}

:deep([data-cms-preview-highlight='element']) {
  border-radius: 0.375rem;
  box-shadow: 0 0 0 3px rgb(59 130 246 / 0.95);
  background-color: rgb(59 130 246 / 0.08);
}

.cms-auth-preview-logged-in :deep(.cms-show-logged-out),
.cms-auth-preview-logged-in :deep([data-cms-show-logged-out]),
.cms-auth-preview-logged-in :deep(.cms-hide-logged-in),
.cms-auth-preview-logged-in :deep([data-cms-hide-logged-in]) {
  display: none !important;
}

.cms-auth-preview-logged-out :deep(.cms-show-logged-in),
.cms-auth-preview-logged-out :deep([data-cms-show-logged-in]),
.cms-auth-preview-logged-out :deep(.cms-hide-logged-out),
.cms-auth-preview-logged-out :deep([data-cms-hide-logged-out]) {
  display: none !important;
}

:deep(.ai-dialog-content) {
  position: relative;
  overflow: hidden;
}

:deep(.ai-dialog-content)::before {
  content: '';
  position: absolute;
  inset: -32%;
  pointer-events: none;
  opacity: 0;
  background:
    radial-gradient(circle at 16% 12%, rgb(250 204 21 / 0.62) 0%, rgb(250 204 21 / 0) 48%),
    radial-gradient(circle at 86% 8%, rgb(56 189 248 / 0.45) 0%, rgb(56 189 248 / 0) 44%),
    radial-gradient(circle at 50% 96%, rgb(34 211 238 / 0.3) 0%, rgb(34 211 238 / 0) 42%);
}

:deep(.ai-dialog-content--spotlight) {
  animation: ai-dialog-pop 760ms cubic-bezier(0.2, 0.7, 0.15, 1.05) both;
  box-shadow:
    0 0 0 2px rgb(250 204 21 / 0.6),
    0 0 0 12px rgb(250 204 21 / 0.14),
    0 30px 80px rgb(15 23 42 / 0.35);
}

:deep(.ai-dialog-content--spotlight)::before {
  animation: ai-dialog-spotlight 2400ms ease-out forwards;
}

@keyframes ai-dialog-pop {
  0% {
    transform: scale(0.9);
    filter: saturate(1.24);
    box-shadow:
      0 0 0 0 rgb(250 204 21 / 0),
      0 0 0 0 rgb(250 204 21 / 0),
      0 0 0 rgb(15 23 42 / 0);
  }
  55% {
    transform: scale(1.032);
    box-shadow:
      0 0 0 2px rgb(250 204 21 / 0.7),
      0 0 0 14px rgb(250 204 21 / 0.2),
      0 36px 90px rgb(15 23 42 / 0.38);
  }
  100% {
    transform: scale(1);
    filter: saturate(1);
    box-shadow:
      0 0 0 2px rgb(250 204 21 / 0.58),
      0 0 0 12px rgb(250 204 21 / 0.14),
      0 30px 80px rgb(15 23 42 / 0.35);
  }
}

@keyframes ai-dialog-spotlight {
  0% {
    opacity: 0;
    transform: translate3d(0, 12px, 0) scale(0.82);
  }
  18% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate3d(0, -24px, 0) scale(1.28);
  }
}

@media (prefers-reduced-motion: reduce) {
  :deep(.ai-dialog-content--spotlight),
  :deep(.ai-dialog-content--spotlight)::before {
    animation: none !important;
  }
  .ai-generate-button--spotlight,
  .ai-generate-button--spotlight::after {
    animation: none !important;
  }
}

.ai-generate-button {
  position: relative;
  overflow: visible;
}

.ai-generate-button--highlight {
  border-color: rgb(250 204 21 / 0.95) !important;
  box-shadow:
    0 0 0 1px rgb(250 204 21 / 0.82),
    0 0 0 6px rgb(250 204 21 / 0.14);
}

.ai-generate-button::after {
  content: '';
  position: absolute;
  inset: -10px;
  border-radius: 0.7rem;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(circle at 18% 15%, rgb(250 204 21 / 0.55) 0%, rgb(250 204 21 / 0) 52%);
}

.ai-generate-button--spotlight {
  border-color: rgb(250 204 21 / 0.95) !important;
  box-shadow:
    0 0 0 2px rgb(250 204 21 / 0.72),
    0 0 0 8px rgb(250 204 21 / 0.2),
    0 10px 26px rgb(245 158 11 / 0.35);
  animation: ai-generate-button-pop 620ms cubic-bezier(0.2, 0.7, 0.15, 1.05) both;
}

.ai-generate-button--spotlight::after {
  animation: ai-generate-button-glow 3800ms ease-out forwards;
}

@keyframes ai-generate-button-pop {
  0% {
    transform: scale(0.92);
  }
  55% {
    transform: scale(1.06);
  }
  100% {
    transform: scale(1);
  }
}

@keyframes ai-generate-button-glow {
  0% {
    opacity: 0;
    transform: scale(0.78);
  }
  22% {
    opacity: 1;
    transform: scale(1.06);
  }
  100% {
    opacity: 0;
    transform: scale(1.34);
  }
}
</style>
