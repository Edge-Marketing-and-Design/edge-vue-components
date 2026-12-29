import { POST_EVENT_STATUSES, POST_EVENT_FIELDS, normalizePostEvent, localDateTimeToUtcIso, isValidTimeZone, savedPostEvent, computePostEvent, postEventProblems } from './cmsPostEvents.mjs'
import { POST_SITEMAP_KEY_PATTERN, normalizeSitemapSettings, validateSitemapSettings } from './cmsSitemapConfig.mjs'
export { POST_EVENT_STATUSES, POST_EVENT_FIELDS, normalizePostEvent, localDateTimeToUtcIso, isValidTimeZone, savedPostEvent, computePostEvent, postEventProblems }

// CMS operations: the document shapes the server-side write actions
// (functions/cmsOperations.js) produce. Each builder mirrors what the Hub UI
// writes today, so a page, instance or row created by an agent is
// indistinguishable from one made in the page editor.
//
// Shared by the Hub (edge/lib/cmsOperations.js) and Cloud Functions
// (edge/functions/helpers/cmsOperations.mjs and
// functions/helpers/cmsOperations.mjs). Keep the three copies byte-identical;
// tests/cmsOperations.test.mjs enforces it.

// Stored site domains name the base hostname; www is managed automatically.
// Keep other subdomains and an explicit blank canonical (no forwarding).
export const normalizeSiteDomainSettings = (settings = {}) => {
  const clean = value => String(value || '').trim().toLowerCase().replace(/\.+$/g, '').replace(/^www\./, '')
  const domains = [...new Set((Array.isArray(settings.domains) ? settings.domains : []).map(clean).filter(Boolean))]
  return {
    domains,
    ...(Object.prototype.hasOwnProperty.call(settings, 'canonicalDomain') ? { canonicalDomain: clean(settings.canonicalDomain) } : {}),
  }
}

export const CMS_OPERATION_TYPES = Object.freeze([
  'theme.create',
  'theme.update',
  'theme.propose',
  'page.create',
  'page.update',
  'page.placeBlock',
  'page.setValues',
  'page.removeBlock',
  'page.moveBlock',
  'block.create',
  'block.draft',
  'site.create',
  'site.update',
  'site.settings',
  'site.menus',
  'site.syncedValues',
  'template.create',
  'template.update',
  'post.create',
  'post.update',
  'post.placeBlock',
  'post.setValues',
  'post.moveBlock',
  'post.removeBlock',
])

export const ROOT_MENUS = Object.freeze(['Site Root', 'Not In Menu'])

// Page fields an operation may set directly. Content and structure change
// only through the block operations.
export const PAGE_UPDATE_FIELDS = Object.freeze([
  'metaTitle',
  'metaDescription',
  'structuredData',
  'postMetaTitle',
  'postMetaDescription',
  'postStructuredData',
])

// A new library block's fields before the imported file's own, as the Blocks
// manager fills them (useCmsNewDocs blocks schema).
export const NEW_BLOCK_DEFAULTS = Object.freeze({
  name: '',
  content: '',
  templateVersion: 2,
  template: '',
  schema: {},
  dataSources: {},
  values: {},
  tags: [],
  themes: [],
  type: ['Page'],
  previewType: 'light',
  isOverrideBlock: false,
  synced: false,
  version: 1,
})

// Theme fields an operation may write.
export const THEME_FIELDS = Object.freeze(['name', 'theme', 'headJSON', 'extraCSS', 'defaultPages', 'defaultMenus', 'defaultSiteSettings'])

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)

// Page fields that make a page an index/detail page and, optionally, a
// page-defined custom post type (posts contract, Page-defined custom post
// types). page.create and page.update only; templates keep their own `post`.
export const PAGE_TYPE_FIELDS = Object.freeze(['post', 'postType'])
const POST_TYPE_KEYS = ['enabled', 'icon', 'event']
// The type settings picker's icons (cmsPostTypeIcons.js; a test keeps the two
// lists equal). Another name would show the default FileText.
export const POST_TYPE_ICON_NAMES = Object.freeze([
  'Archive', 'Award', 'BadgePercent', 'Bell', 'Bike', 'Book', 'BookOpen',
  'Bookmark', 'BriefcaseBusiness', 'Building2', 'CalendarClock',
  'CalendarDays', 'Camera', 'Car', 'ChartNoAxesCombined', 'ChartPie',
  'ChefHat', 'Church', 'CircleHelp', 'Clapperboard', 'ClipboardCheck',
  'ClipboardList', 'Clock', 'Cloud', 'Code', 'Coffee', 'Compass', 'Contact',
  'Database', 'DollarSign', 'Dumbbell', 'FileText', 'Files', 'Flag',
  'Flower2', 'Folder', 'GalleryHorizontalEnd', 'Gift', 'Globe',
  'GraduationCap', 'Hammer', 'Handshake', 'HardHat', 'Headphones', 'Heart',
  'HeartHandshake', 'House', 'Image', 'Images', 'Info', 'Key', 'Landmark',
  'Leaf', 'Library', 'Lightbulb', 'Link', 'ListChecks', 'Lock', 'Mail',
  'Map', 'MapPin', 'Medal', 'Megaphone', 'MessageCircle', 'MessagesSquare',
  'Mic', 'Monitor', 'Mountain', 'Music', 'Navigation', 'Newspaper',
  'NotebookPen', 'Package', 'Paintbrush', 'Palette', 'PartyPopper',
  'PawPrint', 'PenTool', 'Pencil', 'Phone', 'Plane', 'Podcast', 'Quote',
  'Radio', 'Rocket', 'Ruler', 'School', 'ScrollText', 'Shield',
  'ShieldCheck', 'Ship', 'ShoppingBag', 'ShoppingCart', 'Smartphone',
  'Snowflake', 'Sparkles', 'Sprout', 'Star', 'Stethoscope', 'Store', 'Sun',
  'Tags', 'Terminal', 'Ticket', 'Tickets', 'Trees', 'Trophy', 'UserRound',
  'Users', 'Utensils', 'Video', 'Waves', 'Wrench',
])

// Problems with `post` and `postType` page fields, as { code, message }.
// - page: the stored draft page (null for page.create)
export const pageTypeProblems = (fields = {}, page = null) => {
  const problems = []
  const add = message => problems.push({ code: 'page.post-type', message })
  if (fields.post !== undefined && typeof fields.post !== 'boolean')
    add('post must be true or false (true makes the page an index/detail page with a post area).')
  if (fields.postType === undefined)
    return problems
  const postType = fields.postType
  if (!isPlainObject(postType)) {
    add('postType must be an object: { enabled, icon, event }.')
    return problems
  }
  const unknown = Object.keys(postType).filter(key => !POST_TYPE_KEYS.includes(key))
  if (unknown.length)
    add(`postType only takes ${POST_TYPE_KEYS.join(', ')} (not ${unknown.join(', ')}).`)
  for (const key of ['enabled', 'event']) {
    if (postType[key] !== undefined && typeof postType[key] !== 'boolean')
      add(`postType.${key} must be true or false.`)
  }
  if (postType.icon !== undefined && !POST_TYPE_ICON_NAMES.includes(postType.icon))
    add(`postType.icon must be one of the type settings picker's icons (POST_TYPE_ICON_NAMES), like "Users", "BookOpen", "CalendarDays", "Store" or "Newspaper"; "${String(postType.icon).slice(0, 40)}" is not one.`)
  const isPost = fields.post ?? page?.post
  if (postType.enabled === true && isPost !== true)
    add('A custom post type needs an index/detail page: set post: true with it.')
  return problems
}

// The `postType` a page stores after an update: the given keys over the
// stored ones, as the type settings control saves them.
export const mergePostType = (stored, update) => ({
  ...(isPlainObject(stored) ? stored : {}),
  ...Object.fromEntries(Object.entries(update || {}).filter(([key]) => POST_TYPE_KEYS.includes(key))),
})
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

// Six base-36 characters, like the page editor's generateShortId, drawn
// until unused in `taken`.
export const generateShortId = (taken = new Set(), random = Math.random) => {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const id = random().toString(36).slice(2, 8).padEnd(6, '0')
    if (!taken.has(id)) {
      taken.add(id)
      return id
    }
  }
  throw new Error('Could not generate a unique id.')
}

// ---- Pages and menus (edge/components/cms/menu.vue) ----

// The page editor's default structured data (structuredDataTemplates.js).
export const buildPageStructuredData = () => JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  '@id': '{{cms-url}}#webpage',
  'name': '',
  'url': '{{cms-url}}',
  'description': '',
  'isPartOf': {
    '@id': '{{cms-site}}#website',
  },
}, null, 2)

export const isExternalLinkEntry = entry => !!entry?.item && typeof entry.item === 'object' && entry.item.type === 'external'

// Slugs that resolve directly under "/": top-level pages and folders in both
// root menus.
export const collectRootSlugs = (menus) => {
  const slugs = new Set()
  for (const root of ROOT_MENUS) {
    for (const entry of (Array.isArray(menus?.[root]) ? menus[root] : [])) {
      if (typeof entry?.item === 'string') {
        if (entry.name)
          slugs.add(entry.name)
      }
      else if (isExternalLinkEntry(entry)) {
        continue
      }
      else if (entry && typeof entry.item === 'object') {
        const key = Object.keys(entry.item)[0]
        if (key)
          slugs.add(key)
      }
    }
  }
  return slugs
}

// menu.vue slugGenerator: lowercase, non-alphanumerics to "-", unique among
// root slugs by adding -1, -2...
export const uniqueRootSlug = (menus, name) => {
  const existing = collectRootSlugs(menus)
  const base = name ? String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '') : ''
  const baseSlug = base || 'page'
  let unique = baseSlug
  let suffix = 1
  while (existing.has(unique)) {
    unique = `${baseSlug}-${suffix}`
    suffix += 1
  }
  return unique
}

// menu.vue buildPagePayloadFromTemplate for a blank page.
export const blankPagePayload = (slug, now = Date.now()) => ({
  name: slug,
  content: [],
  postContent: [],
  blockIds: [],
  metaTitle: '',
  metaDescription: '',
  structuredData: buildPageStructuredData(),
  structuredDataAiLocked: false,
  postMetaTitle: '',
  postMetaDescription: '',
  postStructuredData: '',
  doc_created_at: now,
  last_updated: now,
})

// Menus with both root buckets present, other menus kept.
export const withRootMenus = (menus) => {
  const next = isPlainObject(menus) ? clone(menus) : {}
  for (const root of ROOT_MENUS) {
    if (!Array.isArray(next[root]))
      next[root] = []
  }
  return next
}

// ---- Rows (edge/components/cms/page.vue createRowFromLayout) ----

const ROW_WIDTH_CLASSES = {
  'full': 'w-full',
  'max-w-screen-2xl': 'w-full max-w-screen-2xl',
  'max-w-screen-xl': 'w-full max-w-screen-xl',
  'max-w-screen-lg': 'w-full max-w-screen-lg',
  'max-w-screen-md': 'w-full max-w-screen-md',
  'max-w-screen-sm': 'w-full max-w-screen-sm',
}
const ROW_GAP_CLASSES = { 0: 'gap-0 sm:gap-0', 2: 'gap-0 sm:gap-2', 4: 'gap-0 sm:gap-4', 6: 'gap-0 sm:gap-6', 8: 'gap-0 sm:gap-8' }
const GRID_CLASSES = {
  1: 'grid grid-cols-1 gap-4',
  2: 'grid grid-cols-1 sm:grid-cols-2 gap-4',
  3: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4',
  4: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4',
  5: 'grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-4',
  6: 'grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-4',
}
const VERTICAL_ALIGN_CLASSES = { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch' }

const rowGapClass = row => ROW_GAP_CLASSES[Number(row?.gap)] || ROW_GAP_CLASSES[4]
const rowUsesSpans = row => (row?.columns || []).some(col => Number.isFinite(col?.span))
const backgroundClass = (key) => {
  if (!key)
    return ''
  return key === 'transparent' ? 'bg-transparent' : `bg-${key}`
}

// page.vue computeRowTailwindClasses and computeColumnTailwindClasses.
export const rowTailwindClasses = (row) => {
  const grid = rowUsesSpans(row) ? 'grid grid-cols-1 sm:grid-cols-6' : (GRID_CLASSES[row?.columns?.length] || GRID_CLASSES[1])
  return [
    ROW_WIDTH_CLASSES[row?.width] || ROW_WIDTH_CLASSES.full,
    backgroundClass(row?.background),
    [grid, rowGapClass(row)].filter(Boolean).join(' '),
    VERTICAL_ALIGN_CLASSES[row?.verticalAlign] || VERTICAL_ALIGN_CLASSES.start,
    rowGapClass(row),
  ].filter(Boolean).join(' ').trim()
}

export const columnTailwindClasses = (row, index) => {
  const column = row?.columns?.[index]
  const span = Number.isFinite(column?.span) ? `col-span-${Math.min(Math.max(column.span, 1), 6)}` : ''
  const count = row?.columns?.length || 0
  const order = count ? (row?.mobileOrder === 'reverse' ? (count - index) : (index + 1)) : 0
  const orderClass = count ? [`order-${order}`, 'sm:order-none'].join(' ') : ''
  return [span, orderClass].filter(Boolean).join(' ').trim()
}

// A full-width, one-column row holding `instanceIds`, as the page editor's
// default layout ("6") creates it.
export const createFullWidthRow = ({ rowId, columnId, instanceIds = [] }) => {
  const row = {
    id: rowId,
    width: 'full',
    gap: '4',
    background: 'transparent',
    verticalAlign: 'start',
    mobileOrder: 'normal',
    marginXMode: 'auto',
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    columns: [{ id: columnId, blocks: [...instanceIds], span: 6 }],
  }
  row.tailwindClasses = rowTailwindClasses(row)
  row.columns.forEach((column, index) => {
    column.tailwindClasses = columnTailwindClasses(row, index)
  })
  return row
}

// Every id used by a page's rows, columns and instances.
export const pageIds = (page) => {
  const ids = new Set()
  for (const key of ['content', 'postContent']) {
    for (const block of (Array.isArray(page?.[key]) ? page[key] : [])) {
      if (block?.id)
        ids.add(block.id)
    }
  }
  for (const key of ['structure', 'postStructure']) {
    for (const row of (Array.isArray(page?.[key]) ? page[key] : [])) {
      if (row?.id)
        ids.add(row.id)
      for (const column of row?.columns || []) {
        if (column?.id)
          ids.add(column.id)
      }
    }
  }
  return ids
}

// page.vue derivePageBlockIds: library ids from instances plus column block
// references.
export const derivePageBlockIds = (page = {}) => {
  const ids = new Set()
  for (const key of ['content', 'postContent']) {
    for (const block of (Array.isArray(page[key]) ? page[key] : [])) {
      const blockId = String(block?.blockId || '').trim()
      if (blockId)
        ids.add(blockId)
    }
  }
  for (const key of ['structure', 'postStructure']) {
    for (const row of (Array.isArray(page[key]) ? page[key] : [])) {
      for (const column of row?.columns || []) {
        for (const block of (Array.isArray(column?.blocks) ? column.blocks : [])) {
          const blockId = typeof block === 'string' ? block.trim() : String(block?.blockId || '').trim()
          if (blockId)
            ids.add(blockId)
        }
      }
    }
  }
  return [...ids]
}

export const getNextVersion = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric))
    return 1
  return Math.max(0, Math.trunc(numeric)) + 1
}

// ---- Instances (edge/components/cms/blockPicker.vue chooseBlock) ----

// Library fields that describe the library document, not a placement.
const LIBRARY_ONLY_FIELDS = ['releasedRevision', 'draftRevision', 'lastRevisionNumber', 'activeReleaseId', 'lastReleaseId', 'canary', 'uid', 'last_updated', 'doc_created_at', 'previewType']

// A page instance of `libraryBlock`, as the picker and page editor make it:
// a copy of the library block with its identity, no preview type, and (for
// Template v2) empty values and meta so schema defaults apply. It also
// records the released revision it holds, so a later release knows it is
// current.
// A new Template v2 instance stores each schema field's default `value`, so the
// saved page carries what the editor and preview show.
export const getTemplateV2SchemaDefaults = (schema) => {
  if (!isPlainObject(schema))
    return {}
  const defaults = {}
  for (const [field, config] of Object.entries(schema)) {
    if (isPlainObject(config) && Object.prototype.hasOwnProperty.call(config, 'value'))
      defaults[field] = clone(config.value)
  }
  return defaults
}

export const buildInstanceFromLibraryBlock = (libraryBlock, { id, blockId }) => {
  const instance = clone(libraryBlock) || {}
  for (const field of LIBRARY_ONLY_FIELDS)
    delete instance[field]
  instance.id = id
  instance.name = libraryBlock?.name
  instance.blockId = blockId || libraryBlock?.docId
  delete instance.docId
  if (Object.prototype.hasOwnProperty.call(libraryBlock || {}, 'isOverrideBlock'))
    instance.isOverrideBlock = libraryBlock.isOverrideBlock === true
  else
    delete instance.isOverrideBlock
  if (Number(instance.templateVersion) === 2 && !instance.synced) {
    instance.values = getTemplateV2SchemaDefaults(libraryBlock?.schema)
    instance.meta = {}
  }
  if (Number.isInteger(libraryBlock?.releasedRevision))
    instance.blockRevision = libraryBlock.releasedRevision
  return instance
}

// ---- Values (edge/components/cms/block.vue collectValidationErrors) ----

const stringLength = value => ((value === null || value === undefined) ? 0 : String(value).trim().length)
const toNumber = (value) => {
  if (value === '' || value === null || value === undefined)
    return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

const checkRules = (value, rules, label, type) => {
  if (!isPlainObject(rules))
    return []
  const errors = []
  if (rules.required) {
    const empty = value === null || value === undefined
      || (Array.isArray(value) && value.length === 0)
      || (typeof value === 'string' && stringLength(value) === 0)
    if (empty)
      return [`${label} is required.`]
  }
  if (type === 'number') {
    const number = toNumber(value)
    if (number !== null) {
      if (rules.min !== undefined && number < rules.min)
        errors.push(`${label} must be at least ${rules.min}.`)
      if (rules.max !== undefined && number > rules.max)
        errors.push(`${label} must be ${rules.max} or less.`)
    }
    return errors
  }
  const length = Array.isArray(value) ? value.length : stringLength(value)
  if (rules.min !== undefined && length < rules.min)
    errors.push(`${label} must be at least ${rules.min} ${Array.isArray(value) ? 'items' : 'characters'}.`)
  if (rules.max !== undefined && length > rules.max)
    errors.push(`${label} must be ${rules.max} ${Array.isArray(value) ? 'items' : 'characters'} or less.`)
  return errors
}

const arrayItemSchema = (entry) => {
  const schema = entry?.schema
  if (Array.isArray(schema))
    return schema.filter(item => item?.field)
  if (isPlainObject(schema))
    return Object.entries(schema).map(([field, item]) => ({ field, ...(isPlainObject(item) ? item : {}) }))
  return []
}

// Checks instance values against a Template v2 schema with the page
// editor's rules: required, min and max (length, item count or number),
// and at least one item for manual arrays. Values for fields the schema
// doesn't define are errors, so a misspelt field isn't silently dropped.
// Returns a list of messages; empty means valid.
export const validateInstanceValues = (schema, values) => {
  const fields = isPlainObject(schema) ? schema : {}
  const current = isPlainObject(values) ? values : {}
  const errors = []
  for (const field of Object.keys(current)) {
    if (!Object.prototype.hasOwnProperty.call(fields, field))
      errors.push(`"${field}" is not a field of this block.`)
  }
  for (const [field, entry] of Object.entries(fields)) {
    const label = entry?.label || entry?.title || field
    const value = Object.prototype.hasOwnProperty.call(current, field) ? current[field] : entry?.value
    if (entry?.type === 'array' && !entry?.api && !entry?.collection) {
      if (!Array.isArray(value) || value.length < 1)
        errors.push(`${label} requires at least one item.`)
      if (Array.isArray(value)) {
        const itemSchema = arrayItemSchema(entry)
        value.forEach((item, index) => {
          for (const itemEntry of itemSchema) {
            const itemLabel = `${label} ${index + 1} · ${itemEntry.label || itemEntry.title || itemEntry.field}`
            errors.push(...checkRules(item?.[itemEntry.field], itemEntry.validation, itemLabel, itemEntry.type))
            if (isLinkInput(itemEntry))
              errors.push(...linkValueProblems(item?.[itemEntry.field], itemLabel))
          }
        })
      }
    }
    errors.push(...checkRules(value, entry?.validation, label, entry?.type))
    if (isLinkInput(entry))
      errors.push(...linkValueProblems(value, label))
  }
  return errors
}

// ---- Design reference ----

// `meta.design` on a library block says which design node the block was
// built from: the package manifest's `design` entry, kept with the block so
// it survives the package. It is part of the definition (a draft carries it)
// but stays on the library block; a release never copies it to instances.
// Returns a list of messages; empty means absent or valid.
export const DESIGN_REFERENCE_SOURCES = Object.freeze(['figma', 'handoff'])
const DESIGN_REFERENCE_FIELDS = Object.freeze({
  figma: { required: ['file', 'node'], optional: ['name'] },
  handoff: { required: ['path'], optional: ['section', 'name'] },
})
export const designReferenceProblems = (design, label = 'meta.design') => {
  if (design === undefined || design === null)
    return []
  if (!isPlainObject(design))
    return [`${label} must be an object: { source: "figma", file, node, name? } or { source: "handoff", path, section?, name? }.`]
  const shape = DESIGN_REFERENCE_FIELDS[design.source]
  if (!shape)
    return [`${label}.source must be ${DESIGN_REFERENCE_SOURCES.map(source => `"${source}"`).join(' or ')}.`]
  const problems = []
  for (const key of shape.required) {
    if (typeof design[key] !== 'string' || !design[key].trim())
      problems.push(`${label}.${key} is required for source "${design.source}".`)
  }
  for (const key of Object.keys(design)) {
    if (key === 'source')
      continue
    if (!shape.required.includes(key) && !shape.optional.includes(key))
      problems.push(`${label}.${key} is not a design reference field (source "${design.source}" takes ${[...shape.required, ...shape.optional].join(', ')}).`)
    else if (typeof design[key] !== 'string')
      problems.push(`${label}.${key} must be a string.`)
  }
  return problems
}

// ---- Themes ----

// Checks the JSON-string fields the KV mirror parses (onThemeWritten), so a
// theme write can't break it.
export const themeFieldProblems = (fields) => {
  const problems = []
  for (const key of ['theme', 'headJSON']) {
    if (fields?.[key] === undefined)
      continue
    if (typeof fields[key] !== 'string') {
      problems.push(`${key} must be a JSON string.`)
      continue
    }
    try {
      const parsed = JSON.parse(fields[key])
      if (!isPlainObject(parsed))
        problems.push(`${key} must be a JSON object.`)
    }
    catch (error) {
      problems.push(`${key} is not valid JSON: ${error.message}`)
    }
  }
  if (fields?.extraCSS !== undefined && typeof fields.extraCSS !== 'string')
    problems.push('extraCSS must be a string.')
  for (const key of Object.keys(fields || {})) {
    if (!THEME_FIELDS.includes(key))
      problems.push(`"${key}" is not a theme field an operation can set.`)
  }
  return problems
}

// ---- Page and site SEO ----
// The public renderer replaces these tokens in meta fields and structured
// data (emd-cms-front replaceMetaTokens). Post pages also fill tokens from
// each post, so their post* fields may use others.
export const SEO_TOKENS = Object.freeze(['cms-url', 'cms-site', 'cms-logo'])
// Site fields site.update may set: the site's SEO only.
export const SITE_UPDATE_FIELDS = Object.freeze(['metaTitle', 'metaDescription', 'structuredData'])

// A structured data (JSON-LD) string: { errors, warnings, items }. Empty is
// allowed here (readiness reports it). `post: true` for postStructuredData.
export const structuredDataFindings = (value, { label = 'structuredData', post = false } = {}) => {
  const errors = []
  const warnings = []
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text)
    return { errors, warnings, items: [] }
  let data
  try {
    data = JSON.parse(text)
  }
  catch (error) {
    errors.push(`${label} is not valid JSON: ${error.message}`)
    return { errors, warnings, items: [] }
  }
  const items = Array.isArray(data) ? data : [data]
  if (!items.length || !items.every(isPlainObject)) {
    errors.push(`${label} must be a JSON-LD object (or a list of objects).`)
    return { errors, warnings, items: [] }
  }
  if (!post) {
    const unknown = [...new Set([...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(match => match[1]).filter(token => !SEO_TOKENS.includes(token)))]
    if (unknown.length)
      warnings.push(`${label} uses ${unknown.map(token => `{{${token}}}`).join(', ')}, which the public site leaves empty on a regular page; only {{cms-url}}, {{cms-site}} and {{cms-logo}} are replaced.`)
  }
  const hardcoded = items.flatMap(item => ['@id', 'url'].filter(key => typeof item[key] === 'string' && /^https?:\/\//i.test(item[key])).map(key => `"${key}": "${item[key]}"`))
  if (hardcoded.length)
    warnings.push(`${label} hard-codes ${hardcoded.join(', ')}; use {{cms-site}} or {{cms-url}} so it follows the site's domain.`)
  return { errors, warnings, items }
}

// The SEO fields of a draft page or the site, as readiness items.
const seoReadinessItems = (fields, { subject, where = {} }) => {
  const items = []
  const add = (severity, code, message) => items.push({ severity, code, message, ...where })
  if (!String(fields?.metaTitle || '').trim())
    add('warning', 'seo.meta-title', `${subject} has no meta title.`)
  if (!String(fields?.metaDescription || '').trim())
    add('warning', 'seo.meta-description', `${subject} has no meta description.`)
  const structured = structuredDataFindings(fields?.structuredData)
  for (const message of structured.errors)
    add('error', 'seo.structured-data', `${subject}: ${message}`)
  if (!structured.errors.length && !String(fields?.structuredData || '').trim())
    add('warning', 'seo.structured-data', `${subject} has no structured data.`)
  const empty = structured.items.length ? ['name', 'description'].filter(key => !String(structured.items[0][key] ?? '').trim()) : []
  if (empty.length)
    add('warning', 'seo.structured-data-empty', `${subject}'s structured data has an empty ${empty.join(' and ')}.`)
  for (const message of structured.warnings)
    add('warning', 'seo.structured-data-tokens', `${subject}: ${message}`)
  if (String(fields?.postStructuredData || '').trim()) {
    for (const message of structuredDataFindings(fields.postStructuredData, { label: 'postStructuredData', post: true }).errors)
      add('error', 'seo.structured-data', `${subject}: ${message}`)
  }
  return items
}

// ---- Site readiness (first-release plan, phase 6) ----

const IMAGE_URL_PATTERN = /https?:\/\/[^\s"'()<>\\]+/gi
const IMAGE_PATH_PATTERN = /\.(?:jpe?g|png|gif|webp|svg|avif|bmp|tiff?)$/i

// Image URLs on hosts other than the Hub's media (Cloudflare Images and the
// R2 public host) in any string under `value`, with the key path they were
// found at: links to an old site that should be uploaded with
// cms_upload_media. Relative paths are left alone.
export const findExternalImageUrls = (value, mediaHosts = [], path = '') => {
  const hosts = mediaHosts.map(host => String(host || '').toLowerCase()).filter(Boolean)
  const found = []
  const visit = (current, at) => {
    if (typeof current === 'string') {
      for (const [raw] of current.matchAll(IMAGE_URL_PATTERN)) {
        let url
        try {
          url = new URL(raw.replace(/&quot;$|[.,;]+$/, ''))
        }
        catch {
          continue
        }
        const host = url.hostname.toLowerCase()
        if (!IMAGE_PATH_PATTERN.test(url.pathname) || hosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`)))
          continue
        if (!found.some(item => item.url === url.href && item.path === at))
          found.push({ url: url.href, path: at })
      }
    }
    else if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, `${at}[${index}]`))
    }
    else if (isPlainObject(current)) {
      for (const [key, item] of Object.entries(current))
        visit(item, at ? `${at}.${key}` : key)
    }
  }
  visit(value, path)
  return found
}

const pageLabel = (page, id) => page?.name || id

// A form instance: its schema has the contact form's emailTo field, which
// the Hub's contact form email reads (sites-and-pages contract, recipient
// routing).
const instanceHasForm = instance => isPlainObject(instance?.schema) && Object.prototype.hasOwnProperty.call(instance.schema, 'emailTo')
const emailList = value => (Array.isArray(value) ? value : String(value || '').split(/[,;\s]+/)).map(item => String(item || '').trim()).filter(Boolean)

// Page ids any menu lists, folders included.
const listedPageIds = (menus) => {
  const ids = new Set()
  const visit = (entries) => {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (typeof entry?.item === 'string')
        ids.add(entry.item)
      else if (isPlainObject(entry?.item) && !isExternalLinkEntry(entry))
        Object.values(entry.item).forEach(visit)
    }
  }
  Object.values(isPlainObject(menus) ? menus : {}).forEach(visit)
  return ids
}

// A site still on a placeholder domain (site.create's `<slug>.test`).
export const isPlaceholderDomain = domain => /\.test$/i.test(String(domain || '').trim())

// ---- Google Analytics ID (`trackingGoogleAnalytics`) ----

const googleAnalyticsId = settings => String(settings?.trackingGoogleAnalytics || '').trim()
// IP addresses, bare names (localhost) and *.localhost never get visitors.
const isPublicDomain = (domain) => {
  const host = String(domain || '').trim().toLowerCase().replace(/:\d+$/, '')
  return /\.[a-z][a-z0-9-]*$/.test(host) && !host.endsWith('.localhost') && !isPlaceholderDomain(host)
}

// Why a value is not a GA4 measurement ID, or '' when it is one or is empty.
export const googleAnalyticsIdProblem = (value) => {
  const id = String(value || '').trim()
  if (!id || (/^G-[A-Z0-9]{4,}$/.test(id) && !/^G-X+$/.test(id)))
    return ''
  if (/^UA-/i.test(id))
    return `"${id}" is a Universal Analytics ID, which no longer collects data. Use the GA4 measurement ID, which starts with G-.`
  if (/^GTM-/i.test(id))
    return `"${id}" is a Tag Manager ID. Use the GA4 measurement ID, which starts with G-.`
  return `"${id}" is not a GA4 measurement ID: G- followed by capital letters and numbers.`
}

// A site with a real domain, no ID, and no recorded choice to go without one.
export const isMissingGoogleAnalytics = settings => !googleAnalyticsId(settings)
  && settings?.trackingGoogleAnalyticsOff !== true
  && (Array.isArray(settings?.domains) ? settings.domains : []).some(isPublicDomain)

// Names of the organization's other sites that use this site's ID.
// `sites`: { [siteId]: site }. The templates site is not a website.
export const sitesSharingGoogleAnalytics = (settings, sites = {}, siteId = '') => {
  const id = googleAnalyticsId(settings)
  if (!id)
    return []
  return Object.entries(sites || {})
    .filter(([otherId, other]) => otherId !== siteId && otherId !== 'templates' && googleAnalyticsId(other) === id)
    .map(([otherId, other]) => String(other?.name || otherId))
    .sort()
}

// The site setup standard's automatic checks (edge-site-setup): branding,
// contact email, a placeholder domain, Google Analytics, pages in a menu, and site chrome
// (synced blocks) on every page that has the rest of the site's chrome.
const siteSetupItems = ({ site = {}, pages = {}, siteId = '', sites = {} }) => {
  const items = []
  const add = (severity, code, message, where = {}) => items.push({ severity, code, message, ...where })
  if (!String(site.favicon || '').trim())
    add('warning', 'site.favicon', 'The site has no favicon (site.settings favicon).')
  const textLogo = site.logoType === 'text'
  if (textLogo ? !String(site.logoText || '').trim() : !String(site.logo || '').trim())
    add('warning', 'site.logo', textLogo ? 'The site uses a text logo with no logo text (site.settings logoText).' : 'The site has no logo (site.settings logo).')
  if (!String(site.contactEmail || '').trim())
    add('warning', 'site.contact-email', 'The site has no contact email; forms with no emailTo of their own send nowhere (site.settings contactEmail).')
  const placeholders = (Array.isArray(site.domains) ? site.domains : []).filter(isPlaceholderDomain)
  if (placeholders.length)
    add('warning', 'site.placeholder-domain', `The site is on a placeholder domain (${placeholders.join(', ')}); a person sets the real domain in the Hub's site settings at launch.`)
  const analyticsProblem = googleAnalyticsIdProblem(site.trackingGoogleAnalytics)
  if (analyticsProblem)
    add('warning', 'site.analytics-id', `Google Analytics: ${analyticsProblem}`)
  if (isMissingGoogleAnalytics(site))
    add('warning', 'site.analytics-missing', 'The site has a real domain and no Google Analytics ID (site.settings trackingGoogleAnalytics). If it should have none, a person turns on "No Google Analytics" in the Hub\'s Tracking settings.')
  const sharing = sitesSharingGoogleAnalytics(site, sites, siteId)
  if (sharing.length)
    add('info', 'site.analytics-shared', `The site's Google Analytics ID is also used by ${sharing.join(', ')}, so their visits are counted together.`)
  const listed = listedPageIds(site.menus)
  for (const [pageId, page] of Object.entries(pages)) {
    if (!listed.has(pageId))
      add('warning', 'page.unlisted', `Page "${pageLabel(page, pageId)}" is in no menu, so it has no route. List it, or put it in "Not In Menu" (site.menus).`, { pageId })
  }
  // Chrome: synced blocks on more than half of the pages' main areas.
  const pageIds = Object.keys(pages)
  const holders = new Map()
  for (const pageId of pageIds) {
    for (const instance of Array.isArray(pages[pageId]?.content) ? pages[pageId].content : []) {
      if (instance?.synced && instance.blockId) {
        if (!holders.has(instance.blockId))
          holders.set(instance.blockId, { name: instance.name || instance.blockId, pages: new Set() })
        holders.get(instance.blockId).pages.add(pageId)
      }
    }
  }
  for (const [blockId, { name, pages: on }] of holders) {
    if (on.size < 2 || on.size * 2 <= pageIds.length)
      continue
    for (const pageId of pageIds.filter(id => !on.has(id)))
      add('warning', 'page.chrome-missing', `Page "${pageLabel(pages[pageId], pageId)}" lacks "${name}", which ${on.size} of ${pageIds.length} pages carry as site chrome.`, { pageId, blockId })
  }
  return items
}

// Everything that would stop a site from being finished, from facts the
// caller gathers:
// - pages: { [pageId]: draft page }, published: { [pageId]: published page }
// - blocks: { [blockId]: library block } for every block the drafts use
// - drafts: { [blockId]: open draft revision number }
// - blockChecks: { [blockId]: { errors: [...], warnings: [...] } }
// - site, theme (null when missing)
// - siteId, sites: { [siteId]: { name, trackingGoogleAnalytics } } for the
//   organization's sites, to report a shared Google Analytics ID
// - mediaHosts: the Hub's media hosts; when given, image URLs on other hosts
//   in values, block markup and site settings are reported (media.external-image)
// - templates: true for the templates site, whose pages are templates: the
//   block checks only, no site, publication or SEO completeness items, and a
//   note that changes reach new copies only (template.copies)
// Returns { ready, counts: { error, warning, info }, items } with items
// { severity, code, message, pageId?, instanceId?, blockId? }.
export const buildSiteReadiness = ({ siteId = '', sites = {}, site = {}, theme = null, pages = {}, published = {}, blocks = {}, drafts = {}, blockChecks = {}, mediaHosts = null, templates = false }) => {
  const items = []
  const add = (severity, code, message, where = {}) => items.push({ severity, code, message, ...where })

  if (templates) {
    add('info', 'template.copies', 'Templates are copied when a site or page is created from them: changes reach new pages and sites only, not pages already made from a template.')
  }
  else {
    if (!site?.theme)
      add('error', 'site.no-theme', 'The site has no theme.')
    else if (!theme)
      add('error', 'site.theme-missing', `The site's theme "${site.theme}" does not exist.`)
    items.push(...seoReadinessItems(site, { subject: 'The site' }))
    items.push(...siteSetupItems({ site, pages, siteId, sites }))
  }
  const externalImages = (value, where, subject) => {
    if (!mediaHosts)
      return
    for (const { url, path } of findExternalImageUrls(value, mediaHosts))
      add('warning', 'media.external-image', `${subject} links to an image outside the Hub's media${path ? ` (${path})` : ''}: ${url}. Upload it with cms_upload_media and use the Hub URL.`, { ...where, url, ...(path ? { field: path } : {}) })
  }
  externalImages(site, {}, 'The site')

  const usedBlocks = new Map()
  for (const [pageId, page] of Object.entries(pages)) {
    const label = pageLabel(page, pageId)
    const instances = [...(Array.isArray(page?.content) ? page.content : []), ...(Array.isArray(page?.postContent) ? page.postContent : [])]
    if (!instances.length)
      add('warning', 'page.empty', `${templates ? 'Template' : 'Page'} "${label}" has no blocks.`, { pageId })
    const seoItems = seoReadinessItems(page, { subject: `${templates ? 'Template' : 'Page'} "${label}"`, where: { pageId } })
    // A template's SEO is filled per site; only broken structured data counts.
    items.push(...(templates ? seoItems.filter(item => item.severity === 'error') : seoItems))
    const live = published[pageId]
    if (!templates && !live)
      add('warning', 'page.unpublished', `Page "${label}" has never been published.`, { pageId })
    else if (!templates && Number(page?.version) > Number(live?.version))
      add('info', 'page.unpublished-changes', `Page "${label}" has changes that aren't published.`, { pageId })

    for (const instance of instances) {
      const where = { pageId, instanceId: instance?.id, blockId: instance?.blockId }
      const library = blocks[instance?.blockId]
      if (!library) {
        add('error', 'block.missing', `Page "${label}" uses block "${instance?.name || instance?.blockId}", which is not in the library.`, where)
        continue
      }
      if (!usedBlocks.has(instance.blockId))
        usedBlocks.set(instance.blockId, new Set())
      usedBlocks.get(instance.blockId).add(label)
      externalImages(instance.values, where, `Page "${label}", "${instance.name || library.name}"`)
      if (!templates && instanceHasForm(instance) && !emailList(instance.values?.emailTo).length && !String(site?.contactEmail || '').trim())
        add('error', 'form.no-recipient', `Page "${label}", "${instance.name || library.name}" is a form with no recipient: set its "emailTo" value or the site's contact email (site.settings contactEmail).`, where)
      if (Number(instance.templateVersion) === 2 && !instance.synced) {
        for (const message of validateInstanceValues(instance.schema, instance.values))
          add('error', 'instance.values', `Page "${label}", "${instance.name || library.name}": ${message}`, where)
      }
      const released = Number.isInteger(library.releasedRevision) ? library.releasedRevision : null
      if (released !== null && Number.isInteger(instance.blockRevision) && instance.blockRevision < released)
        add('warning', 'instance.behind', `Page "${label}", "${instance.name || library.name}" holds revision ${instance.blockRevision}; revision ${released} is released.`, where)
    }
  }

  for (const [blockId, pageNames] of usedBlocks) {
    const library = blocks[blockId] || {}
    const name = library.name || blockId
    const onPages = [...pageNames].join(', ')
    if (library.isOverrideBlock === true)
      add('warning', 'block.override', `"${name}" is an override block: the public site needs its Vue component (used on ${onPages}).`, { blockId })
    if (Number.isInteger(drafts[blockId]))
      add('info', 'block.unreleased', `"${name}" has unreleased changes (revision ${drafts[blockId]}).`, { blockId })
    externalImages(library.content, { blockId }, `Block "${name}" markup`)
    for (const issue of blockChecks[blockId]?.errors || [])
      add('error', 'block.checks', `"${name}": ${issue.code}: ${issue.message}`, { blockId })
  }

  const counts = { error: 0, warning: 0, info: 0 }
  for (const item of items)
    counts[item.severity] += 1
  const order = { error: 0, warning: 1, info: 2 }
  items.sort((a, b) => order[a.severity] - order[b.severity])
  return { ready: counts.error === 0, counts, items }
}

// ---- Page lists and outlines (agent page reads) ----
// What an agent sees of a site's pages and of one page, instead of the raw
// documents. Reads only.

// A draft page's publication state, as the readiness report compares it:
// `draft` (never published), `unpublished-changes` (its version is newer
// than the published copy's) or `published`.
export const pagePublicationStatus = (page, live) => {
  if (!live)
    return 'draft'
  return Number(page?.version) > Number(live?.version) ? 'unpublished-changes' : 'published'
}

const routeSlug = value => String(value || '').trim().toLowerCase()
// The route the Hub's page links use (cmsPublishedSitePreview.js
// findCmsPageRoute): "/" for a top-level "home" page, otherwise the folder
// and page slugs. Menus other than the two root menus prefix their own slug.
const routePath = (folders, slug) => ((!folders.length && slug === 'home') ? '/' : `/${[...folders, slug].join('/')}`)
const menuFolders = name => (ROOT_MENUS.includes(name) ? [] : [routeSlug(name)])
const menuOrder = name => (name === 'Site Root' ? 0 : name === 'Not In Menu' ? 2 : 1)

// The site's menus as a tree, in the Sites page's order (Site Root, other
// menus, Not In Menu), with each page's id, slug, menu title, path, link
// `href` (the path with its trailing slash, what Link inputs store) and
// publication state. Pages in no menu are listed in `unlisted`.
// - pages: { [pageId]: draft page }, published: { [pageId]: published page }
export const buildSitePages = ({ site = {}, pages = {}, published = {} }) => {
  const listed = new Set()
  const describePage = (pageId) => {
    const page = pages[pageId]
    if (!page)
      return { pageId, exists: false, status: 'missing' }
    return { pageId, exists: true, status: pagePublicationStatus(page, published[pageId]), version: Number.isFinite(Number(page.version)) ? Number(page.version) : null, post: page.post === true, ...(page.post === true && page.postType?.enabled === true ? { customPostType: true } : {}) }
  }
  const visit = (entries, folders) => (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    if (!entry || entry.item == null || entry.item === '')
      return []
    if (isExternalLinkEntry(entry))
      return [{ kind: 'external', name: String(entry.name || ''), url: String(entry.item.url || '') }]
    if (typeof entry.item === 'string') {
      listed.add(entry.item)
      const slug = routeSlug(entry.name)
      const path = slug ? routePath(folders, slug) : null
      return [{ kind: 'page', ...describePage(entry.item), slug: String(entry.name || ''), menuTitle: String(entry.menuTitle || ''), path, href: path === null ? null : normalizeLinkHref(path) }]
    }
    if (isPlainObject(entry.item)) {
      const folderSlug = Object.keys(entry.item)[0]
      if (!folderSlug)
        return []
      return [{ kind: 'folder', slug: folderSlug, menuTitle: String(entry.menuTitle || entry.folderTitle || entry.name || ''), entries: visit(entry.item[folderSlug], [...folders, routeSlug(folderSlug)]) }]
    }
    return []
  })
  const menus = Object.entries(withRootMenus(site.menus))
    .map(([name, entries], index) => ({ name, entries, index }))
    .sort((a, b) => menuOrder(a.name) - menuOrder(b.name) || a.index - b.index)
    .map(({ name, entries }) => ({ menu: name, entries: visit(entries, menuFolders(name)) }))
  const unlisted = Object.keys(pages)
    .filter(pageId => !listed.has(pageId))
    .sort()
    .map(pageId => ({ ...describePage(pageId), slug: String(pages[pageId]?.name || '') }))
  return { menus, unlisted }
}

// A page's route from saved menus, or null when no menu lists it.
export const pageRoutePath = (menus, pageId) => {
  const visit = (entries, folders) => {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (entry?.item === pageId) {
        const slug = routeSlug(entry.name)
        if (slug)
          return routePath(folders, slug)
        continue
      }
      if (isPlainObject(entry?.item) && !isExternalLinkEntry(entry)) {
        for (const [folder, children] of Object.entries(entry.item)) {
          const found = visit(children, [...folders, routeSlug(folder)])
          if (found !== null)
            return found
        }
      }
    }
    return null
  }
  if (!pageId || !isPlainObject(menus))
    return null
  for (const [name, entries] of Object.entries(menus)) {
    const found = visit(entries, menuFolders(name))
    if (found !== null)
      return found
  }
  return null
}

// ---- Page links ----
// A Link input is a `text` input with `picker: "link"`. Its value is the
// href the template writes: a site page's address with a trailing slash
// ("/", "/about/", "/team/leadership/"), or an outside address as typed
// ("https://...", "mailto:", "tel:", "#section"). The Hub's Link picker
// (blockInput.vue) offers the site's pages and normalizes typed paths;
// page.setValues and the readiness report refuse a site path that isn't in
// this form.

export const LINK_PICKER = 'link'
export const isLinkInput = entry => entry?.type === 'text' && entry?.picker === LINK_PICKER

const LINK_SCHEME = /^([a-z][a-z0-9+.-]*):/i
const UNSAFE_LINK_SCHEMES = new Set(['javascript', 'data', 'vbscript'])
const HOST_LIKE = /^(?:www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.([a-z]{2,})(?:[/?#:]|$))/i
const FILE_SEGMENT = /\.[a-z0-9]{1,8}$/i
// Typed without a leading slash, "brochure.pdf" is a file, not a host.
const FILE_EXTENSIONS = new Set(['htm', 'html', 'php', 'asp', 'aspx', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'xml', 'json', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'mp4', 'mp3', 'zip'])
const isHostLike = (href) => {
  const match = href.match(HOST_LIKE)
  return !!match && !(match[1] && FILE_EXTENSIONS.has(match[1].toLowerCase()))
}

// The href a Link value should be. Site paths get one leading slash, no
// empty segments and a trailing slash (unless the last segment is a file
// such as "/brochure.pdf"); a query or #fragment follows the slash. A bare
// host ("www.example.com") gets https://. Outside addresses, "#section" and
// "//host" links are returned trimmed. Unsafe schemes return ''.
export const normalizeLinkHref = (value) => {
  const href = String(value ?? '').trim()
  if (!href || href.startsWith('#') || href.startsWith('//'))
    return href
  const scheme = href.match(LINK_SCHEME)?.[1]
  if (scheme)
    return UNSAFE_LINK_SCHEMES.has(scheme.toLowerCase()) ? '' : href
  if (!href.startsWith('/') && isHostLike(href))
    return `https://${href}`
  const [, path, rest] = href.match(/^([^?#]*)(.*)$/)
  const segments = path.split('/').filter(Boolean)
  if (!segments.length)
    return `/${rest}`
  const last = segments[segments.length - 1]
  return `/${segments.join('/')}${FILE_SEGMENT.test(last) ? '' : '/'}${rest}`
}

// Whether a Link value points into the site (a path) rather than outside.
export const isSiteLinkHref = value => /^\/(?!\/)/.test(String(value ?? '').trim())

// The site path a page is linked at, from saved menus: "/" for the home
// page, "/about/" or "/folder/page/" otherwise; null when no menu lists it.
export const pageLinkHref = (menus, pageId) => {
  const route = pageRoutePath(menus, pageId)
  return route === null ? null : normalizeLinkHref(route)
}

// The pages a Link picker offers, in the Sites page's menu order:
// [{ pageId, title, href, group }]. `group` is the menu or folder title the
// page sits under ('' for the top of Site Root). `pages` ({ [pageId]: page })
// is optional; when given, menu entries for missing pages are left out.
export const linkTargets = (menus, pages = null) => {
  const targets = []
  const seen = new Set()
  const visit = (entries, folders, group) => {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || isExternalLinkEntry(entry))
        continue
      if (typeof entry.item === 'string' && entry.item) {
        const slug = routeSlug(entry.name)
        if (!slug || seen.has(entry.item) || (pages && !pages[entry.item]))
          continue
        seen.add(entry.item)
        targets.push({
          pageId: entry.item,
          title: String(entry.menuTitle || pages?.[entry.item]?.name || entry.name),
          href: normalizeLinkHref(routePath(folders, slug)),
          group,
        })
      }
      else if (isPlainObject(entry.item)) {
        for (const [folder, children] of Object.entries(entry.item))
          visit(children, [...folders, routeSlug(folder)], String(entry.menuTitle || entry.folderTitle || folder))
      }
    }
  }
  Object.entries(withRootMenus(menus))
    .map(([name, entries], index) => ({ name, entries, index }))
    .sort((a, b) => menuOrder(a.name) - menuOrder(b.name) || a.index - b.index)
    .forEach(({ name, entries }) => visit(entries, menuFolders(name), name === 'Site Root' ? '' : name))
  return targets
}

// The page a site path links to, or null.
export const linkTargetForHref = (targets, href) => {
  const wanted = String(href ?? '').trim().replace(/[?#].*$/, '')
  return wanted ? (targets || []).find(target => target.href === wanted) || null : null
}

// Messages for a Link value that isn't in its final form. Empty is fine
// (required is a separate rule).
export const linkValueProblems = (value, label) => {
  if (value === null || value === undefined || value === '')
    return []
  if (typeof value !== 'string')
    return [`${label} must be a link (a string such as "/about/").`]
  const normalized = normalizeLinkHref(value)
  if (!normalized)
    return [`${label} uses a link type that isn't allowed ("${value.trim().split(':')[0]}:").`]
  if (normalized !== value)
    return [`${label} should be "${normalized}"${isSiteLinkHref(normalized) ? ': site links start and end with "/"' : ''}.`]
  return []
}

const PAGE_OUTLINE_FIELDS = ['metaTitle', 'metaDescription', 'structuredData']
const POST_OUTLINE_FIELDS = ['postMetaTitle', 'postMetaDescription', 'postStructuredData']

// One body (a page area or a post) as rows, columns and instances in order.
// Instances the content lists but no column places are in `unplaced`; a
// column reference with no instance is `{ instanceId, missing: true }`.
// - blocks: { [blockId]: library block } for the body's instances
const outlineBody = ({ content, structure, blocks = {}, includeValues = true, includeSchema = false }) => {
  const describeInstance = (instance) => {
    const library = blocks[instance?.blockId] || null
    const released = Number.isInteger(library?.releasedRevision) ? library.releasedRevision : null
    const held = Number.isInteger(instance?.blockRevision) ? instance.blockRevision : null
    return {
      instanceId: instance?.id || null,
      blockId: instance?.blockId || null,
      name: String(instance?.name || library?.name || ''),
      templateVersion: Number(instance?.templateVersion) || null,
      synced: instance?.synced === true,
      override: (instance?.isOverrideBlock ?? library?.isOverrideBlock) === true,
      blockRevision: held,
      releasedRevision: released,
      behind: released !== null && held !== null && held < released,
      ...(library ? {} : { libraryMissing: true }),
      ...(instance?.useForCustomPost === true ? { useForCustomPost: true } : {}),
      ...(includeValues ? { values: clone(isPlainObject(instance?.values) ? instance.values : {}) } : {}),
      ...(includeSchema ? { schema: clone(isPlainObject(instance?.schema) ? instance.schema : {}) } : {}),
    }
  }
  const instances = Array.isArray(content) ? content : []
  const byId = new Map(instances.filter(instance => instance?.id).map(instance => [instance.id, instance]))
  const placed = new Set()
  const rows = (Array.isArray(structure) ? structure : []).map((row, index) => {
    const columns = (Array.isArray(row?.columns) ? row.columns : []).map(column => ({
      columnId: column?.id || null,
      span: Number.isFinite(Number(column?.span)) ? Number(column.span) : null,
      instances: (Array.isArray(column?.blocks) ? column.blocks : []).map((reference) => {
        const instanceId = typeof reference === 'string' ? reference : reference?.id
        placed.add(instanceId)
        return byId.has(instanceId) ? describeInstance(byId.get(instanceId)) : { instanceId: instanceId || null, missing: true }
      }),
    }))
    return { rowId: row?.id || null, index, width: row?.width || null, layout: columns.map(column => column.span), columns }
  })
  const unplaced = instances.filter(instance => !placed.has(instance?.id)).map(describeInstance)
  return { rows, ...(unplaced.length ? { unplaced } : {}) }
}

// A page as rows, columns and instances in order, per area (`main`, and
// `post` when the page has a post view), instead of the raw document
// (outlineBody).
// - blocks: { [blockId]: library block } for the page's instances
export const buildPageOutline = ({ pageId, page = {}, source = 'draft', status = null, path = null, blocks = {}, includeValues = true, includeSchema = false }) => {
  const outlineArea = (contentKey, structureKey) => outlineBody({ content: page[contentKey], structure: page[structureKey], blocks, includeValues, includeSchema })
  const hasPost = page.post === true
    || (Array.isArray(page.postStructure) && page.postStructure.length > 0)
    || (Array.isArray(page.postContent) && page.postContent.length > 0)
  const fields = hasPost ? [...PAGE_OUTLINE_FIELDS, ...POST_OUTLINE_FIELDS] : PAGE_OUTLINE_FIELDS
  return {
    pageId,
    source,
    name: String(page.name || ''),
    path,
    status,
    post: page.post === true,
    ...(isPlainObject(page.postType) ? { postType: clone(page.postType) } : {}),
    structuredDataAiLocked: page.structuredDataAiLocked === true,
    ...Object.fromEntries(fields.map(key => [key, typeof page[key] === 'string' ? page[key] : ''])),
    version: Number.isFinite(Number(page.version)) ? Number(page.version) : null,
    last_updated: page.last_updated ?? null,
    areas: {
      main: outlineArea('content', 'structure'),
      ...(hasPost ? { post: outlineArea('postContent', 'postStructure') } : {}),
    },
    blockIds: Array.isArray(page.blockIds) ? [...page.blockIds] : [],
  }
}

// ---- Sites (edge/composables/siteSettingsTemplate.js; edge/components/cms/site.vue seedNewSiteFromTheme) ----
// The Hub's site settings composable and new-site seeding use these, so a
// site created by an operation matches one made in the Hub.

// The site settings form's default structured data (structuredDataTemplates.js).
export const buildSiteStructuredData = () => JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  '@id': '{{cms-site}}#website',
  'name': '',
  'url': '{{cms-site}}',
  'description': '',
  'publisher': {
    '@type': 'Organization',
    'name': '',
    'logo': {
      '@type': 'ImageObject',
      'url': '{{cms-logo}}',
    },
  },
  'sameAs': [],
}, null, 2)

export const DEFAULT_TRACKING_CONSENT_MESSAGE = 'We use analytics, advertising, and feedback tools to understand how visitors use this site, improve our marketing, and collect website feedback. These tools may collect information such as pages visited, browser and device details, and interactions with the site. You can choose whether to allow this tracking.'

export const restrictedContentDefaults = () => ({
  enabled: false,
  allowSelfRegistration: true,
  registrationPricing: 'free',
  provider: 'stripe',
  defaultCurrency: 'USD',
  registrationTermsUrl: '',
  loginHelpText: '',
  registrationSuccessMessage: '',
  rules: [],
})

export const contactSpamDefaults = () => ({
  enabled: true,
  mode: 'block',
  blockThreshold: 0.75,
  allowedInquiryContext: 'Legitimate messages usually come from people trying to contact the organization, ask a question, request services, request information, schedule an appointment, ask about availability, ask about pricing, follow up on an existing relationship, apply for an opportunity, submit a support request, or respond to content on the website. Allow messages that appear to be from a real visitor with a specific need, even if the message is short, informal, misspelled, or incomplete.',
  blockedInquiryContext: 'Spam messages usually advertise third-party services to the website owner, offer SEO, marketing, web design, app development, lead generation, directory listings, backlinks, loans, crypto, suspicious investments, or unrelated business promotions. Block messages that are primarily trying to sell something to the organization, contain generic outreach with no connection to the website services, include suspicious links, use mass-sales language, or appear automated. This includes unsolicited offers for free audits, mockups, redesign concepts, SEO reviews, performance checks, marketing ideas, or other no-cost evaluations when the purpose appears to be selling or promoting a service to the organization.',
})

// Per-site GA4 event switches, read by emd-cms-front. Only `true` turns a
// switch on: a missing object or key reads as off, so a Site sends no events
// until someone turns them on. New categories are new keys, default off.
export const ANALYTICS_EVENT_KEYS = Object.freeze(['enabled', 'forms', 'contactClicks', 'accountSignUps', 'shares'])

export const normalizeAnalyticsEvents = (value) => {
  const source = (value && typeof value === 'object' && !Array.isArray(value)) ? value : {}
  return Object.fromEntries(ANALYTICS_EVENT_KEYS.map(key => [key, source[key] === true]))
}

export const analyticsEventsDefaults = () => normalizeAnalyticsEvents()

export const siteSettingsDefaults = () => ({
  name: '',
  theme: '',
  allowedThemes: [],
  showMembersTab: false,
  logo: '',
  logoLight: '',
  logoText: '',
  logoType: 'image',
  brandLogoDark: '',
  brandLogoLight: '',
  favicon: '',
  appIcon: '',
  splashImage: '',
  splashBackgroundColor: '',
  menuPosition: 'right',
  domains: [],
  forwardApex: true,
  contactEmail: '',
  contactPhone: '',
  metaTitle: '',
  metaDescription: '',
  structuredData: buildSiteStructuredData(),
  trackingFacebookPixel: '',
  trackingGoogleAnalytics: '',
  trackingGoogleAnalyticsOff: false,
  trackingAdroll: '',
  trackingAdrollPixelId: '',
  trackingConsentEnabled: true,
  trackingConsentMessage: DEFAULT_TRACKING_CONSENT_MESSAGE,
  analyticsEvents: analyticsEventsDefaults(),
  sureFeedURL: '',
  socialFacebook: '',
  socialInstagram: '',
  socialTwitter: '',
  socialLinkedIn: '',
  socialYouTube: '',
  socialTikTok: '',
  users: [],
  restrictedContent: restrictedContentDefaults(),
  contactSpam: contactSpamDefaults(),
  aiAgentUserId: '',
  aiInstructions: '',
})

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
const hasStructuredDataCmsToken = value => typeof value === 'string' && /\{\{\s*cms-[^}]+\s*\}\}/.test(value)
const parseStructuredDataValue = (value) => {
  if (!value)
    return null
  if (typeof value === 'object')
    return value
  try {
    return JSON.parse(value)
  }
  catch {
    return null
  }
}
const matchesDefaultStructuredDataShape = (current, defaultValue) => {
  if (hasStructuredDataCmsToken(defaultValue))
    return current === defaultValue
  if (Array.isArray(defaultValue))
    return Array.isArray(current)
  if (defaultValue && typeof defaultValue === 'object') {
    if (!current || typeof current !== 'object' || Array.isArray(current))
      return false
    const currentKeys = Object.keys(current).sort()
    const defaultKeys = Object.keys(defaultValue).sort()
    if (stableSerialize(currentKeys) !== stableSerialize(defaultKeys))
      return false
    return defaultKeys.every(key => matchesDefaultStructuredDataShape(current[key], defaultValue[key]))
  }
  return true
}
export const isCustomStructuredDataTemplate = (value) => {
  if (!String(value || '').trim())
    return false
  const current = parseStructuredDataValue(value)
  const defaultValue = parseStructuredDataValue(buildPageStructuredData())
  if (!current || !defaultValue)
    return true
  return !matchesDefaultStructuredDataShape(current, defaultValue)
}

export const slugify = (value) => {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
}

export const titleFromSlug = (slug) => {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ') || 'New Page'
}

export const ensureMenuBuckets = (menus) => {
  const normalized = (menus && typeof menus === 'object')
    ? clone(menus)
    : {}
  if (!Array.isArray(normalized['Site Root']))
    normalized['Site Root'] = []
  if (!Array.isArray(normalized['Not In Menu']))
    normalized['Not In Menu'] = []
  return normalized
}

export const ensureUniqueSlug = (candidate, templateDoc, usedSlugs) => {
  const fallbackBase = slugify(templateDoc?.slug || templateDoc?.name || '')
  let base = (candidate && candidate.trim().length) ? slugify(candidate) : ''
  if (!base)
    base = fallbackBase || `page-${usedSlugs.size + 1}`
  let slugCandidate = base
  let suffix = 2
  while (usedSlugs.has(slugCandidate)) {
    slugCandidate = `${base}-${suffix}`
    suffix += 1
  }
  usedSlugs.add(slugCandidate)
  return slugCandidate
}

const cloneBlocks = (blocks = []) => {
  return Array.isArray(blocks) ? JSON.parse(JSON.stringify(blocks)) : []
}

export const deriveBlockIdsFromDoc = (doc = {}) => {
  const collectBlocks = (blocks) => {
    if (!Array.isArray(blocks))
      return []
    return blocks
      .map(block => block?.blockId)
      .filter(Boolean)
  }

  const collectFromStructure = (structure) => {
    if (!Array.isArray(structure))
      return []
    const ids = []
    for (const row of structure) {
      for (const column of row?.columns || []) {
        if (Array.isArray(column?.blocks))
          ids.push(...column.blocks.filter(Boolean))
      }
    }
    return ids
  }

  const ids = new Set([
    ...collectBlocks(doc.content),
    ...collectBlocks(doc.postContent),
    ...collectFromStructure(doc.structure),
    ...collectFromStructure(doc.postStructure),
  ])
  return Array.from(ids)
}

export const buildPagePayloadFromTemplateDoc = (templateDoc, slug, displayName = '', timestamp = Date.now()) => {
  const templateStructuredData = typeof templateDoc?.structuredData === 'string' ? templateDoc.structuredData.trim() : ''
  const payload = {
    name: displayName?.trim()?.length ? displayName : titleFromSlug(slug),
    slug,
    post: templateDoc?.post || false,
    ...(templateDoc?.postType ? { postType: clone(templateDoc.postType) } : {}),
    content: cloneBlocks(templateDoc?.content),
    postContent: cloneBlocks(templateDoc?.postContent),
    structure: cloneBlocks(templateDoc?.structure),
    postStructure: cloneBlocks(templateDoc?.postStructure),
    blockIds: [],
    metaTitle: templateDoc?.metaTitle || '',
    metaDescription: templateDoc?.metaDescription || '',
    structuredData: templateStructuredData || buildPageStructuredData(),
    structuredDataAiLocked: isCustomStructuredDataTemplate(templateStructuredData),
    doc_created_at: timestamp,
    last_updated: timestamp,
  }
  payload.blockIds = deriveBlockIdsFromDoc(payload)
  return payload
}

const buildMenusFromDefaultPages = (defaultPages = []) => {
  if (!Array.isArray(defaultPages) || !defaultPages.length)
    return null
  const menus = { 'Site Root': [], 'Not In Menu': [] }
  const usedSlugs = new Set()
  for (const entry of defaultPages) {
    if (!entry?.pageId)
      continue
    const slug = ensureUniqueSlug(entry?.name || '', null, usedSlugs)
    const menuTitle = String(entry?.menuTitle || entry?.name || '').trim() || titleFromSlug(slug)
    menus['Site Root'].push({
      name: slug,
      menuTitle,
      item: entry.pageId,
      disableRename: !!entry?.disableRename,
      disableDelete: !!entry?.disableDelete,
    })
  }
  return menus
}

export const deriveThemeMenus = (themeDoc = {}) => {
  if (themeDoc?.defaultMenus && Object.keys(themeDoc.defaultMenus || {}).length)
    return ensureMenuBuckets(themeDoc.defaultMenus)
  if (Array.isArray(themeDoc?.defaultPages) && themeDoc.defaultPages.length)
    return buildMenusFromDefaultPages(themeDoc.defaultPages)
  return null
}

const shouldApplyThemeSetting = (currentValue, baseValue) => {
  if (currentValue === undefined || currentValue === null)
    return true
  if (typeof currentValue === 'string')
    return !currentValue.trim() || areEqualNormalized(currentValue, baseValue)
  if (Array.isArray(currentValue))
    return currentValue.length === 0 || areEqualNormalized(currentValue, baseValue)
  if (typeof currentValue === 'object')
    return Object.keys(currentValue).length === 0 || areEqualNormalized(currentValue, baseValue)
  return areEqualNormalized(currentValue, baseValue)
}

// Settings that belong to one site. A theme's stored value is never copied.
const SITE_ONLY_SETTINGS = ['trackingGoogleAnalytics', 'trackingGoogleAnalyticsOff']

export const buildThemeSettingsPayload = (themeDoc = {}, siteDoc = {}) => {
  if (!themeDoc?.defaultSiteSettings || typeof themeDoc.defaultSiteSettings !== 'object' || Array.isArray(themeDoc.defaultSiteSettings))
    return {}
  const baseDefaults = siteSettingsDefaults()
  const payload = {}
  for (const [key, baseValue] of Object.entries(baseDefaults)) {
    if (!(key in themeDoc.defaultSiteSettings) || SITE_ONLY_SETTINGS.includes(key))
      continue
    let themeValue = themeDoc.defaultSiteSettings[key]
    if (key === 'structuredData' && typeof themeValue === 'string' && !themeValue.trim())
      themeValue = baseValue
    if (key === 'contactSpam' && themeValue && typeof themeValue === 'object' && !Array.isArray(themeValue))
      themeValue = { ...baseValue, ...themeValue }
    if (key === 'analyticsEvents')
      themeValue = normalizeAnalyticsEvents(themeValue)
    if (areEqualNormalized(themeValue, baseValue))
      continue
    if (shouldApplyThemeSetting(siteDoc?.[key], baseValue))
      payload[key] = themeValue
  }
  return payload
}

// Copies a theme's default menus into a new site, one page per menu entry
// from the templates site (site.vue duplicateEntriesWithPages, without the
// writes). `newPageId()` names each page. Returns { menus, pages: [{ pageId,
// payload }] }; the caller writes the pages and stores `menus` on the site.
export const seedMenusFromTheme = (themeMenus, templatePages = {}, newPageId, timestamp = Date.now()) => {
  const pages = []
  const usedSlugs = new Set()
  const duplicate = (entries = []) => {
    const next = []
    for (const entry of entries) {
      if (!entry || entry.item == null)
        continue
      if (isExternalLinkEntry(entry)) {
        next.push(clone(entry))
        continue
      }
      if (typeof entry.item === 'string' || entry.item === '') {
        const templateDoc = templatePages?.[entry.item] || null
        const entryMenuTitle = String(entry?.menuTitle || '').trim()
        const slugSource = entry.name || entryMenuTitle
        const slug = ensureUniqueSlug(slugSource || '', templateDoc, usedSlugs)
        const pageId = newPageId()
        pages.push({ pageId, payload: buildPagePayloadFromTemplateDoc(templateDoc, slug, entry.name || '', timestamp) })
        next.push({ ...entry, name: slug, menuTitle: entryMenuTitle || titleFromSlug(slug), item: pageId })
      }
      else if (typeof entry.item === 'object') {
        const folderName = Object.keys(entry.item || {})[0]
        if (!folderName)
          continue
        const children = duplicate(entry.item[folderName])
        if (children.length)
          next.push({ ...entry, item: { [folderName]: children } })
      }
    }
    return next
  }
  const menus = ensureMenuBuckets(themeMenus)
  menus['Site Root'] = duplicate(menus['Site Root'])
  menus['Not In Menu'] = duplicate(menus['Not In Menu'])
  return { menus, pages }
}

// Settings site.create may set besides name, theme and domains. Users,
// members-only content and the AI agent stay with the Hub's site settings:
// they affect access and billing.
export const SITE_CREATE_FIELDS = Object.freeze([
  'allowedThemes',
  'forwardApex',
  'menuPosition',
  'logo',
  'logoLight',
  'logoText',
  'logoType',
  'brandLogoDark',
  'brandLogoLight',
  'favicon',
  'appIcon',
  'splashImage',
  'splashBackgroundColor',
  'contactEmail',
  'contactPhone',
  'metaTitle',
  'metaDescription',
  'structuredData',
  'socialFacebook',
  'socialInstagram',
  'socialTwitter',
  'socialLinkedIn',
  'socialYouTube',
  'socialTikTok',
])

// ---- Site settings and menus (site.settings, site.menus) ----

// Site settings site.settings may write: branding, contact, social links,
// menu position and tracking. Domains and forwardApex change live routing and
// stay with a person in the Hub.
export const SITE_SETTINGS_FIELDS = Object.freeze([
  'logo',
  'logoLight',
  'logoText',
  'logoType',
  'brandLogoDark',
  'brandLogoLight',
  'favicon',
  'appIcon',
  'splashImage',
  'splashBackgroundColor',
  'contactEmail',
  'contactPhone',
  'socialFacebook',
  'socialInstagram',
  'socialTwitter',
  'socialLinkedIn',
  'socialYouTube',
  'socialTikTok',
  'menuPosition',
  'trackingGoogleAnalytics',
  'trackingAdroll',
  'trackingAdrollPixelId',
  'trackingFacebookPixel',
  'trackingConsentEnabled',
  'trackingConsentMessage',
  'sitemap',
])
// Settings that hold an image: empty, or a Hub media URL.
export const SITE_SETTINGS_IMAGE_FIELDS = Object.freeze(['logo', 'logoLight', 'brandLogoDark', 'brandLogoLight', 'favicon', 'appIcon', 'splashImage'])
export const SITE_LOGO_TYPES = Object.freeze(['image', 'text'])
export const SITE_MENU_POSITIONS = Object.freeze(['left', 'center', 'right'])
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// ---- Sitemaps (site.settings `sitemap`; sites-and-pages contract, Per-site sitemap configuration) ----

const SITEMAP_PATCH_KEYS = ['posts', 'collections', 'apis']

// Problems with a site.settings `sitemap` patch on its own (the merged
// configuration is checked again by mergeSitemapSettings' caller).
export const sitemapPatchProblems = (patch) => {
  if (!isPlainObject(patch))
    return ['sitemap must be an object: { posts, collections, apis }.']
  const problems = []
  const unknown = Object.keys(patch).filter(key => !SITEMAP_PATCH_KEYS.includes(key))
  if (unknown.length)
    problems.push(`sitemap only takes ${SITEMAP_PATCH_KEYS.join(', ')} (not ${unknown.join(', ')}).`)
  if (patch.posts !== undefined) {
    if (!isPlainObject(patch.posts))
      problems.push('sitemap.posts must be an object of true/false choices: { "post": true, "event": false, "page:<pageId>": true }.')
    else {
      for (const [key, enabled] of Object.entries(patch.posts)) {
        if (!POST_SITEMAP_KEY_PATTERN.test(key))
          problems.push(`sitemap.posts key "${key}" must be "post", "event" or "page:<defining page id>".`)
        if (typeof enabled !== 'boolean')
          problems.push(`sitemap.posts["${key}"] must be true or false.`)
      }
    }
  }
  return problems
}

// A collections row the Hub generates for a post type (`managedPostType`), or
// an older unmarked one of the same shape (cmsSitemapSettings.js
// postSitemapOwner). The `posts` choices own these rows.
const isPostSitemapRow = row => isPlainObject(row) && (!!row.managedPostType || (row.collection === 'posts' && row.scope === 'site' && row.indexField === 'type' && (!row.pathField || row.pathField === 'name')))

// The draft site's `sitemap` after a site.settings patch: `posts` choices
// merge into the stored ones; `collections` and `apis`, when given, replace
// the stored lists whole, except that the stored post-type rows are kept
// (the `posts` choices manage them, and agent reads don't show them) unless
// the patch has a row with the same file name. Normalized as the Sitemaps tab
// saves it.
export const mergeSitemapSettings = (stored, patch) => {
  const base = normalizeSitemapSettings(isPlainObject(stored) ? stored : {})
  let collections = patch.collections
  if (Array.isArray(collections)) {
    const named = new Set(collections.map(row => String(row?.fileName || '').toLowerCase()).filter(Boolean))
    collections = [...collections, ...base.collections.filter(row => isPostSitemapRow(row) && !named.has(String(row.fileName || '').toLowerCase()))]
  }
  const next = {
    ...base,
    ...(collections !== undefined ? { collections } : {}),
    ...(patch.apis !== undefined ? { apis: patch.apis } : {}),
  }
  if (patch.posts !== undefined || base.posts !== undefined)
    next.posts = { ...(base.posts || {}), ...(patch.posts || {}) }
  const errors = validateSitemapSettings(next)
  return errors.length ? { errors } : { sitemap: normalizeSitemapSettings(next), errors: [] }
}

// Problems with site.settings values, as { code, message }. mediaHosts: the
// Hub's media hosts; an image setting must be empty or an https URL on one.
export const siteSettingsProblems = (settings, { mediaHosts = [] } = {}) => {
  const problems = []
  const add = (code, message) => problems.push({ code, message })
  const defaults = siteSettingsDefaults()
  for (const [key, value] of Object.entries(settings || {})) {
    if (!SITE_SETTINGS_FIELDS.includes(key)) {
      add('fields.not-allowed', `"${key}" can't be set by site.settings (allowed: ${SITE_SETTINGS_FIELDS.join(', ')}). Domains and apex forwarding are set by a person in the Hub's site settings.`)
      continue
    }
    if (key === 'sitemap') {
      for (const message of sitemapPatchProblems(value))
        add('site.sitemap', message)
      continue
    }
    const kind = typeof defaults[key] === 'boolean' ? 'boolean' : 'string'
    if (typeof value !== kind) {
      add('fields.type', `${key} must be ${kind === 'boolean' ? 'true or false' : 'a string'}.`)
      continue
    }
    if (kind !== 'string' || !value.trim())
      continue
    if (SITE_SETTINGS_IMAGE_FIELDS.includes(key)) {
      let url = null
      try {
        url = new URL(value)
      }
      catch {}
      const host = url?.hostname.toLowerCase() || ''
      const onMedia = url && /^https?:$/.test(url.protocol) && (!mediaHosts.length || mediaHosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`)))
      if (!onMedia)
        add('site.settings-media', `${key} must be a Hub media URL (upload the file with cms_upload_media and use its URL): ${value}`)
    }
    if (key === 'contactEmail' && !EMAIL_PATTERN.test(value.trim()))
      add('fields.type', 'contactEmail must be an email address.')
    if (key === 'trackingGoogleAnalytics' && googleAnalyticsIdProblem(value))
      add('site.analytics-id', `trackingGoogleAnalytics: ${googleAnalyticsIdProblem(value)}`)
    if (key === 'logoType' && !SITE_LOGO_TYPES.includes(value))
      add('fields.type', `logoType must be one of: ${SITE_LOGO_TYPES.join(', ')}.`)
    if (key === 'menuPosition' && !SITE_MENU_POSITIONS.includes(value))
      add('fields.type', `menuPosition must be one of: ${SITE_MENU_POSITIONS.join(', ')}.`)
  }
  return problems
}

const MENU_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// Problems with a whole menus object for site.menus, as { code, message }:
// the shapes of the Hub's menu editor (sites-and-pages contract, Menus).
// - pages: { [pageId]: draft page } for every draft page on the site
// Every draft page must be listed exactly once ("Not In Menu" lists pages the
// navigation hides), page entries keep the page's slug (renaming is done in
// the Hub), and slugs are unique among siblings and across the root menus.
export const menuProblems = (menus, pages = {}) => {
  const problems = []
  const add = (code, message) => problems.push({ code, message })
  if (!isPlainObject(menus)) {
    add('menus.shape', 'menus must be an object of menu name to a list of entries.')
    return problems
  }
  const listed = new Map()
  const visit = (entries, where) => {
    if (!Array.isArray(entries)) {
      add('menus.shape', `${where} must be a list of entries.`)
      return
    }
    const siblings = new Set()
    entries.forEach((entry, index) => {
      const at = `${where}[${index}]`
      if (!isPlainObject(entry)) {
        add('menus.shape', `${at} must be an entry object.`)
        return
      }
      let slug = ''
      if (typeof entry.item === 'string') {
        const page = pages[entry.item]
        if (!page) {
          add('menus.page-not-found', `${at} lists page "${entry.item}", which is not a draft page on this site.`)
          return
        }
        listed.set(entry.item, (listed.get(entry.item) || 0) + 1)
        slug = String(entry.name || '')
        if (slug !== String(page.name || ''))
          add('menus.slug', `${at}: a page entry's name is the page's slug ("${page.name}"); rename pages in the Hub.`)
        if (entry.menuTitle !== undefined && typeof entry.menuTitle !== 'string')
          add('menus.shape', `${at}.menuTitle must be a string.`)
      }
      else if (isExternalLinkEntry(entry)) {
        if (!String(entry.name || '').trim())
          add('menus.shape', `${at}: an external link needs a name.`)
        // The menu editor also stores site-relative links ("/#about").
        if (!/^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i.test(String(entry.item.url || '').trim()))
          add('menus.link', `${at}: an external link's url must be a site path ("/..." or "#...") or start with https://, http://, mailto: or tel:.`)
        return
      }
      else if (isPlainObject(entry.item)) {
        const keys = Object.keys(entry.item)
        if (keys.length !== 1) {
          add('menus.shape', `${at}: a folder's item holds exactly one folder slug.`)
          return
        }
        slug = keys[0]
        if (!MENU_SLUG.test(slug))
          add('menus.slug', `${at}: folder slug "${slug}" must be lowercase letters, numbers and dashes.`)
        if (entry.menuTitle !== undefined && typeof entry.menuTitle !== 'string')
          add('menus.shape', `${at}.menuTitle must be a string.`)
        visit(entry.item[slug], `${at}.${slug}`)
      }
      else {
        add('menus.shape', `${at}: item must be a page id, a folder ({ slug: [entries] }) or an external link ({ type: 'external', url }).`)
        return
      }
      if (slug && siblings.has(slug))
        add('menus.duplicate-slug', `${where} has "${slug}" twice.`)
      siblings.add(slug)
    })
  }
  for (const [name, entries] of Object.entries(menus))
    visit(entries, `menus["${name}"]`)
  for (const root of ROOT_MENUS) {
    if (!Array.isArray(menus[root]))
      add('menus.shape', `menus must keep the root menu "${root}" (an empty list is fine).`)
  }
  const rootSlugs = new Map()
  for (const root of ROOT_MENUS) {
    for (const slug of collectRootSlugs({ [root]: menus[root] }))
      rootSlugs.set(slug, [...(rootSlugs.get(slug) || []), root])
  }
  for (const [slug, roots] of rootSlugs) {
    if (roots.length > 1)
      add('menus.duplicate-slug', `"${slug}" is used in both "${roots[0]}" and "${roots[1]}"; root slugs share one route space.`)
  }
  for (const [pageId, count] of listed) {
    if (count > 1)
      add('menus.page-twice', `Page "${pages[pageId]?.name || pageId}" is listed ${count} times; list each page once.`)
  }
  for (const pageId of Object.keys(pages)) {
    if (!listed.has(pageId))
      add('menus.page-missing', `Page "${pages[pageId]?.name || pageId}" is in no menu. List it, or put it in "Not In Menu" to keep it routable but out of the navigation; delete pages in the Hub.`)
  }
  return problems
}

// ---- Templates (template.create, template.update) ----
// Template pages live on the templates site (sites/templates/pages) and are
// copied when a theme seeds a site or a page or post is created from one:
// changing a template never changes pages already copied from it.

export const TEMPLATES_SITE_ID = 'templates'
export const TEMPLATE_TYPES = Object.freeze(['Page', 'Post'])
// template.update fields; templateType is stored as the page's `type`.
export const TEMPLATE_UPDATE_FIELDS = Object.freeze(['name', 'templateType', 'tags', 'allowedThemes', ...PAGE_UPDATE_FIELDS])
export const TEMPLATE_COPY_NOTICE = 'Templates are copied when a site or page is created from them: pages already made from this template keep their copy, so this change reaches new pages and sites only.'

// page.vue normalizeTemplatePageTypeSelections: Page and/or Post; a post
// template (post: true) is a Page template only.
export const normalizeTemplateTypes = (value, { post = false } = {}) => {
  const list = (Array.isArray(value) ? value : [value]).map(item => String(item || '').trim()).filter(item => TEMPLATE_TYPES.includes(item))
  const filtered = [...new Set(list)].filter(type => !(post && type === 'Post'))
  return filtered.length ? filtered : ['Page']
}

// The template page the Hub's new-template form saves (page.vue newDocs.pages
// with templatesManager's tags and allowedThemes).
export const blankTemplatePayload = ({ name, types = ['Page'], post = false, tags = [], allowedThemes = [] }, now = Date.now()) => ({
  name,
  type: normalizeTemplateTypes(types, { post }),
  content: [],
  postContent: [],
  structure: [],
  postStructure: [],
  metaTitle: '',
  metaDescription: '',
  structuredData: buildPageStructuredData(),
  postMetaTitle: '',
  postMetaDescription: '',
  postStructuredData: '',
  post: post === true,
  tags: [...tags],
  allowedThemes: [...allowedThemes],
  blockIds: [],
  version: 1,
  doc_created_at: now,
  last_updated: now,
})

// Whether the template editor's block picker offers a block on a template
// (page.vue templateAllowedBlockTypes): its types must share one with the
// template's. A block with no type counts as Page.
export const templateAllowsBlock = (template, block) => {
  const allowed = normalizeTemplateTypes(template?.type, { post: template?.post === true })
  return normalizeBlockTypes(block?.type).some(type => allowed.includes(type))
}

// ---- Posts (edge/components/cms/posts.vue, edge/lib/cmsPostStructure.js, edge/lib/cmsPostRoutes.js) ----
// What the post editor saves, so a post written by an operation is
// indistinguishable from one made in the Hub. Posts have no version; their
// publication state is the published_posts snapshot.

// Post fields post.update may set. Publication fields (publishAt,
// publishAtTimezone, publishedAt, doc_created_at, hidePublishedDate) and the
// importer's legacyBlog stay with the Hub and the importer.
export const POST_UPDATE_FIELDS = Object.freeze(['title', 'blurb', 'name', 'tags', 'featuredImage', 'event', 'restrictionRuleId', 'values'])
// Every key post.create accepts, `type` included.
export const POST_CREATE_KEYS = Object.freeze(['type', 'siteId', 'title', 'blurb', 'name', 'tags', 'featuredImage', 'postType', 'event', 'templateId', 'postTypeId', 'values'])
export const POST_BLURB_MAX = 250


// posts.vue normalizePostType: missing or anything else means `post`.
export const normalizePostType = (value) => {
  const type = String(value || '').trim().toLowerCase()
  return type === 'event' || /^custom-[a-z2-7]+$/.test(type) ? type : 'post'
}

// blockPicker.vue normalizeBlockTypes: a block with no type is a Page block.
// The post editor's picker offers blocks whose types include `Post`.
export const normalizeBlockTypes = (value) => {
  const explicit = !(value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0))
  const types = [...new Set((Array.isArray(value) ? value : [value])
    .map((type) => {
      const raw = (type && typeof type === 'object') ? (type.name ?? type.value ?? type.title ?? type.label ?? '') : type
      const name = String(raw || '').trim().toLowerCase()
      return name === 'page' ? 'Page' : name === 'post' ? 'Post' : ''
    })
    .filter(Boolean))]
  return (!types.length && !explicit) ? ['Page'] : types
}
export const isPostBlock = block => normalizeBlockTypes(block?.type).includes('Post')

// posts.vue ensureUniqueSlug: the slugified input (or "post"), unique among
// `taken` (the site's other post slugs) by adding -1, -2...
export const uniquePostSlug = (input, taken = new Set()) => {
  const base = slugify(input) || 'post'
  let candidate = base
  let suffix = 1
  while (taken.has(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }
  return candidate
}

// cmsPostStructure.js createPostRow: a full-width row with one column of
// span 12 (the post editor's grid clamps it to the full six columns).
export const createPostRow = ({ rowId, columnId, instanceIds = [] }) => ({
  id: rowId,
  width: 'full',
  gap: '4',
  verticalAlign: 'start',
  background: 'transparent',
  mobileStack: 'normal',
  columns: [{ id: columnId, span: 12, mobileOrder: 0, blocks: [...instanceIds] }],
})

// cmsPostStructure.js normalizeCmsPostStructure: row defaults, a span of 12
// for a lone column that has none, references to missing instances dropped,
// and instances no column places appended to the last row's first column.
export const normalizePostStructure = ({ structure = [], contentIds = [], createId }) => {
  const available = new Set(Array.isArray(contentIds) ? contentIds : [])
  const rows = (Array.isArray(structure) ? structure : []).filter(isPlainObject).map((row) => {
    const sourceColumns = (Array.isArray(row.columns) && row.columns.length) ? row.columns : [{}]
    const columns = sourceColumns.map((sourceColumn, index) => {
      const column = isPlainObject(sourceColumn) ? sourceColumn : {}
      return {
        ...column,
        id: column.id || createId(),
        span: Object.prototype.hasOwnProperty.call(column, 'span') ? column.span : (sourceColumns.length === 1 ? 12 : null),
        mobileOrder: Object.prototype.hasOwnProperty.call(column, 'mobileOrder') ? column.mobileOrder : index,
        blocks: (Array.isArray(column.blocks) ? column.blocks : []).filter(id => available.has(id)),
      }
    })
    return {
      ...row,
      id: row.id || createId(),
      width: row.width || 'full',
      gap: row.gap || '4',
      verticalAlign: row.verticalAlign || 'start',
      background: (typeof row.background === 'string' && row.background) ? row.background : 'transparent',
      mobileStack: row.mobileStack || 'normal',
      columns,
    }
  })
  if (!rows.length && available.size)
    rows.push(createPostRow({ rowId: createId(), columnId: createId(), instanceIds: [...available] }))
  const referenced = new Set(rows.flatMap(row => row.columns.flatMap(column => column.blocks)))
  const orphans = [...available].filter(id => !referenced.has(id))
  if (orphans.length) {
    if (!rows.length)
      rows.push(createPostRow({ rowId: createId(), columnId: createId() }))
    rows.at(-1).columns[0].blocks.push(...orphans)
  }
  return rows
}

// posts.vue normalizePostBuilderDoc for a body: instances get an id, string
// content and object values and meta; the structure is normalized.
export const normalizePostBody = ({ content = [], structure = [], createId }) => {
  const instances = (Array.isArray(content) ? content : []).filter(isPlainObject).map((block) => {
    const next = clone(block)
    if (!next.id)
      next.id = createId()
    if (typeof next.content !== 'string')
      next.content = String(next.content || '')
    if (!isPlainObject(next.values))
      next.values = {}
    if (!isPlainObject(next.meta))
      next.meta = {}
    return next
  })
  return { content: instances, structure: normalizePostStructure({ structure, contentIds: instances.map(block => block.id), createId }) }
}

// posts.vue onWorkingDocUpdate: the library ids of the post's instances.
export const derivePostBlockIds = post => [...new Set((Array.isArray(post?.content) ? post.content : []).map(block => block?.blockId).filter(Boolean))]

// A Post template page (templates site, offered by the new-post dialog): a
// page whose types include Post and that isn't itself a post template page.
// Its body is its postContent/postStructure, else its content/structure.
export const isPostTemplatePage = page => !!page && page.post !== true && normalizeBlockTypes(page.type).includes('Post')
export const postTemplateBody = (page = {}) => {
  const postContent = Array.isArray(page.postContent) ? page.postContent : []
  const postStructure = Array.isArray(page.postStructure) ? page.postStructure : []
  return {
    content: clone(postContent.length ? postContent : (Array.isArray(page.content) ? page.content : [])),
    structure: clone(postStructure.length ? postStructure : (Array.isArray(page.structure) ? page.structure : [])),
  }
}

// ---- Events (posts.vue normalizeEventData, syncEventUtcFields) ----

// ---- Post publication state (posts.vue hasPublishDiff) ----

// resolveSyncedPostBlock: an instance of a library block as publishing
// resolves it, with the library's current definition.
const mergeResolvedMeta = (libraryMeta, instanceMeta) => {
  const next = clone(isPlainObject(libraryMeta) ? libraryMeta : {})
  for (const [key, value] of Object.entries(isPlainObject(instanceMeta) ? instanceMeta : {})) {
    if (!isPlainObject(value))
      continue
    if (!isPlainObject(next[key]))
      next[key] = {}
    if (isPlainObject(value.queryItems))
      next[key].queryItems = clone(value.queryItems)
    if (Object.prototype.hasOwnProperty.call(value, 'limit'))
      next[key].limit = clone(value.limit)
  }
  return next
}
const resolvePostInstance = (block, blocks) => {
  if (!isPlainObject(block))
    return block
  const instance = clone(block)
  const blockId = String(instance.blockId || '').trim()
  const library = blockId ? blocks[blockId] : null
  if (!isPlainObject(library))
    return instance
  return {
    ...clone(library),
    id: instance.id,
    blockId,
    synced: instance.synced ?? library.synced ?? false,
    values: clone(instance.values || {}),
    meta: mergeResolvedMeta(library.meta, instance.meta),
    ...(isPlainObject(instance.protection) ? { protection: clone(instance.protection) } : {}),
  }
}

const postEventComparable = (event) => {
  const normalized = normalizePostEvent(event)
  return Object.fromEntries(['startAt', 'endAt', 'startAtUtc', 'endAtUtc', 'isPast', 'unpublishPastEvent', 'timezone', 'locationName', 'locationAddress', 'isVirtual', 'meetingUrl', 'registrationUrl', 'capacity', 'status'].map(key => [key, normalized[key]]))
}
// postDocComparable: what counts as a change. Dates and timestamps don't.
const postComparable = post => ({
  name: post?.name || '',
  title: post?.title || '',
  blurb: post?.blurb || '',
  tags: Array.isArray(post?.tags) ? post.tags : [],
  featuredImage: post?.featuredImage || '',
  restrictionRuleId: post?.restrictionRuleId || '',
  content: Array.isArray(post?.content) ? post.content : (typeof post?.content === 'string' ? post.content : ''),
  structure: Array.isArray(post?.structure) ? post.structure : [],
  type: normalizePostType(post?.type),
  event: postEventComparable(post?.event),
  publishAt: typeof post?.publishAt === 'string' ? post.publishAt : '',
  publishAtTimezone: typeof post?.publishAtTimezone === 'string' ? post.publishAtTimezone : '',
  ...(post?.postTypeId ? { custom: postCustomComparable(post) } : {}),
})
// A custom post type entry keeps its detail values as top-level keys, so the
// whole entry is compared, less the keys the Hub's entry editor also ignores
// (typedPosts.vue status).
const POST_STATUS_IGNORED_KEYS = new Set(['publishedAt', 'doc_created_at', 'last_updated', 'uid', 'publishAt', 'publishAtTimezone', 'postTypeProjection'])
const postCustomComparable = post => Object.fromEntries(Object.entries(post).filter(([key]) => !POST_STATUS_IGNORED_KEYS.has(key)))

// The Hub's post status: `draft` (no snapshot), `published`, or
// `unpublished-changes` (the saved draft, resolved as publishing resolves
// it, differs from the snapshot); `missing` for a snapshot with no draft.
// - blocks: { [blockId]: library block } for the draft's instances
export const postPublicationStatus = (post, live, blocks = {}) => {
  if (!post)
    return live ? 'missing' : 'draft'
  if (!live)
    return 'draft'
  const resolved = { ...post, content: Array.isArray(post.content) ? post.content.map(block => resolvePostInstance(block, blocks)) : post.content }
  return stableSerialize(postComparable(live)) === stableSerialize(postComparable(resolved)) ? 'published' : 'unpublished-changes'
}

// ---- Post routes (cmsPostRoutes.js) ----

const isPostRendererBlock = (block) => {
  if (!isPlainObject(block))
    return false
  const template = String(block.template || block.content || '')
  const hasPostCollection = Object.values(block.dataSources || {}).some(source => source?.type === 'collection' && String(source?.path || '').trim() === 'posts')
  return template.includes('#renderBlocks') && hasPostCollection
}
// isCmsPostRoutePage: a post template page whose post view renders posts.
export const isPostRoutePage = page => !!page && page.post === true && (page.postType?.enabled === true || (Array.isArray(page.postContent) && page.postContent.some(isPostRendererBlock)))

// Every route a post can be read at: the menu (and folder) slugs of each
// post route page, in the order findFirstCmsPostRouteSegments walks them
// (no menu prefix), then the post's slug, as the Hub's live URLs build them
// (buildCmsPostLiveUrl; a "home" route serves /{post}/).
// - pages: { [pageId]: draft page }
export const postRoutePaths = (menus, pages, slug) => {
  const name = String(slug || '').trim()
  if (!name)
    return []
  const routes = []
  const visit = (entries, folders) => {
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (isExternalLinkEntry(entry))
        continue
      if (typeof entry?.item === 'string') {
        const pageSlug = routeSlug(entry.name)
        if (pageSlug && isPostRoutePage(pages?.[entry.item]))
          routes.push([...folders, pageSlug])
        continue
      }
      if (!isPlainObject(entry?.item))
        continue
      const folder = Object.entries(entry.item).find(([, children]) => Array.isArray(children))
      if (folder && routeSlug(folder[0]))
        visit(folder[1], [...folders, routeSlug(folder[0])])
    }
  }
  for (const entries of Object.values(isPlainObject(menus) ? menus : {}))
    visit(entries, [])
  const encoded = encodeURIComponent(name)
  return [...new Set(routes.map(segments => ((segments.length === 1 && segments[0] === 'home')
    ? `/${encoded}/`
    : `/${segments.map(segment => encodeURIComponent(segment)).join('/')}/${encoded}/`)))]
}

// ---- Post lists and outlines (agent post reads) ----

const postDate = post => String(post?.publishedAt || '') || ((Number.isFinite(Number(post?.doc_created_at)) && post?.doc_created_at) ? new Date(Number(post.doc_created_at)).toISOString() : '')

// One post's row in a list.
export const describePost = ({ postId, post, live, blocks = {} }) => {
  const doc = post || live || {}
  return {
    postId,
    exists: !!post,
    name: String(doc.name || ''),
    ...(doc.postTypeId ? { postTypeId: doc.postTypeId } : {}),
    title: String(doc.title || ''),
    type: normalizePostType(doc.type),
    tags: Array.isArray(doc.tags) ? [...doc.tags] : [],
    publishedAt: (live?.publishedAt ?? post?.publishedAt) || null,
    publishAt: (typeof post?.publishAt === 'string' && post.publishAt) ? post.publishAt : null,
    status: postPublicationStatus(post, live, blocks),
    blockIds: Array.isArray(doc.blockIds) ? [...doc.blockIds] : derivePostBlockIds(doc),
  }
}

// A site's posts, newest first (publication date, else creation), filtered
// by type and tag and paged after `startAfter` (a postId).
// - posts: { [postId]: draft }, published: { [postId]: snapshot }
export const selectSitePosts = ({ posts = {}, published = {}, type = null, tag = null, postTypeId = null, limit = 50, startAfter = null }) => {
  const sorted = [...new Set([...Object.keys(posts), ...Object.keys(published)])]
    .map(postId => ({ postId, doc: posts[postId] || published[postId] }))
    .filter(({ doc }) => (!type || normalizePostType(doc?.type) === type) && (!postTypeId || doc?.postTypeId === postTypeId) && (!tag || (Array.isArray(doc?.tags) && doc.tags.includes(tag))))
    .sort((a, b) => postDate(b.doc).localeCompare(postDate(a.doc)) || (a.postId < b.postId ? -1 : a.postId > b.postId ? 1 : 0))
  const start = startAfter ? sorted.findIndex(entry => entry.postId === startAfter) + 1 : 0
  const page = sorted.slice(start, start + limit)
  return {
    postIds: page.map(entry => entry.postId),
    matched: sorted.length,
    nextStartAfter: (start + limit < sorted.length) ? (page.at(-1)?.postId || null) : null,
  }
}

const POST_DOC_OUTLINE_FIELDS = ['title', 'blurb', 'featuredImage', 'restrictionRuleId', 'publishAt', 'publishAtTimezone', 'publishAtError']

// One post as its fields and its body outline (outlineBody), instead of the
// raw document.
const POST_OUTLINE_STANDARD_KEYS = new Set(['docId', 'uid', 'last_updated', 'doc_created_at', 'postTypeProjection', 'postTypeSchema', 'postTypeId', 'publishedAt', 'publishAt', 'publishAtTimezone', 'hidePublishedDate', 'name', 'title', 'blurb', 'tags', 'featuredImage', 'restrictionRuleId', 'type', 'event'])
// - postValues: a custom entry's detail values keyed by field path (what
//   post.update fields.values accepts back), from its defining page; without
//   it, the entry's non-standard keys.
export const buildPostOutline = ({ postId, post = {}, source = 'draft', status = null, paths = [], blocks = {}, includeValues = true, includeSchema = false, postValues = null }) => ({
  postId,
  source,
  name: String(post.name || ''),
  paths,
  status,
  type: normalizePostType(post.type),
  ...Object.fromEntries(POST_DOC_OUTLINE_FIELDS.map(key => [key, typeof post[key] === 'string' ? post[key] : ''])),
  ...((Array.isArray(post.featuredImages) && post.featuredImages.length) ? { featuredImages: [...post.featuredImages] } : {}),
  tags: Array.isArray(post.tags) ? [...post.tags] : [],
  ...(normalizePostType(post.type) === 'event' ? { event: normalizePostEvent(post.event) } : {}),
  publishedAt: post.publishedAt || null,
  hidePublishedDate: post.hidePublishedDate === true,
  imported: isPlainObject(post.legacyBlog),
  doc_created_at: post.doc_created_at ?? null,
  last_updated: post.last_updated ?? null,
  ...(post.postTypeId ? { postTypeId: post.postTypeId, ...(includeValues ? { values: isPlainObject(postValues) ? clone(postValues) : Object.fromEntries(Object.entries(post).filter(([key]) => !POST_OUTLINE_STANDARD_KEYS.has(key))) } : {}) } : {}),
  body: outlineBody({ content: post.content, structure: post.structure, blocks, includeValues, includeSchema }),
  blockIds: Array.isArray(post.blockIds) ? [...post.blockIds] : derivePostBlockIds(post),
})

// ---- Operation specs ----
//
// What every operation accepts, declared once: the checks in
// functions/cmsOperations.js enforce it (tests prove each declared rule is
// refused when broken), and cms_contract serves the operations contract
// generated from it (renderOperationsContract). Explanations here are the
// defaults; docs/features/cms/agent-contracts-design.md has the plan for
// editable overrides.
//
// Field types: docId (a Firestore document id), string, text (a non-empty
// string), boolean, integer, object, list, json (a JSON object as a string).
// `required` fields are refused when missing; `values` lists the allowed
// values; `fields` lists the keys an object may hold.

const docIdField = (note, extra = {}) => ({ type: 'docId', required: true, note, ...extra })
const siteIdField = docIdField('Site document id (cms_list_pages, the Hub URL).')
const pageIdField = docIdField('Draft page id (cms_list_pages).')
const postIdField = docIdField('Draft post id (cms_list_posts).')
const instanceIdField = docIdField('Block instance id (cms_get_page or cms_get_post).')
const indexField = { type: 'integer', note: 'Row position; 0 is the first row. Out-of-range values are clamped.' }
const valuesField = { type: 'object', note: 'Field values for the block, validated against its schema. Under 200 KB.' }

export const CMS_OPERATION_SPECS = Object.freeze({
  'theme.create': {
    scope: 'organization',
    writes: 'themes',
    summary: 'Create a theme. Theme and Head JSON default to the standard new-theme values when omitted.',
    effect: '`themes/{id}` with the shared new-theme Theme and Head JSON defaults when omitted, `extraCSS: \'\'`, `version: 1`, `defaultPages: []`, empty root menus',
    input: {
      themeId: { type: 'docId', note: 'Optional id; generated when omitted.' },
      fields: { type: 'object', required: true, fields: ['name', 'theme', 'headJSON', 'extraCSS', 'defaultPages', 'defaultMenus', 'defaultSiteSettings'], note: '`name` is required; `theme` and `headJSON` are JSON object strings; new themes must use the standard token names.' },
    },
    result: '{ themeId }',
    problems: ['theme.exists', 'theme.fields', 'theme.name-required', 'theme.json-required', 'theme.token-names'],
  },
  'theme.update': {
    scope: 'organization',
    writes: 'themes',
    summary: 'Change fields of a theme no published site uses.',
    effect: 'The listed fields. Refused when the theme is live (Invariants)',
    input: {
      themeId: docIdField('Theme id (cms_find_theme).'),
      fields: { type: 'object', required: true, fields: ['name', 'theme', 'headJSON', 'extraCSS', 'defaultPages', 'defaultMenus', 'defaultSiteSettings'], note: 'Only the listed fields change.' },
    },
    result: '{ themeId }',
    problems: ['theme.not-found', 'theme.fields', 'theme.no-fields', 'theme.token-names', 'theme.live'],
  },
  'theme.propose': {
    scope: 'organization',
    writes: 'themes',
    summary: 'Propose a change to a theme, for a person to review and apply in the Hub\'s theme editor. The theme is unchanged.',
    effect: '`themeProposals/{id}`: `{ themeId, fields, note, status: \'open\', createdBy, createdAt }`; the theme is unchanged. A person reviews it in the Hub\'s theme editor (Theme Proposals): applying saves `fields` over the theme and sets `status: \'applied\'`, `appliedBy`, `appliedAt`; rejecting sets `status: \'rejected\'`, `rejectedBy`, `rejectedAt`',
    input: {
      themeId: docIdField('Theme id (cms_find_theme).'),
      fields: { type: 'object', required: true, fields: ['name', 'theme', 'headJSON', 'extraCSS', 'defaultPages', 'defaultMenus', 'defaultSiteSettings'], note: 'The proposed values.' },
      note: { type: 'string', note: 'What the change is for, shown to the reviewer. Up to 2000 characters.' },
    },
    result: '{ themeId, proposalId }',
    problems: ['theme.not-found', 'theme.fields', 'theme.no-fields', 'theme.token-names'],
  },
  'site.create': {
    scope: 'organization',
    writes: 'sites',
    summary: 'Create a site as the Hub\'s new-site form does, with a draft page for each entry of the theme\'s default menus.',
    effect: '`sites/{auto id}` as the Hub\'s new-site form saves it (Document shapes), and one draft page per theme default-menu entry. Users, members-only content and the AI agent are left to the Hub\'s site settings.',
    input: {
      name: { type: 'text', required: true },
      theme: { type: 'docId', required: true, note: 'An existing theme id.' },
      domains: { type: 'list', required: true, note: 'At least one domain, each 45 characters or fewer.' },
      settings: { type: 'object', fields: SITE_CREATE_FIELDS, note: '`forwardApex` is true or false, `allowedThemes` a list that includes `theme`, the rest strings.' },
    },
    result: '{ siteId, pageIds }',
    problems: ['site.name-required', 'site.theme-required', 'theme.not-found', 'site.domains', 'fields.not-allowed', 'fields.type', 'site.allowed-themes', 'site.splash-color', 'structured-data'],
  },
  'site.update': {
    scope: 'site',
    writes: 'sites',
    summary: 'Change the draft site\'s SEO fields. Published site settings change when the site is published from the Hub.',
    effect: 'Those fields on the draft site document (`sites/{siteId}`); published site settings are unchanged until the site is published from the Hub. Other settings stay with the Hub\'s site settings',
    input: {
      siteId: siteIdField,
      fields: { type: 'object', required: true, fields: SITE_UPDATE_FIELDS, note: 'Strings.' },
    },
    result: '{ siteId }',
    problems: ['site.not-found', 'fields.not-allowed', 'fields.type', 'site.no-fields', 'structured-data'],
  },
  'site.settings': {
    scope: 'site',
    writes: 'sites',
    summary: 'Set the draft site\'s branding, contact, social, menu position, tracking and sitemap settings. Published site settings change when the site is published from the Hub.',
    effect: 'Those settings on the draft site document (`sites/{siteId}`); published site settings are unchanged until the site is published from the Hub. Image settings must be Hub media URLs (`cms_upload_media`). Domains and `forwardApex` change live routing and stay with a person in the Hub',
    input: {
      siteId: siteIdField,
      settings: { type: 'object', required: true, fields: SITE_SETTINGS_FIELDS, note: '`trackingConsentEnabled` is true or false, `sitemap` an object, the rest strings. `logoType` is image or text, `menuPosition` left, center or right, `contactEmail` an email address. An empty string clears a setting. `sitemap` is `{ posts, collections, apis }` (sites-and-pages contract, Per-site sitemap configuration): `posts` is a map of true/false Enable Sitemap choices for `post`, `event` and `page:<pageId>` (this site\'s custom post types), merged into the stored choices; `collections` and `apis` (the Dev Mode lists) replace the stored lists when given. Generated post sitemap entries follow when a person publishes the site settings.' },
    },
    result: '{ siteId }',
    problems: ['site.not-found', 'site.templates-site', 'fields.not-allowed', 'fields.type', 'site.settings-media', 'site.analytics-id', 'site.splash-color', 'site.sitemap', 'site.no-fields'],
  },
  'site.menus': {
    scope: 'site',
    writes: 'sites',
    summary: 'Replace the draft site\'s menus: order, folders, menu titles and external links, with the checks the Hub\'s menu editor keeps.',
    effect: 'The site\'s `menus` (sites-and-pages contract, Menus), whole. Every draft page is listed exactly once (`Not In Menu` keeps a page routable but out of the navigation), page entries keep the page\'s slug (pages are renamed and deleted in the Hub), slugs are unique among siblings and across the root menus, and both root menus stay. Pages and published menus are unchanged until the site is published',
    input: {
      siteId: siteIdField,
      menus: { type: 'object', required: true, note: '`{ \'Site Root\': [entry], \'Not In Menu\': [entry], ...otherMenus }`; entries are pages `{ name: slug, menuTitle, item: pageId }`, folders `{ name, menuTitle, item: { folderSlug: [entry] } }` or links `{ name, item: { type: \'external\', url } }`. Read the current menus with cms_list_pages.' },
    },
    result: '{ siteId }',
    problems: ['site.not-found', 'site.templates-site', 'menus.shape', 'menus.page-not-found', 'menus.slug', 'menus.link', 'menus.duplicate-slug', 'menus.page-twice', 'menus.page-missing'],
  },
  'site.syncedValues': {
    scope: 'site',
    writes: 'sites',
    summary: 'Set the field values a synced block (site header, footer, other site chrome) shares across a site\'s draft pages.',
    effect: 'Every draft page of the site that has the synced block, in one write: the newest instance (its `values` merged unless `replace`) replaces the others, each placement keeping its id, with one new `blockUpdatedAt`. The page that held the newest instance also takes `version` + 1. Published pages are unchanged until a person publishes them; publishing one page that has the block should update the others (`syncPublishedSyncedBlocks`), but publish them all on a large site. Template v2 only',
    input: {
      siteId: siteIdField,
      blockId: docIdField('Library block id of the synced block (cms_get_page shows it with `synced: true`).'),
      values: { ...valuesField, required: true, note: 'The fields to change, validated against the block\'s schema. Under 200 KB. A list field is replaced whole: read it with cms_get_page and send every item.' },
      replace: { type: 'boolean', default: false, note: 'Replace all values instead of merging.' },
    },
    result: '{ siteId, blockId, pageId, instanceId, pages }',
    problems: ['site.not-found', 'instance.not-found', 'block.not-synced', 'values.template-v1', 'values.invalid', 'values.schema', 'site.too-large'],
  },
  'template.create': {
    scope: 'organization',
    writes: 'sites',
    summary: 'Create a template page on the templates site, as the Hub\'s new-template form does. Build it with the page block operations (siteId "templates").',
    effect: '`sites/templates/pages/{uuid}`: the new-template form\'s page (Document shapes, Template page) with `fields` applied in the same write. Templates are copied when a theme seeds a site or a page or post is created from one, so pages made earlier keep their copies',
    input: {
      name: { type: 'text', required: true, note: 'The template name; pages seeded from it take their slug from the theme\'s default menus.' },
      templateType: { type: 'list', values: TEMPLATE_TYPES, default: ['Page'], note: '`["Page"]`, `["Post"]` or both: what the template is offered for (pages, new posts). Stored as the page\'s `type`.' },
      post: { type: 'boolean', default: false, note: 'A post template: an index page and a detail page (`postContent`) for a section. Its type is Page only.' },
      tags: { type: 'list', note: 'Strings.' },
      allowedThemes: { type: 'list', note: 'Theme ids the template is meant for; empty for any.' },
      fields: { type: 'object', fields: PAGE_UPDATE_FIELDS, note: 'SEO fields, as page.update.' },
    },
    closed: true,
    result: '{ siteId: \'templates\', templateId }',
    problems: ['template.name-required', 'template.type', 'fields.type', 'fields.not-allowed', 'theme.not-found', 'structured-data'],
  },
  'template.update': {
    scope: 'organization',
    writes: 'sites',
    summary: 'Change a template page\'s name, types, tags, themes and SEO fields. Its blocks change with the page block operations (siteId "templates").',
    effect: 'Those fields (`templateType` as `type`); `version` + 1. Pages already copied from the template keep their copies',
    input: {
      templateId: docIdField('Template page id (cms_list_pages with siteId "templates").'),
      fields: { type: 'object', required: true, fields: TEMPLATE_UPDATE_FIELDS, note: '`templateType`, `tags` and `allowedThemes` are lists, the rest strings.' },
    },
    result: '{ siteId: \'templates\', templateId }',
    problems: ['template.not-found', 'template.no-fields', 'template.name-required', 'template.type', 'fields.type', 'fields.not-allowed', 'theme.not-found', 'structured-data'],
  },
  'page.create': {
    scope: 'site',
    writes: 'sites',
    summary: 'Create a blank draft page and add it to a root menu.',
    effect: '`sites/{siteId}/pages/{uuid}`: the menu editor\'s blank page (`name` = unique root slug) with `fields` applied in the same write, and the site\'s `menus` with `{ name: slug, menuTitle: name, item: pageId }` added',
    input: {
      siteId: siteIdField,
      name: { type: 'text', required: true, note: 'The page title; its slug is made unique among root pages.' },
      menu: { type: 'string', values: ROOT_MENUS, default: 'Site Root' },
      fields: { type: 'object', fields: [...PAGE_UPDATE_FIELDS, ...PAGE_TYPE_FIELDS], note: 'SEO fields, and `post`/`postType`, as page.update.' },
    },
    result: '{ siteId, pageId, slug }',
    problems: ['site.not-found', 'page.templates-site', 'page.menu', 'page.name-required', 'fields.type', 'fields.not-allowed', 'page.post-type', 'structured-data'],
  },
  'page.update': {
    scope: 'site',
    writes: 'sites',
    summary: 'Change a draft page\'s SEO fields, and make it an index/detail page or a page-defined custom post type.',
    effect: 'Those fields; `version` + 1. `post: true` gives the page a post area (index and detail views, Page Settings\' Index/Detail checkbox). `postType: { enabled, icon, event }` (merged into the stored one) makes an index/detail page a custom post type: its page id is the type, its menu title the label, and the detail blocks marked `useForCustomPost` (page.placeBlock or page.setValues with area post) become the entry form; entries are made with post.create `postTypeId` and `values`. The page is prepared as the page editor saves it (post sources bound to the type). Turning `post` off keeps `postType`, as the editor does. Structured data rules in Invariants. Refused when it sets `structuredData` on a page with `structuredDataAiLocked: true` (custom structured data copied from its template), which the Hub\'s AI SEO also leaves alone; it is edited in the Hub\'s page settings. The other fields, `postStructuredData` included, stay open, as they do for the Hub\'s AI',
    input: {
      siteId: siteIdField,
      pageId: pageIdField,
      fields: { type: 'object', required: true, fields: [...PAGE_UPDATE_FIELDS, ...PAGE_TYPE_FIELDS], note: 'SEO fields are strings; `post` is true or false; `postType` is `{ enabled, icon, event }` (booleans and a Lucide icon name such as "Users"), and `enabled: true` needs `post: true`. `structuredData` is refused on a page whose structured data is AI-locked.' },
    },
    result: '{ siteId, pageId }',
    problems: ['site.not-found', 'page.not-found', 'fields.not-allowed', 'fields.type', 'page.no-fields', 'page.post-type', 'page.structured-data-locked', 'structured-data'],
  },
  'page.placeBlock': {
    scope: 'site',
    writes: 'sites',
    summary: 'Place a library block in a new full-width row of a draft page.',
    effect: 'A new instance and a new full-width row (Document shapes); `blockIds`; `version` + 1. A synced block (site chrome) copies the site\'s existing synced instance (`values`, `meta`, `protection`, `blockUpdatedAt`; its own instance id) and refuses `values`; the site\'s first instance of it starts from the schema defaults (`values` refused there too). Change shared values with `site.syncedValues`',
    input: {
      siteId: siteIdField,
      pageId: pageIdField,
      blockId: docIdField('Library block id (cms_find_block).'),
      values: valuesField,
      index: indexField,
      area: { type: 'string', values: ['main', 'post'], default: 'main', note: '`post` places it in the page\'s post area.' },
      useForCustomPost: { type: 'boolean', default: false, note: 'On a custom post type page (postType.enabled), with area post: the block\'s editable fields become part of every entry of the type (Use for Post Editor).' },
    },
    result: '{ siteId, pageId, instanceId, rowId }',
    problems: ['site.not-found', 'page.not-found', 'area.invalid', 'block.not-found', 'block.not-allowed-here', 'block.synced-values', 'values.template-v1', 'values.invalid', 'values.schema', 'instance.custom-post'],
  },
  'page.setValues': {
    scope: 'site',
    writes: 'sites',
    summary: 'Set field values on a placed block instance (Template v2, not synced), or mark a custom post type\'s detail block for its entries.',
    effect: 'The instance\'s `values` (merged unless `replace`), `blockUpdatedAt`; `version` + 1. Template v2, non-synced instances only (`site.syncedValues` changes a synced block). `useForCustomPost` sets the instance flag of the same name on a post-area block of a custom post type page, as the block editor\'s Use for Post Editor checkbox does, and prepares the page as the page editor saves it',
    input: {
      siteId: siteIdField,
      pageId: pageIdField,
      instanceId: instanceIdField,
      values: { ...valuesField, note: 'Field values for the block, validated against its schema. Under 200 KB. Required unless useForCustomPost is given.' },
      replace: { type: 'boolean', default: false, note: 'Replace all values instead of merging.' },
      useForCustomPost: { type: 'boolean', note: 'Custom post type pages only, post-area blocks: true makes the block\'s editable fields part of every entry; false returns them to the page.' },
    },
    result: '{ siteId, pageId, instanceId }',
    problems: ['site.not-found', 'page.not-found', 'instance.not-found', 'values.template-v1', 'block.synced-values', 'values.invalid', 'values.schema', 'instance.custom-post'],
  },
  'page.removeBlock': {
    scope: 'site',
    writes: 'sites',
    summary: 'Remove a block instance; rows left empty are removed.',
    effect: 'The instance, its column reference, rows left empty; `blockIds`; `version` + 1',
    input: { siteId: siteIdField, pageId: pageIdField, instanceId: instanceIdField },
    result: '{ siteId, pageId }',
    problems: ['site.not-found', 'page.not-found', 'instance.not-found'],
  },
  'page.moveBlock': {
    scope: 'site',
    writes: 'sites',
    summary: 'Move a block instance to another row position in its area.',
    effect: 'The area\'s rows (`structure` or `postStructure`); `version` + 1. An instance alone in its row moves with the row (layout and settings unchanged); one sharing a row leaves its column for a new full-width row (Document shapes). Rows left empty are removed, as `page.removeBlock` removes them. The instance, its values, meta and synced state, and `blockIds` are unchanged. Refused for moves between the main and post areas, an instance in no row, and a move that changes nothing',
    input: {
      siteId: siteIdField,
      pageId: pageIdField,
      instanceId: instanceIdField,
      index: { ...indexField, required: true },
      area: { type: 'string', values: ['main', 'post'], note: 'Must be the instance\'s own area.' },
    },
    result: '{ siteId, pageId, instanceId, rowId, index, area }',
    problems: ['site.not-found', 'page.not-found', 'instance.not-found', 'area.invalid', 'move.cross-area', 'move.index', 'move.no-row', 'move.no-change'],
  },
  'block.create': {
    scope: 'organization',
    writes: 'blocks',
    summary: 'Create a library block after the Hub\'s import check.',
    effect: '`blocks/{docId}` after the Hub import check (`checkImportedBlock`), filled with the new-block defaults. Refused if the block exists',
    input: {
      block: { type: 'object', required: true, note: 'A block document with its `docId` (blocks contract). Check it with cms_validate first.' },
    },
    result: '{ blockId }',
    problems: ['block.document', 'block.exists', 'block.design-reference', 'block.validation', 'block.tags'],
  },
  'block.draft': {
    scope: 'organization',
    writes: 'blocks',
    summary: 'Save an unreleased draft of a library block; a developer releases it in the Hub.',
    effect: 'A draft revision through the same save as `cms-saveBlockDraft`, with `source: \'agent\'` and its base check (`edge/docs/data-contracts/cms-blocks/README.md`, Revisions). Fields `definition` leaves out keep the current definition\'s; a Template v2 `template` follows `content`; `null` removes a field',
    input: {
      blockId: docIdField('Library block id (cms_find_block).'),
      definition: { type: 'object', required: true, note: 'The block definition; `content` is required. Fields left out keep their current values; `null` removes one.' },
      baseHash: { type: 'string', required: true, note: 'cms_block_base\'s baseHash for the definition you started from.' },
      baseRevision: { type: 'integer', note: 'The revision you started from, when known.' },
    },
    result: '{ blockId, status, releasedRevision, draftRevision } (status saved, unchanged or discarded)',
    problems: ['block.not-found', 'block.definition', 'block.base-hash-required', 'block.changed', 'block.design-reference', 'block.validation', 'block.tags'],
  },
  'post.create': {
    scope: 'site',
    writes: 'sites',
    summary: 'Create a draft post as the post editor does. Nothing is published.',
    effect: '`sites/{siteId}/posts/{auto id}` as the post editor saves a new post (Document shapes, Post), with the slug made unique among the site\'s draft posts (`-1`, `-2`…; a notice says so). With `templateId`, the template\'s body is copied as the new-post dialog copies it. Nothing is published.',
    input: {
      siteId: siteIdField,
      title: { type: 'text', required: true },
      blurb: { type: 'text', required: true, max: POST_BLURB_MAX, note: 'Preview text.' },
      name: { type: 'string', note: 'Slug; made from the title when omitted, and made unique.' },
      tags: { type: 'list', note: 'Strings.' },
      featuredImage: { type: 'string', note: 'One image URL or storage path.' },
      postType: { type: 'string', values: ['post', 'event'], default: 'post', note: 'The post\'s kind; `type` is the operation.' },
      event: { type: 'object', note: 'For events (posts contract, Events).' },
      templateId: { type: 'docId', note: 'A Post template page on the templates site; its body is copied.' },
      postTypeId: { type: 'docId', note: 'An enabled custom type defining page in this site. Cannot be combined with templateId.' },
      values: { type: 'object', note: 'For postTypeId: editable semantic field paths and values from its detail schema. No copied layout.' },
    },
    closed: true,
    result: '{ siteId, postId, name }',
    problems: ['site.not-found', 'fields.not-allowed', 'post.title-required', 'post.blurb-required', 'post.blurb-too-long', 'post.tags', 'post.featured-image', 'post.type', 'post.event', 'post.slug', 'post.template-not-found', 'post.template-type'],
  },
  'post.update': {
    scope: 'site',
    writes: 'sites',
    summary: 'Change a draft post\'s fields with the post editor\'s rules.',
    effect: 'Those fields and `last_updated`/`uid`, with the editor\'s rules: title and blurb required, blurb at most 250 characters, `name` slugified and made unique (a title change keeps the slug, as for a saved post in the editor), `event` merged into the post\'s event and recomputed for events, `restrictionRuleId` empty or one of the site\'s `restrictedContent.rules` ids. Other fields are refused',
    input: {
      siteId: siteIdField,
      postId: postIdField,
      fields: { type: 'object', required: true, fields: POST_UPDATE_FIELDS, note: 'Publication, scheduling and dates are set in the Hub.' },
    },
    result: '{ siteId, postId }',
    problems: ['site.not-found', 'post.not-found', 'post.no-fields', 'fields.not-allowed', 'post.title-required', 'post.blurb-required', 'post.blurb-too-long', 'post.tags', 'post.featured-image', 'post.slug', 'post.type', 'post.event', 'post.restriction-rule'],
  },
  'post.placeBlock': {
    scope: 'site',
    writes: 'sites',
    summary: 'Place a library block (one whose types include Post) in a new row of a draft post.',
    effect: 'As `page.placeBlock`, in the post\'s `content`/`structure`, with a post row (Document shapes, Post) and post `blockIds`. Refused for blocks the post editor\'s picker doesn\'t offer: a block\'s types must include `Post` (no type counts as `Page`). Posts have one body: `area` is refused',
    input: { siteId: siteIdField, postId: postIdField, blockId: docIdField('Library block id (cms_find_block).'), values: valuesField, index: indexField },
    result: '{ siteId, postId, instanceId, rowId }',
    problems: ['site.not-found', 'post.not-found', 'post.area', 'post.legacy-body', 'block.not-found', 'block.not-allowed-here', 'block.synced-values', 'values.template-v1', 'values.invalid', 'values.schema'],
  },
  'post.setValues': {
    scope: 'site',
    writes: 'sites',
    summary: 'Set field values on a block instance in a draft post, as page.setValues.',
    effect: 'As `page.setValues`',
    input: { siteId: siteIdField, postId: postIdField, instanceId: instanceIdField, values: { ...valuesField, required: true }, replace: { type: 'boolean', default: false } },
    result: '{ siteId, postId, instanceId }',
    problems: ['site.not-found', 'post.not-found', 'post.area', 'post.legacy-body', 'instance.not-found', 'values.template-v1', 'block.synced-values', 'values.invalid', 'values.schema'],
  },
  'post.moveBlock': {
    scope: 'site',
    writes: 'sites',
    summary: 'Move a block instance to another row of a draft post, as page.moveBlock.',
    effect: 'As `page.moveBlock`; an instance leaving a shared row gets a post row',
    input: { siteId: siteIdField, postId: postIdField, instanceId: instanceIdField, index: { ...indexField, required: true } },
    result: '{ siteId, postId, instanceId, rowId, index, area }',
    problems: ['site.not-found', 'post.not-found', 'post.area', 'post.legacy-body', 'instance.not-found', 'move.index', 'move.no-row', 'move.no-change'],
  },
  'post.removeBlock': {
    scope: 'site',
    writes: 'sites',
    summary: 'Remove a block instance from a draft post, as page.removeBlock.',
    effect: 'As `page.removeBlock`',
    input: { siteId: siteIdField, postId: postIdField, instanceId: instanceIdField },
    result: '{ siteId, postId }',
    problems: ['site.not-found', 'post.not-found', 'post.area', 'post.legacy-body', 'instance.not-found'],
  },
})

// What each problem code means and how to fix it. Every code a check
// reports is listed here (tests enforce both directions).
export const CMS_OPERATION_PROBLEMS = Object.freeze({
  'theme.exists': 'A theme with that id exists. Leave themeId out, or change it with theme.update or theme.propose.',
  'theme.fields': 'A theme field has the wrong form: theme and headJSON must be JSON object strings, extraCSS a string.',
  'theme.name-required': 'New themes need fields.name.',
  'theme.json-required': 'New themes need their Theme JSON (fields.theme).',
  'theme.not-found': 'No theme with that id in this organization (cms_find_theme).',
  'theme.no-fields': 'fields has nothing to change.',
  'theme.live': 'A published site uses this theme, so changes would go live at once. Use theme.propose; a person applies it in the theme editor.',
  'theme.token-names': 'The Theme JSON uses non-standard token names. New and standard themes must keep the standard names (themes contract).',
  'structured-data': 'Structured data must be valid JSON-LD. Read the message for the exact error.',
  'site.not-found': 'No site with that id in this organization (cms_list_pages lists a site\'s pages; the Hub shows site ids).',
  'site.name-required': 'New sites need a name.',
  'site.theme-required': 'New sites need a theme (an existing theme id).',
  'site.domains': 'Sites need at least one domain, each 45 characters or fewer.',
  'site.allowed-themes': 'settings.allowedThemes must include the site\'s theme.',
  'site.no-fields': 'fields has nothing to change.',
  'fields.not-allowed': 'The operation can\'t set that field; the message lists the ones it can. The rest are set in the Hub.',
  'fields.type': 'A field has the wrong type; the message says which type it needs.',
  'page.not-found': 'No draft page with that id on the site (cms_list_pages).',
  'page.templates-site': 'Template pages are created with template.create; page.create is for site pages.',
  'site.templates-site': 'The templates site has no settings or menus of its own; change templates with template.update and the page block operations.',
  'site.analytics-id': 'trackingGoogleAnalytics must be the site\'s own GA4 measurement ID: G- followed by capital letters and numbers.',
  'site.splash-color': 'splashBackgroundColor must be a color key of the site\'s theme (`theme.extend.colors`, dots for nested colors, the parent key for a DEFAULT), never a CSS color; the message lists the keys.',
  'site.settings-media': 'Image settings must be Hub media URLs: upload the file with cms_upload_media and use the URL it returns.',
  'site.sitemap': 'sitemap is invalid: posts choices must be true/false for "post", "event" or "page:<id>" of an enabled custom post type on this site; collection and API entries follow the Sitemaps tab\'s rules. The message says which.',
  'menus.shape': 'menus has the wrong form; the message says where (sites-and-pages contract, Menus).',
  'menus.page-not-found': 'A menu entry names a page that is not a draft page on the site (cms_list_pages).',
  'menus.slug': 'A page entry\'s name must be the page\'s slug (rename pages in the Hub), and folder slugs are lowercase letters, numbers and dashes.',
  'menus.link': 'An external link\'s url must be a site path ("/..." or "#...") or start with https://, http://, mailto: or tel:.',
  'menus.duplicate-slug': 'Two entries share a slug among siblings, or a slug is used in both root menus.',
  'menus.page-twice': 'A page is listed more than once; list each page once.',
  'menus.page-missing': 'A draft page is in no menu. List it, or put it in "Not In Menu"; pages are deleted in the Hub.',
  'template.name-required': 'Templates need a name.',
  'template.type': 'templateType must list Page and/or Post; a post template (post: true) is Page only.',
  'template.not-found': 'No template page with that id on the templates site (cms_list_pages with siteId "templates").',
  'template.no-fields': 'fields has nothing to change.',
  'page.menu': 'menu must be one of the root menus.',
  'page.name-required': 'New pages need a name.',
  'page.no-fields': 'fields has nothing to change.',
  'page.post-type': '`post` must be true or false, and `postType` `{ enabled, icon, event }` with a Lucide icon name; a custom post type needs post: true.',
  'instance.custom-post': 'useForCustomPost only applies to a post-area block on a custom post type page (postType.enabled), and must be true or false. A block whose schema field is named like a standard post field (name, title, blurb, tags, featuredImage, hidePublishedDate, event) is refused: rename the key or its postField in the library block.',
  'page.structured-data-locked': 'The page\'s structured data came from its template and is AI-locked; change it in the Hub\'s page settings. The other fields can still change.',
  'block.not-found': 'No library block with that id (cms_find_block). New blocks use block.create.',
  'block.not-allowed-here': 'This block can\'t go here; for posts, the block\'s types must include Post.',
  'block.synced-values': 'A synced block\'s values are shared across the site. Change them with site.syncedValues (in a post, in the Hub).',
  'site.too-large': 'The draft pages with the block are too large to write in one transaction. Edit the block in the Hub.',
  'block.not-synced': 'The block is not synced on this site. Change each instance with page.setValues.',
  'block.document': 'block must be a block document object.',
  'block.exists': 'A block with that docId exists. Change it with block.draft.',
  'block.design-reference': 'meta.design has the wrong form (blocks contract, design references).',
  'block.validation': 'The block fails the Hub\'s import check; the message starts with the validator\'s code. Check it with cms_validate and fix every error.',
  'block.tags': 'The block\'s tags break the organization\'s tag list or tag count rules.',
  'block.definition': 'definition must be a block definition object with string content.',
  'block.base-hash-required': 'baseHash is required: send cms_block_base\'s baseHash for the definition you started from.',
  'block.changed': 'The block changed in the Hub since you read it. Read cms_block_base again, reapply your change, and send the new baseHash.',
  'values.template-v1': 'Values can only be set on Template v2 blocks; Template v1 blocks are edited in the Hub.',
  'values.invalid': 'values must be an object under 200 KB.',
  'values.schema': 'A value doesn\'t match the block\'s schema (unknown field, wrong type, missing required value, or out of bounds).',
  'instance.not-found': 'No block instance with that id (cms_get_page or cms_get_post).',
  'area.invalid': 'area must be one of the page\'s areas: "main" or "post" (when the page has a post area). Leave it out for main.',
  'move.cross-area': 'Blocks can\'t move between the main and post areas; remove it and place the block in the other area.',
  'move.index': 'index must be a whole number: the row position (0 is the first row).',
  'move.no-row': 'The instance isn\'t in any row; remove it and place the block again.',
  'move.no-change': 'The instance is already at that position.',
  'post.not-found': 'No draft post with that id on the site (cms_list_posts).',
  'post.no-fields': 'fields has nothing to change.',
  'post.title-required': 'Posts need a non-empty title.',
  'post.blurb-required': 'Posts need a non-empty blurb (preview text).',
  'post.blurb-too-long': 'The blurb is too long; the message gives the limit.',
  'post.tags': 'tags must be a list of strings.',
  'post.featured-image': 'featuredImage must be one image URL or storage path.',
  'post.type': 'The post kind/type definition or custom values are invalid; the message identifies the field or missing defining page. "The detail page fields changed" means a post-area field of the defining page changed after this entry was saved: a person reopens and saves the entry in the Hub before fields.values is accepted again.',
  'post.event': 'The event fields are invalid; the message says which (posts contract, Events). An event type\'s custom entry needs the same fields as a standard event, event.timezone included.',
  'post.slug': 'name must be a slug, like "spring-open-house".',
  'post.template-not-found': 'No page with that id on the templates site.',
  'post.template-type': 'The template page isn\'t a Post template.',
  'post.restriction-rule': 'restrictionRuleId must be empty or one of the site\'s restricted-content rules.',
  'post.area': 'Posts have one body; leave area out. A custom post type entry has no body at all: change it with post.update fields.values and edit the layout on its defining page.',
  'post.legacy-body': 'The post still has a legacy HTML body; open it once in the Hub\'s post editor to turn it into blocks.',
})

const markdownCell = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')

// Explanation overrides (agent-contract-notes): the key of each piece of
// default text an override can replace, and the text it replaces. Keys:
// `operation:<type>` (the summary), `field:<type>.<input>` (the input's note)
// and `problem:<code>` (the code's explanation).
export const CONTRACT_NOTE_MAX = 2000
export const contractNoteDefaults = (specs = CMS_OPERATION_SPECS, problems = CMS_OPERATION_PROBLEMS) => {
  const defaults = {}
  for (const [type, spec] of Object.entries(specs)) {
    defaults[`operation:${type}`] = spec.summary
    for (const [name, field] of Object.entries(spec.input))
      defaults[`field:${type}.${name}`] = field.note || ''
  }
  for (const [code, text] of Object.entries(problems))
    defaults[`problem:${code}`] = text
  return defaults
}

// Problems with a note before it is stored: an unknown key or bad text.
export const contractNoteProblems = (key, text) => {
  const problems = []
  if (!Object.prototype.hasOwnProperty.call(contractNoteDefaults(), key))
    problems.push(`Unknown note key "${key}". Keys are operation:<type>, field:<type>.<input> or problem:<code>.`)
  if (typeof text !== 'string' || !text.trim())
    problems.push('A note needs text.')
  else if (text.length > CONTRACT_NOTE_MAX)
    problems.push(`A note is at most ${CONTRACT_NOTE_MAX} characters.`)
  return problems
}

// The operations section of the operations contract, as Markdown. `notes`
// ({ key: text }) replaces the default text it names.
export const renderOperationsContract = (specs = CMS_OPERATION_SPECS, problems = CMS_OPERATION_PROBLEMS, notes = {}) => {
  const note = (key, fallback) => ((typeof notes?.[key] === 'string' && notes[key].trim()) ? notes[key].trim() : fallback)
  const lines = [
    '## Operations',
    '',
    'Generated from `CMS_OPERATION_SPECS` in `edge/lib/cmsOperations.js`, the definitions the checks enforce. Every operation is `{ type, ...input }`. Send it to `cms_check_operation`, then to `cms_run_operation` with the returned checksum. A refusal lists its messages in `problems` and their codes in `problemCodes` (Problem codes, below). Not supported: synced block values (edited in the Hub), Template v1 values, multi-column rows, and moving a block into another column or a whole multi-instance row.',
    '',
  ]
  const order = type => (CMS_OPERATION_TYPES.includes(type) ? CMS_OPERATION_TYPES.indexOf(type) : CMS_OPERATION_TYPES.length)
  for (const [type, spec] of Object.entries(specs).sort(([a], [b]) => order(a) - order(b))) {
    lines.push(`### \`${type}\``, '', note(`operation:${type}`, spec.summary), '', ...(spec.effect ? [`Writes: ${spec.effect}`, ''] : []), `Session: ${spec.scope}. Needs write access to ${spec.writes}. Result: \`${spec.result}\`.${spec.closed ? ' No other keys are accepted.' : ''}`, '', '| Input | Type | Required | Notes |', '| --- | --- | --- | --- |')
    for (const [name, field] of Object.entries(spec.input)) {
      const details = [
        field.values ? `One of ${field.values.map(value => `\`${value}\``).join(', ')}.` : '',
        field.default !== undefined ? `Default \`${field.default}\`.` : '',
        field.max ? `At most ${field.max} characters.` : '',
        field.fields ? `Keys: ${field.fields.map(key => `\`${key}\``).join(', ')}.` : '',
        note(`field:${type}.${name}`, field.note || ''),
      ].filter(Boolean).join(' ')
      lines.push(`| \`${name}\` | ${field.type} | ${field.required ? 'yes' : 'no'} | ${markdownCell(details)} |`)
    }
    lines.push('', `Refusals: ${spec.problems.map(code => `\`${code}\``).join(', ')}.`, '')
  }
  lines.push('### Problem codes', '', '| Code | Meaning and fix |', '| --- | --- |')
  for (const [code, text] of Object.entries(problems))
    lines.push(`| \`${code}\` | ${markdownCell(note(`problem:${code}`, text))} |`)
  return `${lines.join('\n')}\n`
}

// The marker in the operations contract that the generated section replaces
// when cms_contract serves it, with any explanation overrides applied.
export const OPERATIONS_CONTRACT_MARKER = '<!-- operations: generated from CMS_OPERATION_SPECS -->'
export const withGeneratedOperations = (markdown, notes = {}) => (String(markdown).includes(OPERATIONS_CONTRACT_MARKER)
  ? String(markdown).replace(OPERATIONS_CONTRACT_MARKER, renderOperationsContract(CMS_OPERATION_SPECS, CMS_OPERATION_PROBLEMS, notes).trimEnd())
  : String(markdown))

// ---- Document fields ----
//
// What each field of a CMS document means, for the contracts. Each kind
// names the builder that writes a new document; a field the builder doesn't
// write says who does (`writtenBy`). Tests check both directions: every key
// the builder writes is described here, and every described field is either
// written by the builder or says who writes it. cms_contract serves the
// tables in place of their markers (withGeneratedFields).
export const CMS_DOCUMENT_FIELDS = Object.freeze({
  'page': {
    builder: 'blankPagePayload',
    columns: ['Field', 'Type', 'Meaning'],
    fields: [
      { names: ['name'], type: 'string', meaning: 'The page\'s slug, unique across both root menus (`uniqueRootSlug`).' },
      { names: ['postType'], type: 'object, optional', meaning: '{ enabled, icon, event } opts an index/detail page into site-local values-only post entry. Identity is the defining page ID.', writtenBy: 'the Hub\'s page settings, `page.update` and pages copied from a template' },
      { names: ['post'], type: 'boolean', meaning: '"Is a Post Template": the page renders posts under its route; its `postContent` is the post view.', writtenBy: 'the Hub\'s page settings' },
      { names: ['type'], type: 'string array', meaning: 'Template pages only (`templates` site): `["Page"]`, `["Post"]` or both, where the template may be used.', writtenBy: 'the Hub\'s template editor' },
      { names: ['content'], type: 'array', meaning: 'Block instances of the page view (blocks contract, Block instance).' },
      { names: ['structure'], type: 'array', meaning: 'Rows of the page view: `[{ id, width, gap, background, verticalAlign, mobileOrder, marginXMode, paddingTop, paddingRight, paddingBottom, paddingLeft, marginTop, marginRight, marginBottom, marginLeft, tailwindClasses, columns: [{ id, span, blocks: [instanceId], tailwindClasses }] }]` (`createFullWidthRow`, `rowTailwindClasses`, `columnTailwindClasses`).', writtenBy: 'the page editor and the block operations' },
      { names: ['postContent'], type: 'array', meaning: 'Block instances of the post view of a post template page.' },
      { names: ['postStructure'], type: 'array', meaning: 'Rows of the post view, shaped as `structure`.', writtenBy: 'the page editor and the block operations' },
      { names: ['blockIds'], type: 'string array', meaning: 'Derived: the library block ids of every instance and column reference (`derivePageBlockIds`); the propagation and sync triggers query it.' },
      { names: ['metaTitle', 'metaDescription', 'structuredData'], type: 'strings', meaning: 'Page SEO. The default structured data is a `WebPage` with `isPartOf` the site and the `{{cms-url}}`, `{{cms-site}}` and `{{cms-logo}}` tokens (`buildPageStructuredData`).' },
      { names: ['structuredDataAiLocked'], type: 'boolean', meaning: 'True when the template\'s structured data is custom, so AI SEO edits leave it alone (`isCustomStructuredDataTemplate`): the Hub\'s AI SEO skips `structuredData`, and `page.update` refuses it. Set when a page is created from a template; nothing clears it.' },
      { names: ['postMetaTitle', 'postMetaDescription', 'postStructuredData'], type: 'strings', meaning: 'SEO of the post view, with each post\'s own tokens.' },
      { names: ['version'], type: 'number', meaning: 'Incremented on every save in the editor and every page operation (`getNextVersion`); the published copy carries the version it was published at.', writtenBy: 'the page editor and the page operations' },
      { names: ['doc_created_at', 'last_updated'], type: 'numbers', meaning: 'Timestamps.' },
    ],
  },
  'block-instance': {
    builder: 'buildInstanceFromLibraryBlock',
    columns: ['Field', 'Owner'],
    fields: [
      { names: ['id'], meaning: 'Instance, unique within the document.' },
      { names: ['blockId'], meaning: 'The library block\'s document id.' },
      { names: ['name'], meaning: 'Copied from the library at placement. The picker refreshes it when cloning a synced instance. It is **not** propagated when the library block is renamed.' },
      { names: ['content', 'template', 'templateVersion', 'schema', 'dataSources', 'isOverrideBlock', 'blockUpdatedAt'], meaning: 'Copied from the library block; see Propagation.' },
      { names: ['blockRevision'], meaning: 'The library revision this instance holds. Written by the release worker, and by `page.placeBlock` operations when placing a block.' },
      { names: ['values'], meaning: 'Instance-owned content. A Template v2 instance starts with each schema field\'s default `value`. The public renderer fills a field the instance has never saved from the schema default; saved values, including an empty string, are never replaced, and block releases never change instance `values`.' },
      { names: ['meta'], meaning: 'Instance-owned. Library `meta` keys are merged in, with `limit` excluded and `queryItems` reconciled; the library-only `meta.design` is never merged.' },
      { names: ['synced'], meaning: 'Instance setting: the instance shares one set of values across the site (site chrome).' },
      { names: ['protection'], meaning: 'Instance setting.', writtenBy: 'the page editor (copied from the site\'s existing instance when placing a synced block)' },
      { names: ['useForCustomPost'], meaning: 'Instance setting on a custom post type page\'s post-area block: its schema fields become the entry form. A field named like a standard post field (name, title, blurb, tags, featuredImage, hidePublishedDate, event) is refused.', writtenBy: 'the block field editor, `page.placeBlock` and `page.setValues`' },
    ],
  },
  'library-block': {
    writer: 'the `block.create` operation (the Hub\'s block import writes the same document)',
    columns: ['Field', 'Type', 'Meaning'],
    fields: [
      { names: ['name'], type: 'string, required', meaning: 'Display name. The public renderer resolves Vue overrides from the name copied into each instance, so renaming an override block affects only new placements. The Hub asks for confirmation first.' },
      { names: ['content'], type: 'string, required', meaning: 'Template markup. For Template v2 it must equal `template`.' },
      { names: ['templateVersion'], type: '`1` or `2`', meaning: 'Missing or any value other than `2` means Template v1.' },
      { names: ['template'], type: 'string', meaning: 'Template v2 markup.' },
      { names: ['schema'], type: 'object', meaning: 'Editable inputs keyed by field name (Schema inputs, below). Defaults live in `schema[field].value`.' },
      { names: ['dataSources'], type: 'object', meaning: 'Data Sources keyed by the name the template passes to `source("name")`. A declared source is fetched only when the template calls it.' },
      { names: ['values'], type: 'object, required', meaning: 'Library-level values. Normally `{}`; each instance owns its values.' },
      { names: ['meta'], type: 'object', meaning: 'Legacy Template v1 field metadata, including `queryItems`.', writtenBy: 'the Block Editor and imports, when the block has any' },
      { names: ['meta.design'], type: 'object', meaning: 'Library only. The design node the block was built from: `{ source: "figma", file, node, name? }` or `{ source: "handoff", path, section?, name? }`, the same object as the block package manifest\'s `design` entry. It is part of the definition (a draft carries it and a release writes it to the library block) and is never copied to instances: the Block Editor keeps it when saving a Template v2 block (`CMS_LIBRARY_META_KEYS` in `edge/composables/useCmsTemplateRuntimeMeta.js`), and the block picker drops it with the rest of the library `meta`. `block.create` and `block.draft` refuse any other shape (operations contract, `block.design-reference`).' },
      { names: ['tags', 'themes'], type: 'string arrays, required', meaning: 'Library filters. `themes` holds theme document ids from the same organization.' },
      { names: ['type'], type: '`["Page"]`, `["Post"]` or both', meaning: 'Where authors may place the block. A missing value becomes `["Page"]` on import.' },
      { names: ['previewType'], type: '`light` or `dark`', meaning: 'Hub preview surface.' },
      { names: ['isOverrideBlock'], type: 'boolean', meaning: 'Marks a block the public renderer replaces with a Vue component. Its CMS HTML is the fallback.' },
      { names: ['synced'], type: 'boolean, required', meaning: 'Synced blocks share one instance\'s values across pages.' },
      { names: ['version'], type: 'number, required', meaning: 'Hub document version counter.' },
      { names: ['blockUpdatedAt'], type: 'ISO string', meaning: 'Set when the definition changes. It is copied to instances.', writtenBy: 'the release worker and the Block Editor' },
      { names: ['releasedRevision'], type: 'integer or missing', meaning: 'The revision number of the definition on this document. Missing means revision 0, which is created lazily on the first edit.', writtenBy: 'the revision callables only' },
      { names: ['draftRevision'], type: 'integer, `null` or missing', meaning: 'The open draft revision, if any.', writtenBy: 'the revision callables and the release worker only' },
      { names: ['lastRevisionNumber'], type: 'integer or missing', meaning: 'The highest revision number used.', writtenBy: 'the revision callables and the release worker only' },
      { names: ['activeReleaseId'], type: 'string, `null` or missing', meaning: 'The release that owns the block while it runs. A newer release taking it over stops the older one.', writtenBy: 'the release callables and worker' },
      { names: ['lastReleaseId'], type: 'string or missing', meaning: 'The release that last wrote the definition. `blockUpdated` ignores a write that changes it.', writtenBy: 'the release worker' },
      { names: ['canary'], type: 'object, `null` or missing', meaning: '`{ revisionNumber, siteIds, releaseId, updatedAt }` while a revision is live only on some sites. Cleared when it is promoted, rolled back from every site, or replaced by any release to all sites.', writtenBy: 'the release worker' },
      { names: ['templateConversion'], type: 'object or `null`', meaning: 'Notes from converting a Template v1 block. Cleared to `null` after the Block Editor saves.', writtenBy: 'the Template v1 converter' },
      { names: ['docId', 'doc_created_at', 'last_updated', 'uid'], type: 'string, numbers, uid', meaning: 'Bookkeeping the Hub\'s document wrapper and the operations add: the document id, creation and last save times in milliseconds, and who saved last.' },
    ],
  },
  'revision': {
    writer: '`cms-saveBlockDraft` and the `block.draft` operation (a draft), and the first draft save of a block (revision 0)',
    columns: ['Field', 'Type', 'Meaning'],
    fields: [
      { names: ['number'], type: 'integer', meaning: 'The revision number, starting at 0.' },
      { names: ['status'], type: '`draft`, `releasing`, `canary`, `released`, `superseded` or `discarded`', meaning: 'Revision 0 starts as `released`; edited revisions start as `draft`. A block has at most one `draft`. A release marks its revision `releasing` (the definition is then frozen), then `released`; the revision it replaces becomes `superseded`.' },
      { names: ['definition'], type: 'object', meaning: '`content`, `template`, `templateVersion`, `schema`, `dataSources`, `isOverrideBlock`, `meta` and `values`, as present. `values` isn\'t propagated, but new placements copy it, so it waits for a release too.' },
      { names: ['baseNumber'], type: 'integer or `null`', meaning: 'The released revision the draft was edited from; `null` for revision 0.' },
      { names: ['source'], type: '`baseline`, `editor`, `import`, `page-editor`, `agent` or `implicit`', meaning: 'Where the latest save came from. `baseline` marks revision 0; `implicit` marks a definition written directly to the library block; `agent` marks a `block.draft` operation run with an agent key.' },
      { names: ['checks'], type: 'object', meaning: 'The release checks summary of the release that took it.', writtenBy: 'the release callables' },
      { names: ['releaseId', 'releasedBy', 'supersededBy'], type: 'string, uid, integer', meaning: 'The release that last took it, who started that release, and the revision that replaced it.', writtenBy: 'the release callables and worker' },
      { names: ['createdBy', 'updatedBy'], type: 'uid or `null`', meaning: 'Who created it and who last saved it.' },
      { names: ['createdAt', 'updatedAt', 'releasedAt'], type: 'ISO strings', meaning: 'When it was created, last saved and last released.' },
      { names: ['discardedBy', 'discardedAt'], type: 'uid, ISO string', meaning: 'Who discarded the draft, and when.', writtenBy: '`cms-discardBlockDraft`, and a draft save equal to the released definition' },
    ],
  },
  'release': {
    writer: '`cms-executeBlockRelease`, and the release worker as it runs',
    columns: ['Field', 'Meaning'],
    fields: [
      { names: ['blockId', 'revisionNumber', 'previousRevisionNumber'], meaning: 'What is released and what it replaces.' },
      { names: ['kind'], meaning: '`release` (a draft, or extending a canary), `promote` (a canary to all sites), `rollback` (an older revision) or `reapply` (the released one again).' },
      { names: ['scope'], meaning: '`all`, or `{ siteIds }` for a canary. A site-scoped release never changes the library block\'s definition. When it finishes it records itself as the block\'s `lastReleaseId`, so a partial canary or scoped rollback can be retried until a newer release takes the block.' },
      { names: ['implicit'], meaning: '`true` when started by a direct definition write. These releases skip the dry run and its checks.' },
      { names: ['status'], meaning: '`planned`, `running`, `completed`, `partial` (some targets failed; retryable), `failed` or `superseded` (a newer release took the block).' },
      { names: ['definition', 'beforeDefinition'], meaning: 'The frozen definition being released, and the one it replaces.' },
      { names: ['blockUpdatedAt'], meaning: 'The `blockUpdatedAt` written to instances and the library block.' },
      { names: ['revisionStatusBefore'], meaning: 'The revision\'s status when the release took it. A revision that was already live (`released` or `canary`, as in a reapply) returns to that status when the release finishes or is superseded; any other becomes `superseded`.' },
      { names: ['counts'], meaning: '`{ planned, done, skipped, failed }`. The final counts are recomputed from the targets.' },
      { names: ['checksum'], meaning: 'The dry run\'s checksum of the block, the revision\'s definition and the library definition it replaces, the released revision, scope and target paths.' },
      { names: ['checks', 'confirmedBreaking'], meaning: 'The release checks summary (also stored on the revision), and whether an admin confirmed breaking schema changes.' },
      { names: ['startedBy'], meaning: 'The admin who started the release.' },
      { names: ['retriedBy'], meaning: 'The admin who last retried it.', writtenBy: '`cms-retryBlockRelease`' },
      { names: ['createdAt', 'startedAt', 'updatedAt', 'completedAt'], meaning: 'ISO strings: created, started by the worker, last changed, finished.' },
      { names: ['chunkAttempts', 'error'], meaning: 'Worker health. The release fails after 5 consecutive failed worker runs.', writtenBy: 'the release worker' },
    ],
  },
  'site': {
    writer: 'the `site.create` operation, from `siteSettingsDefaults` (the Hub\'s new-site form writes the same document)',
    columns: ['Field', 'Type', 'Meaning'],
    fields: [
      { names: ['name'], type: 'string', meaning: 'Display name.' },
      { names: ['theme'], type: 'string', meaning: 'The theme document id the site renders with (themes contract).' },
      { names: ['allowedThemes'], type: 'string array', meaning: 'Themes the site may switch to; includes `theme`.' },
      { names: ['menus'], type: 'object', meaning: 'The site\'s menus (Menus, below). Seeded from the theme\'s `defaultMenus`.' },
      { names: ['domains'], type: 'string array', meaning: 'Public domains, each 45 characters or fewer, normalized and unique across the organization\'s sites.' },
      { names: ['forwardApex'], type: 'boolean', meaning: 'Redirect the apex domain to `www`.' },
      { names: ['canonicalDomain'], type: 'string', meaning: '"Forward All Sites To": the domain every other domain redirects to.', writtenBy: 'the Hub\'s site settings' },
      { names: ['logo', 'logoLight', 'logoText', 'logoType'], type: 'strings', meaning: 'Logo image, light-surface logo, text logo, and `image` or `text`.' },
      { names: ['brandLogoDark', 'brandLogoLight', 'favicon', 'appIcon'], type: 'strings', meaning: 'Brand marks, favicon and optional installed-app icon URLs.' },
      { names: ['splashImage', 'splashBackgroundColor'], type: 'strings', meaning: 'Splash artwork URL and background theme.extend.colors key (dot-separated for nested colors); empty means unset.' },
      { names: ['menuPosition'], type: 'string', meaning: 'Navigation alignment (`right` by default).' },
      { names: ['contactEmail', 'contactPhone'], type: 'strings', meaning: 'Contact details blocks read from the site record and contact forms send to.' },
      { names: ['metaTitle', 'metaDescription', 'structuredData'], type: 'strings', meaning: 'Site SEO. `structuredData` is a JSON-LD string; the default is a `WebSite` with a publisher `Organization` and the `{{cms-site}}` and `{{cms-logo}}` tokens (`buildSiteStructuredData`).' },
      { names: ['trackingFacebookPixel', 'trackingGoogleAnalytics', 'trackingAdroll', 'trackingAdrollPixelId'], type: 'strings', meaning: 'Tracking ids. `trackingGoogleAnalytics` is the site\'s own GA4 measurement id (`G-…`); a theme\'s default is never copied to it.' },
      { names: ['trackingGoogleAnalyticsOff'], type: 'boolean', meaning: 'The site deliberately has no Google Analytics, so readiness doesn\'t report a missing id. It doesn\'t stop a set id from loading.', writtenBy: 'the Hub\'s Tracking settings' },
      { names: ['trackingConsentEnabled', 'trackingConsentMessage'], type: 'boolean, string', meaning: 'The consent banner and its text (`DEFAULT_TRACKING_CONSENT_MESSAGE`).' },
      { names: ['analyticsEvents'], type: 'object', meaning: '`{ enabled, forms, contactClicks, accountSignUps, shares }`, all booleans, `false` by default (`normalizeAnalyticsEvents`): which events the public site sends to analytics.' },
      { names: ['sureFeedURL'], type: 'string', meaning: 'External feed URL.' },
      { names: ['socialFacebook', 'socialInstagram', 'socialTwitter', 'socialLinkedIn', 'socialYouTube', 'socialTikTok'], type: 'strings', meaning: 'Social profile URLs.' },
      { names: ['sitemap'], type: 'object', meaning: 'Per-site sitemap settings `{ posts, collections, apis }` (Per-site sitemap configuration). `posts` choices merge; `collections` and `apis` replace their lists, keeping the post rows the Hub generates (`managedPostType`).', writtenBy: 'the Hub\'s sitemap settings and `site.settings`' },
      { names: ['users'], type: 'string array', meaning: 'Site users; `users[0]` is the primary user whose profile fields sync with the site (Invariants). `[]` when an organization admin creates the site, else `[creator]`.' },
      { names: ['showMembersTab'], type: 'boolean', meaning: 'Members tab in the Hub.' },
      { names: ['restrictedContent'], type: 'object', meaning: '`{ enabled, allowSelfRegistration, registrationPricing, provider, defaultCurrency, registrationTermsUrl, loginHelpText, registrationSuccessMessage, rules }` (`restrictedContentDefaults`). New sites don\'t have it.', writtenBy: 'the Hub\'s members-only content settings' },
      { names: ['contactSpam'], type: 'object', meaning: '`{ enabled, mode, blockThreshold, allowedInquiryContext, blockedInquiryContext }` (`contactSpamDefaults`).' },
      { names: ['aiAgentUserId', 'aiInstructions'], type: 'strings', meaning: 'The AI agent user and its instructions; when either is set on creation, `aiBootstrapStatus` is written and the bootstrap worker runs.' },
      { names: ['aiBootstrapStatus'], type: 'string', meaning: '`queued`, then the worker\'s status.', writtenBy: 'the site creation trigger and the AI bootstrap worker' },
      { names: ['version'], type: 'number', meaning: 'Site version; incremented when the site settings are published and when a theme the published site uses changes.', writtenBy: 'site publishing and the theme trigger' },
      { names: ['pageVersions'], type: 'object', meaning: '`{ [pageId]: version }` of the published pages.', writtenBy: 'page publishing and the release worker' },
      { names: ['pageLastModified'], type: 'object', meaning: '`{ [pageId]: timestamp }` for the Sites page list; removed with the page.', writtenBy: '`onPageUpdated`' },
      { names: ['domainError', 'domainSyncRetriedAt'], type: 'string, timestamp', meaning: 'Domain sync state (Invariants).', writtenBy: 'the domain sync Functions' },
      { names: ['docId', 'doc_created_at', 'last_updated', 'uid'], type: 'string, numbers, uid', meaning: 'Bookkeeping the Hub\'s document wrapper and the operations add: the document id, creation and last save times in milliseconds, and who saved last.' },
    ],
  },
  'post': {
    writer: 'the `post.create` operation (the Hub\'s new-post dialog writes the same document)',
    columns: ['Field', 'Type', 'Meaning'],
    fields: [
      { names: ['name'], type: 'string, required', meaning: 'The post\'s slug, generated from the title and editable; unique within the site\'s posts (`ensureUniqueSlug`). It is the last route segment under the post template page.' },
      { names: ['title'], type: 'string, required', meaning: 'Title.' },
      { names: ['blurb'], type: 'string, required', meaning: 'Preview text, at most 250 characters (`POST_BLURB_MAX`).' },
      { names: ['tags'], type: 'string array', meaning: 'Free tags; a post with the `Field Notes` tag is an editorial post.' },
      { names: ['featuredImage'], type: 'string', meaning: 'One image URL or storage path. Older posts may carry `featuredImages` (an array); the first entry is used when `featuredImage` is empty.' },
      { names: ['content', 'structure'], type: 'arrays', meaning: 'The body: block instances and rows, as a page\'s (blocks contract, Block instance; sites and pages contract, Page). Copied from a Post template page when one is given.' },
      { names: ['blockIds'], type: 'string array', meaning: 'Derived: the library block ids of the instances; the propagation trigger queries it.' },
      { names: ['type'], type: '`post`, `event`, or `custom-<base32 page ID>`', meaning: 'Missing means `post`. Custom types use a stable case-preserving page identity encoded for existing lowercase indexes.' },
      { names: ['postTypeId'], type: 'string, optional', meaning: 'The defining index/detail page ID for a values-only custom post, within this same site.', writtenBy: 'custom post entry and post.create with postTypeId' },
      { names: ['postTypeSchema'], type: 'string, optional', meaning: 'A compact schema compatibility fingerprint; no detail schema is copied to the post.', writtenBy: 'custom post entry, draft operations and publication' },
      { names: ['postTypeProjection'], type: 'object, published custom posts', meaning: '{ fields, schema } records the published index dependencies and schema signature used for KV metadata.', writtenBy: 'custom post publication and the metadata refresh trigger' },
      { names: ['event'], type: 'object', meaning: 'For events: `{ startAt, endAt, timezone, startAtUtc, endAtUtc, isPast, unpublishPastEvent, locationName, locationAddress, isVirtual, meetingUrl, registrationUrl, capacity, status }`. `startAtUtc`, `endAtUtc` and `isPast` are computed from the local times and the timezone; `unpublishPastEvent` defaults to `true`; `status` is `scheduled`, `cancelled` or `completed`.' },
      { names: ['restrictionRuleId'], type: 'string', meaning: 'The site\'s restricted-content rule the post is limited to; empty for public posts.' },
      { names: ['publishAt', 'publishAtTimezone'], type: 'strings', meaning: 'A scheduled publication time and its timezone, on drafts only.', writtenBy: 'the Hub\'s post editor' },
      { names: ['hidePublishedDate'], type: 'boolean, optional', meaning: '`true` when the publication date is not public: `publishedAt` and `doc_created_at` then only order the post, and the JSON-LD has no dates.', writtenBy: 'importers and backfill scripts (no editor control; operations never write it)' },
      { names: ['publishAtError'], type: 'string', meaning: 'Why a scheduled publication was refused; cleared on the next successful publish.', writtenBy: 'the scheduled publisher' },
      { names: ['publishedAt'], type: 'ISO string', meaning: 'When the post was last published; on the draft and the snapshot.', writtenBy: 'post publishing' },
      { names: ['legacyBlog'], type: 'object', meaning: 'On posts imported from the legacy Clearwater blog: `{ sourceId, sourceUuid, sourceUrl, sourceSha256, sourcePublishedAt, conversionWarnings, importPublication }`. Audit metadata only; `sourcePublishedAt` is not the public date, and `importPublication: \'published\'` stops a re-run of the import from republishing a post that was unpublished by hand.', writtenBy: 'the Clearwater blog importer' },
      { names: ['docId', 'doc_created_at', 'last_updated', 'uid'], type: 'string, numbers, uid', meaning: 'Bookkeeping the Hub\'s document wrapper and the operations add. On a published post, `doc_created_at` is the publication time in milliseconds; the renderer orders by it.' },
    ],
  },
  'theme': {
    writer: 'the `theme.create` operation, from `createCmsThemeDefaults` and `createCmsThemeHeadDefaults` (the Hub\'s New Theme form writes the same document)',
    columns: ['Field', 'Type', 'Meaning'],
    fields: [
      { names: ['name'], type: 'string, required', meaning: 'Display name. The KV mirror does not publish it.' },
      { names: ['theme'], type: 'JSON object string', meaning: 'Theme JSON: Tailwind `extend` groups (`colors`, `fontFamily`, `borderRadius` and others), `apply`, `slots` and `variants` (`light`, `dark`). The public renderer and the Hub parse it.' },
      { names: ['headJSON'], type: 'JSON object string', meaning: 'Head markup as a Nuxt-style head object (`link`, `script`, `meta`, `style`). Font stylesheets go in `link`.' },
      { names: ['extraCSS'], type: 'string', meaning: 'CSS appended after the generated utilities: `@font-face` rules, decorative classes, patterns. `\'\'` when empty.' },
      { names: ['defaultPages'], type: 'array', meaning: 'Legacy list of template pages `{ pageId, name, menuTitle?, disableRename?, disableDelete? }`; used to seed a site only when `defaultMenus` is empty. `[]` on new themes.' },
      { names: ['defaultMenus'], type: 'object', meaning: 'The menus a new site starts with: `{ \'Site Root\': [entry], \'Not In Menu\': [entry] }`, shaped as a site\'s menus with template page ids. Each page entry becomes a page copied from the templates site.' },
      { names: ['defaultSiteSettings'], type: 'object', meaning: 'Site settings a new site takes for every setting still at its default (`buildThemeSettingsPayload`): the keys of `siteSettingsDefaults`, except the Google Analytics id, which is each site\'s own.', writtenBy: 'the theme operations and the theme editor, when set' },
      { names: ['version'], type: 'number', meaning: 'Hub document version counter; `1` on creation.' },
      { names: ['docId', 'doc_created_at', 'last_updated', 'uid'], type: 'string, numbers, uid', meaning: 'Bookkeeping the Hub\'s document wrapper and the operations add: the document id, creation and last save times in milliseconds, and who saved last.' },
    ],
  },
})

// One kind's field table as Markdown.
export const renderDocumentFields = (kind, registry = CMS_DOCUMENT_FIELDS) => {
  const entry = registry[kind]
  if (!entry)
    return ''
  const cell = value => String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const lines = [`| ${entry.columns.join(' | ')} |`, `| ${entry.columns.map(() => '---').join(' | ')} |`]
  for (const field of entry.fields) {
    const names = field.names.map(name => `\`${name}\``).join(', ')
    const meaning = cell(field.meaning + (field.writtenBy ? ` Written by ${field.writtenBy}.` : ''))
    lines.push(entry.columns.length === 3 ? `| ${names} | ${field.type || ''} | ${meaning} |` : `| ${names} | ${meaning} |`)
  }
  const origin = entry.builder ? `new documents are built by \`${entry.builder}\`` : `new documents are written by ${entry.writer}`
  lines.push('', `Generated from \`CMS_DOCUMENT_FIELDS\` (\`${kind}\`) in \`edge/lib/cmsOperations.js\`; ${origin}. A field with "Written by" is added later, not on creation.`)
  return `${lines.join('\n')}\n`
}

// For tests: how a stored document of `kind` differs from its table. `undescribed`
// are keys the document has and the table lacks; `unwritten` are top-level
// fields the table describes, the document lacks, and no `writtenBy` explains.
export const documentFieldGaps = (kind, doc = {}, registry = CMS_DOCUMENT_FIELDS) => {
  const fields = registry[kind]?.fields || []
  const described = fields.flatMap(field => field.names)
  const keys = Object.keys(doc || {})
  return {
    undescribed: keys.filter(key => !described.includes(key)),
    unwritten: fields.filter(field => !field.writtenBy).flatMap(field => field.names).filter(name => !name.includes('.') && !keys.includes(name)),
    duplicates: described.filter((name, index) => described.indexOf(name) !== index),
  }
}

// Markers `<!-- fields: <kind> generated from CMS_DOCUMENT_FIELDS -->` in a
// contract, replaced by that kind's table.
export const FIELDS_MARKER = /<!-- fields: ([a-z-]+) generated from CMS_DOCUMENT_FIELDS -->/g
export const withGeneratedFields = markdown => String(markdown).replace(FIELDS_MARKER, (marker, kind) => (CMS_DOCUMENT_FIELDS[kind] ? renderDocumentFields(kind).trimEnd() : marker))

// Every generated section of a contract: document fields, then operations
// with their explanation overrides.
export const withGeneratedContract = (markdown, notes = {}) => withGeneratedOperations(withGeneratedFields(markdown), notes)
