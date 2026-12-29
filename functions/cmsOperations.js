// CMS operations: validated, draft-only server writes for building sites
// (first-release plan, phase 3). Every operation follows the release
// pattern:
// - cms-checkOperation plans it and returns what would change, any problems
//   and a checksum of everything the plan read;
// - cms-runOperation plans it again inside a transaction and writes only if
//   the checksum still matches, so nothing that changed in between is
//   overwritten.
// Operations never write published pages or posts, releases or themes that
// live sites use. Every run is recorded in organizations/{orgId}/cmsOperations.
// Keep identical to edge/functions/cmsOperations.js.
const { createHash, randomUUID } = require('node:crypto')
const {
  logger,
  db,
  onCall,
  HttpsError,
  permissionCheck,
} = require('./config.js')
const { saveDraft } = require('./cmsBlockRevisions.js')
const { stableStringify } = require('./helpers/historyFilter')

const corePromise = import('./helpers/cmsOperations.mjs')
const revisionsCorePromise = import('./helpers/cmsBlockRevisions.mjs')
const validationPromise = import('./helpers/cmsBlockValidation.mjs')
const themeDefaultsPromise = import('./helpers/cmsThemeDefaults.mjs')
const loadImportCheck = () => Promise.all([
  import('./helpers/cmsBlockImport.mjs'),
  import('@edgedev/template-engine'),
])

const DOC_ID_PATTERN = /^[^/]{1,1500}$/
const PERMISSION_TARGETS = { theme: 'themes', page: 'sites', block: 'blocks', site: 'sites', post: 'sites', template: 'sites' }
const MAX_VALUE_BYTES = 200000

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const clone = value => JSON.parse(JSON.stringify(value))

const requireDocId = (value, label) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id || !DOC_ID_PATTERN.test(id) || id === '.' || id === '..')
    throw new HttpsError('invalid-argument', `A valid ${label} is required.`)
  return id
}

const optionalDocId = (value, label) => ((value === undefined || value === null || value === '') ? null : requireDocId(value, label))

const orgRefOf = orgId => db.collection('organizations').doc(orgId)

// Reads through the transaction when there is one, and remembers what it
// read, for the checksum.
const createReader = (transaction) => {
  const reads = []
  const record = (path, exists, data) => reads.push({ path, exists, data: exists ? stableStringify(data || {}) : null })
  return {
    reads,
    async doc(ref) {
      const snap = transaction ? await transaction.get(ref) : await ref.get()
      record(ref.path, snap.exists, snap.exists ? snap.data() : null)
      return snap
    },
    // Contents as well as membership: site.create copies template pages read
    // this way, so a template edited under the same id must stale the check.
    async query(query, label) {
      const snap = transaction ? await transaction.get(query) : await query.get()
      const docs = snap.docs.map(doc => ({ id: doc.id, data: doc.data() || {} }))
      record(label, !snap.empty, docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
      return snap
    },
  }
}

const checksumOf = (operation, reads) => createHash('sha256')
  .update(stableStringify({ operation, reads: [...reads].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) }))
  .digest('hex')

// A plan: `problems` stop the run; `writes` are applied in order; `summary`
// and `changes` describe them for the caller.
const createPlan = () => ({ problems: [], problemCodes: [], writes: [], changes: [], summary: [], result: {} })
// Adds refusals: `problems` keeps each message as the Hub shows it,
// `problemCodes` the matching code from CMS_OPERATION_PROBLEMS.
const problem = (plan, code, ...messages) => {
  for (const message of messages) {
    plan.problems.push(message)
    plan.problemCodes.push(code)
  }
}
const addWrite = (plan, ref, data, mode, description) => {
  plan.writes.push({ ref, data, mode })
  plan.changes.push({ path: ref.path, action: mode === 'set' ? 'create' : 'update' })
  if (description)
    plan.summary.push(description)
}

const stamp = (uid, now) => ({ last_updated: now, uid })

// Structured data must be valid JSON-LD (errors refuse the operation);
// token and hard-coded URL findings are notices.
const addStructuredDataFindings = (core, plan, fields) => {
  for (const key of ['structuredData', 'postStructuredData']) {
    if (typeof fields?.[key] !== 'string')
      continue
    const findings = core.structuredDataFindings(fields[key], { label: key, post: key === 'postStructuredData' })
    problem(plan, 'structured-data', ...findings.errors)
    if (findings.warnings.length)
      plan.notices = [...(plan.notices || []), ...findings.warnings]
  }
}

// ---- Themes ----

// A theme is live when a published site uses it: every theme write is copied
// to the public renderer and bumps those sites (onThemeWritten). A site
// counts as published when its published-site-settings name the theme, or
// when a site using the theme has published pages or published settings
// (settings only carry the theme once the site was published from the Hub).
const liveSitesForTheme = async (reader, orgId, themeId) => {
  const org = orgRefOf(orgId)
  const live = new Set()
  const settings = await reader.query(org.collection('published-site-settings').where('theme', '==', themeId), `organizations/${orgId}/published-site-settings?theme=${themeId}`)
  for (const doc of settings.docs)
    live.add(doc.id)
  const sites = await reader.query(org.collection('sites').where('theme', '==', themeId), `organizations/${orgId}/sites?theme=${themeId}`)
  for (const site of sites.docs) {
    if (live.has(site.id))
      continue
    const published = await reader.query(site.ref.collection('published').limit(1), `${site.ref.path}/published?limit=1`)
    const siteSettings = await reader.doc(org.collection('published-site-settings').doc(site.id))
    if (!published.empty || siteSettings.exists)
      live.add(site.id)
  }
  return [...live].sort()
}

// ---- Standard theme names (edge/docs/data-contracts/cms-themes/README.md) ----

const parseThemeJson = (value) => {
  try {
    const parsed = JSON.parse(value)
    return isPlainObject(parsed) ? parsed : null
  }
  catch {
    return null
  }
}

// splashBackgroundColor is a theme.extend.colors key: dots for nested colors,
// the parent key for a DEFAULT (the Hub's swatch list, cmsSplashScreen.js).
const themeColorKeys = (theme) => {
  const keys = new Set()
  const visit = (values, prefix = '') => {
    for (const [key, value] of Object.entries(values || {})) {
      const name = key === 'DEFAULT' ? prefix : [prefix, key].filter(Boolean).join('.')
      if (typeof value === 'string' && value.trim() && name)
        keys.add(name)
      else if (isPlainObject(value))
        visit(value, name)
    }
  }
  visit(isPlainObject(theme?.extend?.colors) ? theme.extend.colors : {})
  return keys
}
const splashColorProblem = async (reader, orgId, themeId, key) => {
  if (typeof key !== 'string' || !key)
    return null
  const themeDoc = themeId ? await reader.doc(orgRefOf(orgId).collection('themes').doc(themeId)) : null
  const keys = themeColorKeys(parseThemeJson(themeDoc?.exists ? themeDoc.data()?.theme : null))
  if (keys.has(key))
    return null
  const listed = [...keys].slice(0, 30).join(', ')
  return `splashBackgroundColor "${key}" is not a color of the site's theme${listed ? ` (theme.extend.colors keys: ${listed})` : ' (its theme has no extend.colors)'}. Use a key, never a CSS color.`
}

const isStandardTheme = (validation, themeDoc) => {
  const theme = parseThemeJson(themeDoc?.theme)
  return !!theme && !validation.themeTokenProblems(theme).length
}

// A block whose themes all use the standard names must use them too. Blocks
// for older themes only get notices, so those sites keep working.
const blockTargetsStandardThemes = (validation, blockThemes, themeDocs) => {
  const ids = Array.isArray(blockThemes) ? blockThemes : []
  return ids.length > 0 && ids.every(id => themeDocs[id] && isStandardTheme(validation, themeDocs[id]))
}

// Extensions are valid when every selected theme defines them. They are not
// portable to unrelated themes; baseline names remain the default vocabulary.
const commonThemeTokens = (blockThemes, themeDocs) => {
  const themes = (Array.isArray(blockThemes) ? blockThemes : []).map(id => parseThemeJson(themeDocs[id]?.theme)).filter(Boolean)
  return Object.fromEntries(['colors', 'fontFamily', 'borderRadius'].map(group => {
    const names = themes.map(theme => Object.keys({ ...theme[group], ...theme.extend?.[group] }))
    return [group, names.length ? names[0].filter(name => names.every(keys => keys.includes(name))) : []]
  }))
}

const addThemeNameFindings = (plan, findings, strict) => {
  const messages = findings.map(issue => `${issue.code}: ${issue.message}`)
  if (strict)
    problem(plan, 'theme.token-names', ...messages)
  else if (messages.length)
    plan.notices = [...(plan.notices || []), ...messages]
}

const planTheme = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const validation = await validationPromise
  const fields = isPlainObject(operation.fields) ? { ...operation.fields } : {}
  const themes = orgRefOf(orgId).collection('themes')

  if (operation.type === 'theme.create') {
    const defaults = await themeDefaultsPromise
    if (fields.theme === undefined)
      fields.theme = JSON.stringify(defaults.createCmsThemeDefaults(), null, 2)
    if (fields.headJSON === undefined)
      fields.headJSON = JSON.stringify(defaults.createCmsThemeHeadDefaults(), null, 2)
    const themeId = optionalDocId(operation.themeId, 'theme id')
    const ref = themeId ? themes.doc(themeId) : themes.doc()
    if (themeId && (await reader.doc(ref)).exists)
      problem(plan, 'theme.exists', `Theme "${themeId}" already exists.`)
    problem(plan, 'theme.fields', ...core.themeFieldProblems(fields))
    // New themes must use the standard names.
    const parsedTheme = typeof fields.theme === 'string' ? parseThemeJson(fields.theme) : null
    if (parsedTheme)
      addThemeNameFindings(plan, validation.themeTokenProblems(parsedTheme), true)
    if (typeof fields.name !== 'string' || !fields.name.trim())
      problem(plan, 'theme.name-required', 'A theme needs a name.')
    if (fields.theme === undefined)
      problem(plan, 'theme.json-required', 'A theme needs its Theme JSON (`theme`).')
    const doc = {
      docId: ref.id,
      name: '',
      headJSON: '{}',
      extraCSS: '',
      version: 1,
      defaultPages: [],
      defaultMenus: { 'Site Root': [], 'Not In Menu': [] },
      ...fields,
      doc_created_at: now,
      ...stamp(uid, now),
    }
    addWrite(plan, ref, doc, 'set', `Create theme "${fields.name || ref.id}" (${ref.id}).`)
    plan.result = { themeId: ref.id }
    return plan
  }

  const themeId = requireDocId(operation.themeId, 'theme id')
  const ref = themes.doc(themeId)
  const snap = await reader.doc(ref)
  if (!snap.exists) {
    problem(plan, 'theme.not-found', `Theme "${themeId}" does not exist.`)
    return plan
  }
  problem(plan, 'theme.fields', ...core.themeFieldProblems(fields))
  if (!Object.keys(fields).length)
    problem(plan, 'theme.no-fields', 'No theme fields to change.')
  // A standard theme must stay standard; an older theme gets notices.
  const parsedTheme = typeof fields.theme === 'string' ? parseThemeJson(fields.theme) : null
  if (parsedTheme)
    addThemeNameFindings(plan, validation.themeTokenProblems(parsedTheme), isStandardTheme(validation, snap.data()))

  if (operation.type === 'theme.update') {
    const live = await liveSitesForTheme(reader, orgId, themeId)
    if (live.length)
      problem(plan, 'theme.live', `Theme "${themeId}" is used by ${live.length} published site(s) (${live.join(', ')}); edits would go live at once. Use theme.propose.`)
    addWrite(plan, ref, { ...fields, ...stamp(uid, now) }, 'update', `Update theme ${themeId}: ${Object.keys(fields).join(', ')}.`)
    plan.result = { themeId }
    return plan
  }

  // theme.propose: record the change for a developer; the theme is untouched.
  const proposal = orgRefOf(orgId).collection('themeProposals').doc()
  addWrite(plan, proposal, {
    docId: proposal.id,
    themeId,
    fields,
    note: typeof operation.note === 'string' ? operation.note.slice(0, 2000) : '',
    status: 'open',
    createdBy: uid,
    createdAt: new Date(now).toISOString(),
    doc_created_at: now,
    ...stamp(uid, now),
  }, 'set', `Propose a change to theme ${themeId}: ${Object.keys(fields).join(', ')}. The theme is not changed.`)
  plan.result = { themeId, proposalId: proposal.id }
  return plan
}

// ---- Pages ----

const loadSiteAndPage = async (reader, plan, { orgId, siteId, pageId }) => {
  const siteRef = orgRefOf(orgId).collection('sites').doc(siteId)
  const siteSnap = await reader.doc(siteRef)
  // The templates site needs no site document: its pages are the templates.
  if (!siteSnap.exists && siteId !== 'templates') {
    problem(plan, 'site.not-found', `Site "${siteId}" does not exist.`)
    return {}
  }
  if (!pageId)
    return { siteRef, site: (siteSnap.exists && siteSnap.data()) || {} }
  const pageRef = siteRef.collection('pages').doc(pageId)
  const pageSnap = await reader.doc(pageRef)
  if (!pageSnap.exists) {
    problem(plan, 'page.not-found', `Draft page "${pageId}" does not exist on site "${siteId}".`)
    return { siteRef, site: (siteSnap.exists && siteSnap.data()) || {} }
  }
  return { siteRef, site: (siteSnap.exists && siteSnap.data()) || {}, pageRef, page: pageSnap.data() || {} }
}

// The site's existing synced instance of a block, from the draft pages that
// list it (as the Hub's blockPicker and menu editor find it).
const findSyncedInstance = async (reader, siteRef, blockId) => {
  const pagesSnap = await reader.query(siteRef.collection('pages').where('blockIds', 'array-contains', blockId), `${siteRef.path}/pages?blockIds=${blockId}`)
  for (const doc of pagesSnap.docs) {
    const page = doc.data() || {}
    for (const key of ['content', 'postContent']) {
      for (const candidate of Array.isArray(page[key]) ? page[key] : []) {
        if (candidate?.blockId === blockId && candidate?.synced)
          return candidate
      }
    }
  }
  return null
}

const findInstance = (page, instanceId) => {
  for (const key of ['content', 'postContent']) {
    const list = Array.isArray(page?.[key]) ? page[key] : []
    const index = list.findIndex(block => block?.id === instanceId)
    if (index >= 0)
      return { key, index, instance: list[index] }
  }
  return null
}

const valuesTooLarge = values => Buffer.byteLength(JSON.stringify(values || {})) > MAX_VALUE_BYTES

// page.update's fields, and page.create's optional ones: the page SEO
// strings, with the structured data checked.
// SEO fields, and for page.create/page.update (`page` given: the stored
// draft, or null for a new page) the page type fields `post` and `postType`.
const pageFieldUpdate = (core, plan, fields, type, { page, pageTypes = false } = {}) => {
  const update = {}
  const allowed = pageTypes ? [...core.PAGE_UPDATE_FIELDS, ...core.PAGE_TYPE_FIELDS] : core.PAGE_UPDATE_FIELDS
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key))
      problem(plan, 'fields.not-allowed', `"${key}" can't be set by ${type} (allowed: ${allowed.join(', ')}).`)
    else if (core.PAGE_TYPE_FIELDS.includes(key))
      continue
    else if (typeof value !== 'string')
      problem(plan, 'fields.type', `${key} must be a string.`)
    else
      update[key] = value
  }
  if (pageTypes) {
    const found = core.pageTypeProblems(fields, page || null)
    for (const { code, message } of found)
      problem(plan, code, message)
    if (!found.length) {
      if (fields.post !== undefined)
        update.post = fields.post
      if (fields.postType !== undefined)
        update.postType = core.mergePostType(page?.postType, fields.postType)
      // As the menu editor does when a page gains a post view.
      const postSd = update.postStructuredData ?? page?.postStructuredData ?? ''
      if (update.post === true && !String(postSd).trim())
        update.postStructuredData = (update.structuredData ?? page?.structuredData) || core.buildPageStructuredData()
    }
  }
  addStructuredDataFindings(core, plan, update)
  return update
}

// A custom post type page (post + postType.enabled) is prepared on every
// save as the page editor saves it (cmsPostTypes preparePostTypePage): post
// sources bound to the type, marked detail blocks bound to the entry. The
// plan's last write to the page then carries both prepared areas.
const isCustomTypePage = page => page?.post === true && page?.postType?.enabled === true
const prepareCustomTypeWrite = async (plan, { pageRef, pageId, next }) => {
  if (!isCustomTypePage(next))
    return
  const write = [...plan.writes].reverse().find(entry => entry.ref.path === pageRef.path)
  if (!write)
    return
  const { preparePostTypePage } = await import('./helpers/cmsPostTypes.mjs')
  let prepared
  try {
    prepared = preparePostTypePage(next, pageId)
  }
  catch (error) {
    problem(plan, 'page.post-type', `The custom post type's detail fields can't be prepared: ${error?.message || error}`)
    return
  }
  write.data = { ...write.data, content: prepared.content || [], postContent: prepared.postContent || [] }
}

const instanceLabel = instance => instance?.name || instance?.blockId

// ---- Block bodies: where the block operations write ----
// A draft page has a main area and a post area, each content + structure,
// with page editor rows and a version; a draft post has one body with post
// editor rows and no version. The block operations below work on either.

const pageBody = (core, { pageRef, page, siteId, pageId }) => ({
  ref: pageRef,
  customPosts: siteId !== 'templates',
  label: siteId === 'templates' ? `template ${pageId}` : `draft page ${pageId}`,
  ids: { siteId, pageId },
  areas: { main: ['content', 'structure'], post: ['postContent', 'postStructure'] },
  createRow: core.createFullWidthRow,
  blockIds: core.derivePageBlockIds,
  // The template editor's picker offers blocks of the template's types.
  refuseBlock: block => ((siteId !== 'templates' || core.templateAllowsBlock(page, block)) ? null : `"${block.name || block.docId}" is not offered on this template: its types (${core.normalizeBlockTypes(block.type).join(', ') || 'none'}) share none with the template's (${core.normalizeTemplateTypes(page.type, { post: page.post === true }).join(', ')}).`),
  versioned: fields => ({ ...fields, version: core.getNextVersion(page.version) }),
})

const postBody = (core, { postRef, siteId, postId }) => ({
  ref: postRef,
  label: `draft post ${postId}`,
  ids: { siteId, postId },
  areas: { main: ['content', 'structure'] },
  createRow: core.createPostRow,
  blockIds: core.derivePostBlockIds,
  // The post editor's picker offers Post blocks only.
  refuseBlock: block => (core.isPostBlock(block) ? null : `"${block.name || block.docId}" is not a Post block (its types: ${core.normalizeBlockTypes(block.type).join(', ') || 'none'}); the post editor only places blocks whose type includes Post.`),
  versioned: fields => fields,
})

const areaOfKey = (body, key) => Object.entries(body.areas).find(([, keys]) => keys[0] === key)?.[0] || 'main'

// placeBlock { blockId, values?, index?, area? }: a new instance of a library
// block in a new full-width row at `index` (default last).
// useForCustomPost: true/false on a post-area block of a custom post type page.
// A detail block's schema fields become the entry's fields (postField or the
// key). The standard post fields are written over them when the entry is
// saved, so a field named like one would silently lose its value.
const RESERVED_CUSTOM_POST_FIELDS = ['name', 'title', 'blurb', 'tags', 'featuredImage', 'hidePublishedDate', 'event']
const reservedCustomPostFields = (instance, page) => Object.entries(isPlainObject(instance?.schema) ? instance.schema : {})
  .filter(([, config]) => isPlainObject(config) && !config.private && config.editable !== false)
  .map(([key, config]) => (typeof config.postField === 'string' && config.postField) || key)
  .filter(path => RESERVED_CUSTOM_POST_FIELDS.includes(path.split('.')[0]) && !(path.split('.')[0] === 'event' && page?.postType?.event === true))
const customPostFlagProblems = (plan, { page, area, value, instance = null }) => {
  const reserved = value === true ? reservedCustomPostFields(instance, page) : []
  if (reserved.length)
    problem(plan, 'instance.custom-post', `This block's field${reserved.length > 1 ? 's' : ''} ${reserved.map(path => `"${path}"`).join(', ')} would be overwritten by the entry's standard ${reserved.length > 1 ? 'fields' : 'field'} of the same name. Rename the field key (or its postField) in the library block before using it for custom posts; reserved: ${RESERVED_CUSTOM_POST_FIELDS.join(', ')}.`)
  if (typeof value !== 'boolean')
    problem(plan, 'instance.custom-post', 'useForCustomPost must be true or false.')
  else if (!isCustomTypePage(page))
    problem(plan, 'instance.custom-post', 'useForCustomPost needs a custom post type page: set post: true and postType: { enabled: true } with page.update first.')
  else if (area !== 'post')
    problem(plan, 'instance.custom-post', 'useForCustomPost applies to the detail (post area) blocks; place or pick a block with area "post".')
}

const planPlaceBlock = async (core, reader, plan, { orgId, uid, now, operation, siteRef, body, next }) => {
  const blockId = requireDocId(operation.blockId, 'block id')
  const blockSnap = await reader.doc(orgRefOf(orgId).collection('blocks').doc(blockId))
  if (!blockSnap.exists) {
    problem(plan, 'block.not-found', `Library block "${blockId}" does not exist.`)
    return plan
  }
  const block = blockSnap.data() || {}
  const refused = body.refuseBlock({ ...block, docId: blockId })
  if (refused) {
    problem(plan, 'block.not-allowed-here', refused)
    return plan
  }
  // A synced block (site chrome) shares one instance's values across the
  // site's pages. As the Hub's picker does, copy the instance the site
  // already has. The site's first instance starts from the schema defaults,
  // since there are no shared values yet; site.syncedValues changes them.
  const syncedSource = block.synced ? await findSyncedInstance(reader, siteRef, blockId) : null
  if (block.synced && operation.values !== undefined)
    problem(plan, 'block.synced-values', `"${block.name || blockId}" is a synced block; its values are shared across the site. Place it without values, then change them with site.syncedValues.`)
  // An unknown area is refused rather than read as main, as page.moveBlock does.
  if (operation.area !== undefined && !Object.keys(body.areas).includes(operation.area)) {
    problem(plan, 'area.invalid', `area must be ${Object.keys(body.areas).map(name => `"${name}"`).join(' or ')}.`)
    return plan
  }
  const [contentKey, structureKey] = body.areas[operation.area === 'post' ? 'post' : 'main']
  if (operation.useForCustomPost !== undefined)
    customPostFlagProblems(plan, { page: next, area: operation.area === 'post' ? 'post' : 'main', value: operation.useForCustomPost, instance: block })
  const taken = core.pageIds(next)
  const instance = core.buildInstanceFromLibraryBlock(block, { id: core.generateShortId(taken), blockId })
  if (operation.useForCustomPost === true)
    instance.useForCustomPost = true
  if (syncedSource) {
    instance.synced = true
    instance.values = clone(syncedSource.values || {})
    instance.meta = clone(syncedSource.meta || {})
    if (isPlainObject(syncedSource.protection))
      instance.protection = clone(syncedSource.protection)
    if (syncedSource.blockUpdatedAt !== undefined)
      instance.blockUpdatedAt = syncedSource.blockUpdatedAt
  }
  else if (block.synced) {
    instance.synced = true
    if (Number(instance.templateVersion) === 2) {
      instance.values = core.getTemplateV2SchemaDefaults(block.schema)
      instance.meta = {}
    }
  }
  else if (operation.values !== undefined) {
    if (Number(instance.templateVersion) !== 2)
      problem(plan, 'values.template-v1', 'Values can only be set on Template v2 blocks.')
    else if (!isPlainObject(operation.values) || valuesTooLarge(operation.values))
      problem(plan, 'values.invalid', 'values must be an object under 200 KB.')
    else
      instance.values = clone(operation.values)
  }
  if (Number(instance.templateVersion) === 2 && !instance.synced)
    problem(plan, 'values.schema', ...core.validateInstanceValues(instance.schema, instance.values))
  const rows = Array.isArray(next[structureKey]) ? next[structureKey] : []
  const index = Number.isInteger(operation.index) ? Math.min(Math.max(operation.index, 0), rows.length) : rows.length
  const row = body.createRow({ rowId: core.generateShortId(taken), columnId: core.generateShortId(taken), instanceIds: [instance.id] })
  next[contentKey] = [...(Array.isArray(next[contentKey]) ? next[contentKey] : []), instance]
  next[structureKey] = [...rows.slice(0, index), row, ...rows.slice(index)]
  addWrite(plan, body.ref, body.versioned({
    [contentKey]: next[contentKey],
    [structureKey]: next[structureKey],
    blockIds: body.blockIds(next),
    ...stamp(uid, now),
  }), 'update', `Place "${block.name || blockId}" on ${body.label} as row ${index + 1}${syncedSource ? ' (synced; values shared with the site)' : block.synced ? ' (synced; the site\'s first instance, schema defaults)' : ''}.`)
  plan.result = { ...body.ids, instanceId: instance.id, rowId: row.id }
  return plan
}

// setValues { instanceId, values, replace? }: a non-synced Template v2
// instance's values, merged unless `replace`.
const planSetValues = (core, plan, { uid, now, operation, next, body, found }) => {
  const { instance, key, index } = found
  const flag = operation.useForCustomPost
  if (flag !== undefined && !body.customPosts) {
    problem(plan, 'instance.custom-post', 'useForCustomPost applies to a custom post type page\'s blocks, not to posts.')
    return plan
  }
  if (flag !== undefined)
    customPostFlagProblems(plan, { page: next, area: key === 'postContent' ? 'post' : 'main', value: flag, instance })
  if (operation.values === undefined && flag !== undefined) {
    const marked = { ...instance }
    if (flag === true)
      marked.useForCustomPost = true
    else
      delete marked.useForCustomPost
    next[key][index] = marked
    addWrite(plan, body.ref, body.versioned({ [key]: next[key], ...stamp(uid, now) }), 'update', `${flag ? 'Use' : 'Stop using'} "${instanceLabel(instance)}" (${instance.id}) for custom posts on ${body.label}.`)
    plan.result = { ...body.ids, instanceId: instance.id }
    return plan
  }
  if (Number(instance.templateVersion) !== 2)
    problem(plan, 'values.template-v1', 'Values can only be set on Template v2 blocks.')
  if (instance.synced)
    problem(plan, 'block.synced-values', body.customPosts === undefined ? 'This is a synced block; edit its values in the Hub.' : 'This is a synced block; its values are shared across the site. Change them with site.syncedValues.')
  if (!isPlainObject(operation.values) || valuesTooLarge(operation.values)) {
    problem(plan, 'values.invalid', 'values must be an object under 200 KB.')
    return plan
  }
  const values = operation.replace === true
    ? clone(operation.values)
    : { ...(isPlainObject(instance.values) ? instance.values : {}), ...clone(operation.values) }
  problem(plan, 'values.schema', ...core.validateInstanceValues(instance.schema, values))
  const updated = { ...instance, values, blockUpdatedAt: new Date(now).toISOString() }
  if (flag === true)
    updated.useForCustomPost = true
  else if (flag === false)
    delete updated.useForCustomPost
  next[key][index] = updated
  addWrite(plan, body.ref, body.versioned({ [key]: next[key], ...stamp(uid, now) }), 'update', `Set ${Object.keys(operation.values).join(', ')} on "${instanceLabel(instance)}" (${instance.id}) on ${body.label}${flag === undefined ? '' : flag ? ', used for custom posts' : ', not used for custom posts'}.`)
  plan.result = { ...body.ids, instanceId: instance.id }
  return plan
}


// removeBlock { instanceId }: the instance, its column reference, and rows
// left empty.
const planRemoveBlock = (plan, { uid, now, next, body, found }) => {
  const { key, index, instance } = found
  const structureKey = body.areas[areaOfKey(body, key)][1]
  next[key].splice(index, 1)
  next[structureKey] = (Array.isArray(next[structureKey]) ? next[structureKey] : [])
    .map(row => ({ ...row, columns: (row.columns || []).map(column => ({ ...column, blocks: (column.blocks || []).filter(id => id !== instance.id) })) }))
    .filter(row => (row.columns || []).some(column => column.blocks.length))
  addWrite(plan, body.ref, body.versioned({
    [key]: next[key],
    [structureKey]: next[structureKey],
    blockIds: body.blockIds(next),
    ...stamp(uid, now),
  }), 'update', `Remove "${instanceLabel(instance)}" (${instance.id}) from ${body.label}.`)
  plan.result = { ...body.ids }
  return plan
}

// moveBlock { instanceId, index, area? }: `index` is the row position after
// the move, clamped as placeBlock clamps it. An instance alone in its row
// moves with the row (layout and settings kept); one sharing a row leaves
// its column for a new full-width row. Rows left empty are removed, as
// removeBlock removes them. The instance itself is not changed.
const planMoveBlock = (core, plan, { now, uid, operation, next, body, found }) => {
  const { key, instance } = found
  const instanceId = instance.id
  const area = areaOfKey(body, key)
  const label = instanceLabel(instance)
  const areas = Object.keys(body.areas)
  if (operation.area !== undefined && !areas.includes(operation.area)) {
    problem(plan, 'area.invalid', `area must be ${areas.map(name => `"${name}"`).join(' or ')}.`)
    return plan
  }
  if (operation.area !== undefined && operation.area !== area) {
    problem(plan, 'move.cross-area', `"${label}" (${instanceId}) is in the ${area} area; blocks can't move between the main and post areas. Remove it and place the block in the other area.`)
    return plan
  }
  if (!Number.isInteger(operation.index)) {
    problem(plan, 'move.index', 'index must be a whole number: the row position to move to (0 is the first row).')
    return plan
  }
  const structureKey = body.areas[area][1]
  const rows = Array.isArray(next[structureKey]) ? next[structureKey] : []
  const holds = column => (Array.isArray(column?.blocks) ? column.blocks : []).includes(instanceId)
  const from = rows.findIndex(row => (row?.columns || []).some(holds))
  if (from < 0) {
    problem(plan, 'move.no-row', `"${label}" (${instanceId}) isn't in any row of ${body.label}; remove it and place the block again.`)
    return plan
  }
  const row = rows[from]
  const alone = (row.columns || []).reduce((count, column) => count + (Array.isArray(column?.blocks) ? column.blocks.length : 0), 0) === 1
  let moved = row
  let remaining = rows.filter((_, index) => index !== from)
  if (!alone) {
    const taken = core.pageIds(next)
    moved = body.createRow({ rowId: core.generateShortId(taken), columnId: core.generateShortId(taken), instanceIds: [instanceId] })
    remaining = rows.map((candidate, index) => (index !== from
      ? candidate
      : { ...candidate, columns: (candidate.columns || []).map(column => ({ ...column, blocks: (Array.isArray(column?.blocks) ? column.blocks : []).filter(id => id !== instanceId) })) }))
  }
  remaining = remaining.filter(candidate => (candidate?.columns || []).some(column => Array.isArray(column?.blocks) && column.blocks.length))
  const index = Math.min(Math.max(operation.index, 0), remaining.length)
  const structure = [...remaining.slice(0, index), moved, ...remaining.slice(index)]
  if (stableStringify(structure) === stableStringify(rows)) {
    problem(plan, 'move.no-change', `"${label}" (${instanceId}) is already row ${from + 1}; nothing to move.`)
    return plan
  }
  next[structureKey] = structure
  addWrite(plan, body.ref, body.versioned({
    [structureKey]: structure,
    ...stamp(uid, now),
  }), 'update', alone
    ? `Move row ${from + 1} with "${label}" (${instanceId}) to row ${index + 1} on ${body.label}; its layout and settings are kept.`
    : `Move "${label}" (${instanceId}) out of row ${from + 1} into a new full-width row at row ${index + 1} on ${body.label}.`)
  plan.result = { ...body.ids, instanceId, rowId: moved.id, index, area }
  return plan
}

// The block operations on an existing instance: setValues, moveBlock and
// removeBlock, by the operation's verb.
const planInstanceOperation = (core, plan, { now, uid, operation, next, body }) => {
  const instanceId = requireDocId(operation.instanceId, 'instance id')
  const found = findInstance(next, instanceId)
  if (!found) {
    problem(plan, 'instance.not-found', `${body.label[0].toUpperCase()}${body.label.slice(1)} has no block instance "${instanceId}".`)
    return plan
  }
  const verb = operation.type.split('.')[1]
  if (verb === 'moveBlock')
    return planMoveBlock(core, plan, { now, uid, operation, next, body, found })
  if (verb === 'setValues')
    return planSetValues(core, plan, { uid, now, operation, next, body, found })
  return planRemoveBlock(plan, { uid, now, next, body, found })
}

const planPage = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const siteId = requireDocId(operation.siteId, 'site id')

  if (operation.type === 'page.create') {
    if (siteId === 'templates')
      problem(plan, 'page.templates-site', 'Template pages are created with template.create.')
    const { siteRef, site } = await loadSiteAndPage(reader, plan, { orgId, siteId })
    if (!siteRef)
      return plan
    const menuName = operation.menu || 'Site Root'
    if (!core.ROOT_MENUS.includes(menuName))
      problem(plan, 'page.menu', `menu must be one of: ${core.ROOT_MENUS.join(', ')}.`)
    const title = typeof operation.name === 'string' ? operation.name.trim() : ''
    if (!title)
      problem(plan, 'page.name-required', 'A page needs a name.')
    const menus = core.withRootMenus(site.menus)
    const slug = core.uniqueRootSlug(menus, title)
    let fields = {}
    if (operation.fields !== undefined) {
      if (isPlainObject(operation.fields))
        fields = pageFieldUpdate(core, plan, operation.fields, 'page.create', { page: null, pageTypes: true })
      else
        problem(plan, 'fields.type', 'fields must be an object of page fields.')
    }
    const pageId = randomUUID()
    const pageRef = siteRef.collection('pages').doc(pageId)
    const withFields = Object.keys(fields).length ? ` with ${Object.keys(fields).join(', ')}` : ''
    const created = { ...core.blankPagePayload(slug, now), ...fields, docId: pageId, uid }
    addWrite(plan, pageRef, created, 'set', `Create draft page "${title}" at /${slug} on ${siteId}${withFields}.`)
    await prepareCustomTypeWrite(plan, { pageRef, pageId, next: created })
    if (core.ROOT_MENUS.includes(menuName))
      menus[menuName].push({ name: slug, menuTitle: title, item: pageId })
    addWrite(plan, siteRef, { menus, ...stamp(uid, now) }, 'update', `Add it to the "${menuName}" menu.`)
    plan.result = { siteId, pageId, slug }
    return plan
  }

  const pageId = requireDocId(operation.pageId, 'page id')
  const { siteRef, pageRef, page } = await loadSiteAndPage(reader, plan, { orgId, siteId, pageId })
  if (!pageRef)
    return plan
  const next = clone(page)
  plan.result = { siteId, pageId }

  if (operation.type === 'page.update') {
    const fields = isPlainObject(operation.fields) ? operation.fields : {}
    const update = pageFieldUpdate(core, plan, fields, 'page.update', { page, pageTypes: true })
    // As the Hub's AI SEO leaves it alone: a page copied from a template with
    // custom structured data keeps it until someone edits it in the Hub.
    if (page.structuredDataAiLocked === true && update.structuredData !== undefined)
      problem(plan, 'page.structured-data-locked', `Draft page ${pageId} has custom structured data from its template (structuredDataAiLocked), which AI edits leave alone; change it in the Hub's page settings.`)
    if (!Object.keys(fields).length)
      problem(plan, 'page.no-fields', 'No page fields to change.')
    addWrite(plan, pageRef, { ...update, version: core.getNextVersion(page.version), ...stamp(uid, now) }, 'update', `Update draft page ${pageId}: ${Object.keys(update).join(', ')}.`)
    await prepareCustomTypeWrite(plan, { pageRef, pageId, next: { ...next, ...update } })
    return plan
  }

  const body = pageBody(core, { pageRef, page, siteId, pageId })
  if (siteId === 'templates')
    plan.notices = [...(plan.notices || []), core.TEMPLATE_COPY_NOTICE]
  if (operation.type === 'page.placeBlock')
    await planPlaceBlock(core, reader, plan, { orgId, uid, now, operation, siteRef, body, next })
  else
    planInstanceOperation(core, plan, { now, uid, operation, next, body })
  if (siteId !== 'templates')
    await prepareCustomTypeWrite(plan, { pageRef, pageId, next })
  return plan
}

// ---- Templates ----
// Template pages on the templates site, shaped as the Hub's template editor
// (page.vue, templatesManager.vue) saves them. Their blocks change through
// the page block operations with siteId "templates".

const templateTypesFrom = (core, plan, value, post) => {
  if (value === undefined)
    return core.normalizeTemplateTypes(['Page'], { post })
  if (!Array.isArray(value) || !value.length || value.some(type => !core.TEMPLATE_TYPES.includes(type))) {
    problem(plan, 'template.type', `templateType must be a list of ${core.TEMPLATE_TYPES.join(' and/or ')}.`)
    return null
  }
  if (post && value.includes('Post')) {
    problem(plan, 'template.type', 'A post template (post: true) is a Page template only; leave Post out of templateType.')
    return null
  }
  return core.normalizeTemplateTypes(value, { post })
}

const stringList = (plan, value, label) => {
  if (value === undefined)
    return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    problem(plan, 'fields.type', `${label} must be a list of strings.`)
    return []
  }
  return [...new Set(value.map(item => item.trim()).filter(Boolean))]
}

const checkTemplateThemes = async (reader, plan, orgId, themeIds) => {
  for (const themeId of themeIds) {
    if (!DOC_ID_PATTERN.test(themeId) || !(await reader.doc(orgRefOf(orgId).collection('themes').doc(themeId))).exists)
      problem(plan, 'theme.not-found', `allowedThemes names theme "${themeId}", which does not exist.`)
  }
}

const planTemplate = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const pagesRef = orgRefOf(orgId).collection('sites').doc('templates').collection('pages')

  if (operation.type === 'template.create') {
    const allowedKeys = ['type', 'name', 'templateType', 'post', 'tags', 'allowedThemes', 'fields']
    for (const key of Object.keys(operation).filter(key => !allowedKeys.includes(key)))
      problem(plan, 'fields.not-allowed', `"${key}" isn't a template.create input (allowed: ${allowedKeys.slice(1).join(', ')}).`)
    const name = typeof operation.name === 'string' ? operation.name.trim() : ''
    if (!name)
      problem(plan, 'template.name-required', 'A template needs a name.')
    if (operation.post !== undefined && typeof operation.post !== 'boolean')
      problem(plan, 'fields.type', 'post must be true or false.')
    const post = operation.post === true
    const types = templateTypesFrom(core, plan, operation.templateType, post)
    const tags = stringList(plan, operation.tags, 'tags')
    const allowedThemes = stringList(plan, operation.allowedThemes, 'allowedThemes')
    await checkTemplateThemes(reader, plan, orgId, allowedThemes)
    let fields = {}
    if (operation.fields !== undefined) {
      if (isPlainObject(operation.fields))
        fields = pageFieldUpdate(core, plan, operation.fields, 'template.create')
      else
        problem(plan, 'fields.type', 'fields must be an object of page fields.')
    }
    const templateId = randomUUID()
    const ref = pagesRef.doc(templateId)
    addWrite(plan, ref, { ...core.blankTemplatePayload({ name, types: types || ['Page'], post, tags, allowedThemes }, now), ...fields, docId: templateId, uid }, 'set', `Create ${post ? 'post template' : 'template'} "${name}" (${(types || ['Page']).join(', ')}) on the templates site.`)
    plan.result = { siteId: 'templates', templateId }
    return plan
  }

  const templateId = requireDocId(operation.templateId, 'template id')
  const ref = pagesRef.doc(templateId)
  const snap = await reader.doc(ref)
  if (!snap.exists) {
    problem(plan, 'template.not-found', `Template "${templateId}" does not exist on the templates site.`)
    return plan
  }
  const template = snap.data() || {}
  const fields = isPlainObject(operation.fields) ? operation.fields : {}
  if (!Object.keys(fields).length)
    problem(plan, 'template.no-fields', 'No template fields to change.')
  const update = {}
  const seo = {}
  for (const [key, value] of Object.entries(fields)) {
    if (!core.TEMPLATE_UPDATE_FIELDS.includes(key))
      problem(plan, 'fields.not-allowed', `"${key}" can't be set by template.update (allowed: ${core.TEMPLATE_UPDATE_FIELDS.join(', ')}).`)
    else if (key === 'name') {
      if (typeof value !== 'string' || !value.trim())
        problem(plan, 'template.name-required', 'A template needs a name.')
      else
        update.name = value.trim()
    }
    else if (key === 'templateType') {
      const types = templateTypesFrom(core, plan, value, template.post === true)
      if (types)
        update.type = types
    }
    else if (key === 'tags' || key === 'allowedThemes') {
      update[key] = stringList(plan, value, key)
    }
    else {
      seo[key] = value
    }
  }
  if (update.allowedThemes)
    await checkTemplateThemes(reader, plan, orgId, update.allowedThemes)
  Object.assign(update, pageFieldUpdate(core, plan, seo, 'template.update'))
  plan.notices = [...(plan.notices || []), core.TEMPLATE_COPY_NOTICE]
  addWrite(plan, ref, { ...update, version: core.getNextVersion(template.version), ...stamp(uid, now) }, 'update', `Update template ${templateId}: ${Object.keys(update).map(key => (key === 'type' ? 'templateType' : key)).join(', ')}.`)
  plan.result = { siteId: 'templates', templateId }
  return plan
}

// ---- Posts ----
// Drafts only, shaped as the post editor (posts.vue) saves them. Nothing here
// writes published_posts or a post's publication fields (publishAt,
// publishAtTimezone, publishedAt, doc_created_at of an existing post,
// hidePublishedDate) or an imported post's legacyBlog.

// The site's restricted-content rule ids, as the post editor lists them.
const restrictionRuleIds = site => (Array.isArray(site?.restrictedContent?.rules) ? site.restrictedContent.rules : [])
  .map((rule, index) => String((isPlainObject(rule) ? (rule.id || rule.docId) : '') || `rule-${index + 1}`).trim())
  .filter(Boolean)

// The other draft posts' slugs, for a unique one (posts.vue ensureUniqueSlug).
const takenPostSlugs = async (reader, postsRef, exceptId = null) => {
  const snap = await reader.query(postsRef, postsRef.path)
  return new Set(snap.docs.filter(doc => doc.id !== exceptId).map(doc => String(doc.data()?.name || '').trim()).filter(Boolean))
}

// The fields post.create and post.update share, checked with the post
// editor's rules. Returns the values to write.
const postFieldValues = (core, plan, fields) => {
  const values = {}
  if (fields.title !== undefined) {
    if (typeof fields.title !== 'string' || !fields.title.trim())
      problem(plan, 'post.title-required', 'A post needs a title.')
    else
      values.title = fields.title
  }
  if (fields.blurb !== undefined) {
    if (typeof fields.blurb !== 'string' || !fields.blurb.trim())
      problem(plan, 'post.blurb-required', 'A post needs a blurb (its preview text).')
    else if (fields.blurb.length > core.POST_BLURB_MAX)
      problem(plan, 'post.blurb-too-long', `The blurb must be at most ${core.POST_BLURB_MAX} characters (it has ${fields.blurb.length}).`)
    else
      values.blurb = fields.blurb
  }
  if (fields.tags !== undefined) {
    if (!Array.isArray(fields.tags) || fields.tags.some(tag => typeof tag !== 'string'))
      problem(plan, 'post.tags', 'tags must be a list of strings.')
    else
      values.tags = [...fields.tags]
  }
  if (fields.featuredImage !== undefined) {
    if (typeof fields.featuredImage !== 'string')
      problem(plan, 'post.featured-image', 'featuredImage must be a string: one image URL or storage path.')
    else
      values.featuredImage = fields.featuredImage.trim()
  }
  return values
}

const planPost = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const siteId = requireDocId(operation.siteId, 'site id')
  const siteRef = orgRefOf(orgId).collection('sites').doc(siteId)
  const siteSnap = await reader.doc(siteRef)
  if (!siteSnap.exists) {
    problem(plan, 'site.not-found', `Site "${siteId}" does not exist.`)
    return plan
  }
  const site = siteSnap.data() || {}
  const postsRef = siteRef.collection('posts')

  if (operation.type === 'post.create') {
    for (const key of Object.keys(operation)) {
      if (!core.POST_CREATE_KEYS.includes(key))
        problem(plan, 'fields.not-allowed', `"${key}" can't be set by post.create (allowed: ${core.POST_CREATE_KEYS.filter(name => name !== 'type').join(', ')}). Publication is done in the Hub.`)
    }
    if (operation.title === undefined)
      problem(plan, 'post.title-required', 'A post needs a title.')
    if (operation.blurb === undefined)
      problem(plan, 'post.blurb-required', 'A post needs a blurb (its preview text).')
    const values = postFieldValues(core, plan, operation)
    if (operation.postType !== undefined && !['post', 'event'].includes(operation.postType))
      problem(plan, 'post.type', 'postType must be "post" or "event".')
    const postType = core.normalizePostType(operation.postType)
    let event = core.savedPostEvent(isPlainObject(operation.event) ? operation.event : {})
    problem(plan, 'post.event', ...core.postEventProblems(operation.event, { type: postType, merged: event }))
    if (postType === 'event')
      event = core.computePostEvent(event, now)
    if (operation.name !== undefined && (typeof operation.name !== 'string' || !core.slugify(operation.name)))
      problem(plan, 'post.slug', 'name must be a slug, like "spring-open-house".')
    const slug = core.uniquePostSlug((typeof operation.name === 'string' && operation.name.trim()) ? operation.name : (values.title || ''), await takenPostSlugs(reader, postsRef))
    if (typeof operation.name === 'string' && core.slugify(operation.name) && slug !== core.slugify(operation.name))
      plan.notices = [...(plan.notices || []), `The slug "${core.slugify(operation.name)}" is taken on this site; the post gets "${slug}".`]

    const postRef = postsRef.doc()
    if (operation.postTypeId) {
      const pageId = requireDocId(operation.postTypeId, 'post type page id')
      const definition = await reader.doc(siteRef.collection('pages').doc(pageId))
      if (operation.templateId || (operation.postType && operation.postType !== 'post')) problem(plan, 'post.type', 'Custom types use their defining page and its event setting, not a copied template or separate kind.')
      // An event type's entry needs what a standard event needs, time zone
      // included; reported as post.event like a standard event's.
      if (definition.data()?.postType?.event === true) {
        const reported = new Set(core.postEventProblems(operation.event, { type: postType, merged: event }))
        problem(plan, 'post.event', ...core.postEventProblems(operation.event, { type: 'event', merged: event }).filter(message => !reported.has(message)))
      }
      else if (operation.event !== undefined)
        plan.notices = [...(plan.notices || []), 'This post type is not an event type, so event was ignored.']
      try {
        const { buildTypedPost, buildPostTypeFields, setPostPath } = await import('./helpers/cmsPostTypes.mjs')
        if (operation.values !== undefined && !isPlainObject(operation.values)) throw new Error('values must be an object of custom post fields.')
        const candidate = { ...values }
        const allowed = new Set(buildPostTypeFields(definition.data()).map(field => field.field))
        for (const [key, value] of Object.entries(operation.values || {})) {
          if (!allowed.has(key)) throw new Error(`Unknown custom post field: ${key}`)
          setPostPath(candidate, key, value)
        }
        const saved = buildTypedPost({ page: definition.data(), pageId, post: { ...candidate, ...(definition.data()?.postType?.event === true ? { event } : {}), name: slug, tags: values.tags || [], docId: postRef.id, doc_created_at: now } })
        addWrite(plan, postRef, { ...saved, ...stamp(uid, now) }, 'set', `Create values-only draft ${slug}. Nothing is published.`)
      }
      catch (error) { problem(plan, 'post.type', error.message) }
      plan.result = { siteId, postId: postRef.id, name: slug }
      return plan
    }
    if (operation.values !== undefined) problem(plan, 'post.type', 'values is supported only with a custom postTypeId.')

    // A Post template page's body, copied as the new-post dialog copies it.
    let body = { content: [], structure: [] }
    let templateLabel = ''
    const templateId = optionalDocId(operation.templateId, 'template id')
    if (templateId) {
      const templateSnap = await reader.doc(orgRefOf(orgId).collection('sites').doc('templates').collection('pages').doc(templateId))
      const template = templateSnap.exists ? (templateSnap.data() || {}) : null
      if (!template)
        problem(plan, 'post.template-not-found', `Template page "${templateId}" does not exist on the templates site.`)
      else if (!core.isPostTemplatePage(template))
        problem(plan, 'post.template-type', `Template page "${templateId}" is not a Post template (the new-post dialog offers templates-site pages whose type includes Post and that are not post template pages).`)
      else
        body = core.postTemplateBody(template)
      templateLabel = template ? ` from template "${template.name || templateId}"` : ''
    }
    const taken = core.pageIds(body)
    body = core.normalizePostBody({ ...body, createId: () => core.generateShortId(taken) })

    const post = {
      name: slug,
      title: values.title || '',
      tags: values.tags || [],
      blurb: values.blurb || '',
      content: body.content,
      structure: body.structure,
      featuredImage: values.featuredImage || '',
      restrictionRuleId: '',
      type: postType,
      event,
      blockIds: core.derivePostBlockIds(body),
      docId: postRef.id,
      doc_created_at: now,
      ...stamp(uid, now),
    }
    addWrite(plan, postRef, post, 'set', `Create draft ${postType} "${post.title}" at ${slug} on ${siteId}${templateLabel}. Nothing is published.`)
    plan.result = { siteId, postId: postRef.id, name: slug }
    return plan
  }

  const postId = requireDocId(operation.postId, 'post id')
  const postRef = postsRef.doc(postId)
  const postSnap = await reader.doc(postRef)
  if (!postSnap.exists) {
    problem(plan, 'post.not-found', `Draft post "${postId}" does not exist on site "${siteId}".`)
    return plan
  }
  const post = postSnap.data() || {}
  plan.result = { siteId, postId }

  if (operation.type === 'post.update') {
    const fields = isPlainObject(operation.fields) ? operation.fields : {}
    if (!Object.keys(fields).length)
      problem(plan, 'post.no-fields', 'No post fields to change.')
    for (const key of Object.keys(fields)) {
      if (!core.POST_UPDATE_FIELDS.includes(key))
        problem(plan, 'fields.not-allowed', `"${key}" can't be set by post.update (allowed: ${core.POST_UPDATE_FIELDS.join(', ')}). Publication, scheduling and dates are set in the Hub.`)
    }
    const update = postFieldValues(core, plan, fields)
    if (fields.values !== undefined) {
      if (!post.postTypeId || !isPlainObject(fields.values)) problem(plan, 'post.type', 'Custom values must be an object on a values-only post.')
      else {
        try {
          const { buildTypedPost, buildPostTypeFields, setPostPath } = await import('./helpers/cmsPostTypes.mjs')
          const definition = await reader.doc(siteRef.collection('pages').doc(post.postTypeId))
          const candidate = clone(post)
          if (fields.event !== undefined) candidate.event = { ...candidate.event, ...fields.event }
          const allowed = new Set(buildPostTypeFields(definition.data()).map(field => field.field))
          for (const [key, value] of Object.entries(fields.values)) {
            if (!allowed.has(key)) throw new Error(`Unknown custom post field: ${key}`)
            setPostPath(candidate, key, value)
          }
          const saved = buildTypedPost({ page: definition.data(), pageId: post.postTypeId, post: { ...candidate, ...update }, previous: post })
          for (const [key, value] of Object.entries(saved)) {
            if (!['docId', 'postTypeId', 'publishAt', 'publishAtTimezone', 'publishedAt', 'doc_created_at', 'hidePublishedDate'].includes(key)) update[key] = value
          }
        }
        catch (error) { problem(plan, 'post.type', error.message) }
      }
    }
    if (fields.name !== undefined) {
      const wanted = typeof fields.name === 'string' ? core.slugify(fields.name) : ''
      if (!wanted) {
        problem(plan, 'post.slug', 'name must be a slug, like "spring-open-house".')
      }
      else {
        update.name = core.uniquePostSlug(wanted, await takenPostSlugs(reader, postsRef, postId))
        if (update.name !== wanted)
          plan.notices = [...(plan.notices || []), `The slug "${wanted}" is taken on this site; the post gets "${update.name}".`]
      }
    }
    if (fields.event !== undefined) {
      const definition = post.postTypeId ? await reader.doc(siteRef.collection('pages').doc(post.postTypeId)) : null
      // An event type's custom entry is checked as a standard event is.
      const postType = definition?.data()?.postType?.event === true ? 'event' : core.normalizePostType(post.type)
      const merged = core.savedPostEvent({ ...(isPlainObject(post.event) ? post.event : {}), ...(isPlainObject(fields.event) ? fields.event : {}) })
      problem(plan, 'post.event', ...core.postEventProblems(fields.event, { type: postType, merged, timezoneKnown: typeof post.event?.timezone === 'string' && !!post.event.timezone }))
      if (post.postTypeId) {
        try {
          if (definition.data()?.postType?.event !== true) throw new Error('This custom type does not enable event entries.')
          const { buildPostEvent } = await import('./helpers/cmsPostEvents.mjs')
          update.event = buildPostEvent(merged)
        }
        catch (error) { problem(plan, 'post.event', error.message) }
      }
      else {
        update.event = postType === 'event' ? core.computePostEvent(merged, now) : merged
      }
    }
    if (fields.restrictionRuleId !== undefined) {
      const rules = restrictionRuleIds(site)
      if (typeof fields.restrictionRuleId !== 'string' || (fields.restrictionRuleId && !rules.includes(fields.restrictionRuleId)))
        problem(plan, 'post.restriction-rule', `restrictionRuleId must be empty (public) or one of the site's restricted-content rules: ${rules.join(', ') || 'none'}.`)
      else
        update.restrictionRuleId = fields.restrictionRuleId
    }
    addWrite(plan, postRef, { ...update, ...stamp(uid, now) }, 'update', `Update draft post ${postId}: ${Object.keys(update).join(', ')}. Nothing is published.`)
    return plan
  }

  if (post.postTypeId) {
    problem(plan, 'post.area', 'This post stores values only. Use post.update fields.values; edit layout on its defining page.')
    return plan
  }

  // Block operations: on the post's body as the post editor holds it after
  // opening (normalizePostBuilderDoc). A legacy HTML body is migrated by
  // opening the post in the Hub.
  if (operation.area !== undefined && operation.area !== 'main') {
    problem(plan, 'post.area', 'Posts have one body; area is for pages.')
    return plan
  }
  if (post.content !== undefined && !Array.isArray(post.content)) {
    problem(plan, 'post.legacy-body', `Draft post ${postId} still has a legacy HTML body; open it in the Hub's post editor once to turn it into blocks.`)
    return plan
  }
  const taken = core.pageIds(post)
  const next = { ...clone(post), ...core.normalizePostBody({ content: post.content, structure: post.structure, createId: () => core.generateShortId(taken) }) }
  const body = postBody(core, { postRef, siteId, postId })
  if (operation.type === 'post.placeBlock')
    return planPlaceBlock(core, reader, plan, { orgId, uid, now, operation, siteRef, body, next })
  return planInstanceOperation(core, plan, { now, uid, operation, next, body })
}

// ---- Blocks ----

// The organization's block tag list (cmsBlockTags on the organization
// document), read through the plan so a list change stales a check. Empty
// means unrestricted.
const readBlockTagList = async (validation, reader, orgId) => {
  const snap = await reader.doc(orgRefOf(orgId))
  return validation.normalizeBlockTagList(snap.exists ? snap.data()?.cmsBlockTags : null)
}

// Tag rule findings: notices while they are warnings, problems once they
// are errors (BLOCK_TAG_RULE_SEVERITY).
const addBlockTagFindings = (plan, findings) => {
  problem(plan, 'block.tags', ...findings.filter(issue => issue.severity === 'error').map(issue => `${issue.code}: ${issue.message}`))
  const notices = findings.filter(issue => issue.severity !== 'error').map(issue => `${issue.code}: ${issue.message}`)
  if (notices.length)
    plan.notices = [...(plan.notices || []), ...notices]
}

const planBlock = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const blocks = orgRefOf(orgId).collection('blocks')

  if (operation.type === 'block.create') {
    const block = isPlainObject(operation.block) ? JSON.parse(JSON.stringify(operation.block)) : null
    if (!block) {
      problem(plan, 'block.document', 'block must be a block document.')
      return plan
    }
    const blockId = requireDocId(block.docId, 'block docId')
    const ref = blocks.doc(blockId)
    if ((await reader.doc(ref)).exists)
      problem(plan, 'block.exists', `Block "${blockId}" already exists. Use block.draft to change it.`)
    problem(plan, 'block.design-reference', ...core.designReferenceProblems(block.meta?.design, 'block.meta.design'))
    const themes = await reader.query(orgRefOf(orgId).collection('themes'), `organizations/${orgId}/themes`)
    const validation = await validationPromise
    const blockTagList = await readBlockTagList(validation, reader, orgId)
    const [{ checkImportedBlock }, engine] = await loadImportCheck()
    const findings = await checkImportedBlock(block, { knownThemeIds: themes.docs.map(doc => doc.id), blockTagList, renderTemplate: engine.renderTemplateAsync })
    if (findings.hardError)
      problem(plan, 'block.validation', findings.hardError)
    problem(plan, 'block.validation', ...findings.blocking.map(issue => `${issue.code}: ${issue.message}`))
    const isThemeName = issue => String(issue.code || '').startsWith('theme.')
    plan.notices = findings.notices.filter(issue => !isThemeName(issue)).map(issue => `${issue.code}: ${issue.message}`)
    const themeDocs = Object.fromEntries(themes.docs.map(doc => [doc.id, doc.data()]))
    const selectedThemes = (findings.doc || block).themes
    const namedFindings = validation.themeNameFindings(validation.templateClassStrings((findings.doc || block).content), commonThemeTokens(selectedThemes, themeDocs))
    addThemeNameFindings(plan, namedFindings, blockTargetsStandardThemes(validation, selectedThemes, themeDocs))
    const doc = { ...JSON.parse(JSON.stringify(core.NEW_BLOCK_DEFAULTS)), ...(findings.doc || block), docId: blockId, doc_created_at: now, ...stamp(uid, now) }
    addWrite(plan, ref, doc, 'set', `Create library block "${doc.name || blockId}" (${blockId}). Nothing uses it yet.`)
    plan.result = { blockId }
    return plan
  }

  // block.draft: checked here; written by the shared draft save (base check,
  // kept replaced drafts), as source "agent".
  const blockId = requireDocId(operation.blockId, 'block id')
  const ref = blocks.doc(blockId)
  const snap = await reader.doc(ref)
  if (!snap.exists) {
    problem(plan, 'block.not-found', `Block "${blockId}" does not exist. Use block.create.`)
    return plan
  }
  if (!isPlainObject(operation.definition) || typeof operation.definition.content !== 'string')
    problem(plan, 'block.definition', 'definition must be a block definition with string content.')
  if (typeof operation.baseHash !== 'string')
    problem(plan, 'block.base-hash-required', 'baseHash is required: the fingerprint of the definition you started from.')
  if (isPlainObject(operation.definition) && isPlainObject(operation.definition.meta))
    problem(plan, 'block.design-reference', ...core.designReferenceProblems(operation.definition.meta.design, 'definition.meta.design'))
  const revisionsCore = await revisionsCorePromise
  const block = snap.data() || {}
  let current = block
  if (Number.isInteger(block.draftRevision)) {
    const draftSnap = await reader.doc(ref.collection('revisions').doc(String(block.draftRevision)))
    if (draftSnap.exists && draftSnap.data()?.status === 'draft')
      current = draftSnap.data().definition || block
  }
  if (typeof operation.baseHash === 'string' && operation.baseHash !== revisionsCore.blockDefinitionHash(current)) {
    problem(plan, 'block.changed', `Block "${blockId}" changed since you loaded it (its ${current === block ? 'released definition' : `unreleased draft, revision ${block.draftRevision}`} is different). Load it again before drafting.`)
    plan.currentHash = revisionsCore.blockDefinitionHash(current)
  }
  // Tags are library metadata, not part of the definition: a draft neither
  // saves nor releases them. The rules check the tags the block carries.
  const validation = await validationPromise
  addBlockTagFindings(plan, validation.blockTagFindings(block.tags, await readBlockTagList(validation, reader, orgId)))
  if (isPlainObject(operation.definition) && operation.definition.tags !== undefined)
    plan.notices = [...(plan.notices || []), 'definition.tags is ignored: tags are block metadata, which a draft does not save. Change them in the Block Editor.']
  if (isPlainObject(operation.definition) && typeof operation.definition.content === 'string') {
    const themes = await reader.query(orgRefOf(orgId).collection('themes'), `organizations/${orgId}/themes`)
    const themeDocs = Object.fromEntries(themes.docs.map(doc => [doc.id, doc.data()]))
    const blockThemes = Array.isArray(operation.definition.themes) ? operation.definition.themes : block.themes
    const findings = validation.themeNameFindings(validation.templateClassStrings(operation.definition.content), commonThemeTokens(blockThemes, themeDocs))
    addThemeNameFindings(plan, findings, blockTargetsStandardThemes(validation, blockThemes, themeDocs))
  }
  if (isPlainObject(operation.definition)) {
    // Describe what the save will store: fields the request leaves out keep
    // the current definition's (saveDraft completes them the same way).
    const changed = revisionsCore.changedDefinitionFields(current, revisionsCore.completeBlockDefinition(operation.definition, current))
    plan.summary.push(changed.length ? `Save a draft of "${block.name || blockId}" changing ${changed.join(', ')}. No page changes until a developer releases it.` : `No definition changes for "${block.name || blockId}".`)
  }
  plan.changes.push({ path: ref.path, action: 'draft' })
  plan.draft = { blockId, ref }
  plan.result = { blockId }
  return plan
}

// ---- Sites ----

// site.create { name, theme, domains, settings? }: a new site as the Hub's
// new-site form makes it (site settings defaults, the creator as its only user unless
// they are an organization admin), seeded from the theme's default menus and
// site settings (site.vue seedNewSiteFromTheme). Nothing is published.
// site.update { siteId, fields }: the site's SEO (meta title, description,
// structured data) on the draft site document. Published site settings are
// untouched until a developer publishes the site from the Hub.
const planSiteUpdate = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const siteId = requireDocId(operation.siteId, 'site id')
  const siteRef = orgRefOf(orgId).collection('sites').doc(siteId)
  const siteSnap = await reader.doc(siteRef)
  if (!siteSnap.exists) {
    problem(plan, 'site.not-found', `Site "${siteId}" does not exist.`)
    return plan
  }
  const fields = isPlainObject(operation.fields) ? operation.fields : {}
  const update = {}
  for (const [key, value] of Object.entries(fields)) {
    if (!core.SITE_UPDATE_FIELDS.includes(key))
      problem(plan, 'fields.not-allowed', `"${key}" can't be set by site.update (allowed: ${core.SITE_UPDATE_FIELDS.join(', ')}). Set it in the Hub's site settings.`)
    else if (typeof value !== 'string')
      problem(plan, 'fields.type', `${key} must be a string.`)
    else
      update[key] = value
  }
  if (!Object.keys(fields).length)
    problem(plan, 'site.no-fields', 'No site fields to change.')
  addStructuredDataFindings(core, plan, update)
  addWrite(plan, siteRef, { ...update, ...stamp(uid, now) }, 'update', `Update site ${siteId}: ${Object.keys(update).join(', ')}. Published site settings are unchanged.`)
  plan.result = { siteId }
  return plan
}

// site.settings { siteId, settings }: branding, contact, social, menu
// position and tracking on the draft site document, from an allow-list.
const planSiteSettings = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const siteId = requireDocId(operation.siteId, 'site id')
  if (siteId === 'templates') {
    problem(plan, 'site.templates-site', 'The templates site has no settings of its own.')
    return plan
  }
  const siteRef = orgRefOf(orgId).collection('sites').doc(siteId)
  const siteSnap = await reader.doc(siteRef)
  if (!siteSnap.exists) {
    problem(plan, 'site.not-found', `Site "${siteId}" does not exist.`)
    return plan
  }
  const settings = isPlainObject(operation.settings) ? operation.settings : {}
  if (!Object.keys(settings).length)
    problem(plan, 'site.no-fields', 'No site settings to change.')
  const found = core.siteSettingsProblems(settings, { mediaHosts: mediaHosts() })
  for (const { code, message } of found)
    problem(plan, code, message)
  const update = Object.fromEntries(Object.entries(settings).filter(([key]) => core.SITE_SETTINGS_FIELDS.includes(key)))
  problem(plan, 'site.splash-color', ...[await splashColorProblem(reader, orgId, siteSnap.data()?.theme, update.splashBackgroundColor)].filter(Boolean))
  // sitemap: posts choices merge into the stored ones; a custom type's
  // choice must name an enabled custom post type page on this site.
  if (update.sitemap !== undefined && !found.some(entry => entry.code === 'site.sitemap')) {
    const customIds = Object.keys(update.sitemap.posts || {}).filter(key => key.startsWith('page:')).map(key => key.slice(5))
    for (const pageId of customIds) {
      const pageSnap = DOC_ID_PATTERN.test(pageId) ? await reader.doc(siteRef.collection('pages').doc(pageId)) : null
      if (!pageSnap?.exists || !isCustomTypePage(pageSnap.data()))
        problem(plan, 'site.sitemap', `sitemap.posts["page:${pageId}"] names no custom post type on this site: the page must exist with post: true and postType.enabled (cms_list_pages marks them customPostType).`)
    }
    const merged = core.mergeSitemapSettings(siteSnap.data()?.sitemap, update.sitemap)
    for (const message of merged.errors)
      problem(plan, 'site.sitemap', message)
    if (merged.sitemap)
      update.sitemap = merged.sitemap
  }
  addWrite(plan, siteRef, { ...update, ...stamp(uid, now) }, 'update', `Update site ${siteId} settings: ${Object.keys(update).join(', ')}. Published site settings are unchanged.`)
  plan.result = { siteId }
  return plan
}

// site.menus { siteId, menus }: the site's whole menus, checked against its
// draft pages as the menu editor keeps them.
const planSiteMenus = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const siteId = requireDocId(operation.siteId, 'site id')
  if (siteId === 'templates') {
    problem(plan, 'site.templates-site', 'The templates site has no menus of its own.')
    return plan
  }
  const siteRef = orgRefOf(orgId).collection('sites').doc(siteId)
  if (!(await reader.doc(siteRef)).exists) {
    problem(plan, 'site.not-found', `Site "${siteId}" does not exist.`)
    return plan
  }
  const pagesSnap = await reader.query(siteRef.collection('pages'), `${siteRef.path}/pages`)
  const pages = Object.fromEntries(pagesSnap.docs.map(doc => [doc.id, doc.data() || {}]))
  for (const { code, message } of core.menuProblems(operation.menus, pages))
    problem(plan, code, message)
  const menus = isPlainObject(operation.menus) ? core.withRootMenus(operation.menus) : {}
  addWrite(plan, siteRef, { menus, ...stamp(uid, now) }, 'update', `Replace the menus of site ${siteId} (${Object.keys(menus).join(', ')}). Published menus are unchanged until the site is published.`)
  plan.result = { siteId }
  return plan
}

// Key order is not a difference between two instances' values.
const sortedKeys = (value) => {
  if (Array.isArray(value))
    return value.map(sortedKeys)
  return isPlainObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedKeys(value[key])])) : value
}

const millisOf = (value) => {
  if (typeof value?.toMillis === 'function')
    return value.toMillis()
  const millis = typeof value === 'number' ? value : Date.parse(value || '')
  return Number.isFinite(millis) ? millis : 0
}

// Firestore refuses a transaction request over 10 MiB.
const MAX_SYNCED_WRITE_BYTES = 8 * 1024 * 1024

// site.syncedValues { siteId, blockId, values, replace? }: the values a synced
// block (site chrome) shares across the site's draft pages. The newest
// instance is the source, as in onPageUpdated, and every draft page that has
// the block is written in the same transaction, so the change does not depend
// on that trigger finishing. One newer blockUpdatedAt on every copy leaves the
// trigger nothing to replace.
const planSiteSyncedValues = async (core, reader, { orgId, uid, now, operation }) => {
  const plan = createPlan()
  const siteId = requireDocId(operation.siteId, 'site id')
  const blockId = requireDocId(operation.blockId, 'block id')
  const { siteRef } = await loadSiteAndPage(reader, plan, { orgId, siteId })
  if (!siteRef)
    return plan
  const pagesSnap = await reader.query(siteRef.collection('pages').where('blockIds', 'array-contains', blockId), `${siteRef.path}/pages?blockIds=${blockId}`)
  const instances = pagesSnap.docs.flatMap((doc) => {
    const page = doc.data() || {}
    return ['content', 'postContent'].flatMap(key => (Array.isArray(page[key]) ? page[key] : [])
      .filter(instance => instance?.blockId === blockId)
      .map(instance => ({ doc, page, instance })))
  })
  const synced = instances.filter(({ instance }) => instance.synced)
  if (!synced.length) {
    if (instances.length)
      problem(plan, 'block.not-synced', `"${blockId}" is not a synced block on site "${siteId}"; change each instance with page.setValues.`)
    else
      problem(plan, 'instance.not-found', `No draft page on site "${siteId}" has the block "${blockId}". Place it with page.placeBlock first.`)
    return plan
  }
  const source = synced.reduce((newest, entry) => (millisOf(entry.instance.blockUpdatedAt) > millisOf(newest.instance.blockUpdatedAt) ? entry : newest))
  const { doc, page, instance } = source
  if (Number(instance.templateVersion) !== 2)
    problem(plan, 'values.template-v1', 'Values can only be set on Template v2 blocks.')
  if (!isPlainObject(operation.values) || !Object.keys(operation.values).length || valuesTooLarge(operation.values)) {
    problem(plan, 'values.invalid', 'values must be a non-empty object under 200 KB.')
    return plan
  }
  const values = operation.replace === true
    ? clone(operation.values)
    : { ...(isPlainObject(instance.values) ? instance.values : {}), ...clone(operation.values) }
  problem(plan, 'values.schema', ...core.validateInstanceValues(instance.schema, values))
  // Newer than every copy, even one stamped by a clock ahead of this one:
  // onPageUpdated only replaces older instances.
  const newest = Math.max(...synced.map(entry => millisOf(entry.instance.blockUpdatedAt)))
  const blockUpdatedAt = new Date(Math.max(now, newest + 1)).toISOString()
  const sourceFields = clone(instance)
  delete sourceFields.useForCustomPost
  // The page holding the source first; the others keep their version, as when
  // onPageUpdated copies to them.
  const targets = new Map([[doc.id, { doc, page }], ...synced.map(entry => [entry.doc.id, { doc: entry.doc, page: entry.page }])])
  const pageCount = targets.size
  const label = instanceLabel(instance)
  let bytes = 0
  for (const target of targets.values()) {
    const next = clone(target.page)
    const update = {}
    for (const key of ['content', 'postContent']) {
      if (!(Array.isArray(next[key]) && next[key].some(entry => entry?.blockId === blockId && entry.synced)))
        continue
      next[key] = next[key].map((entry) => {
        if (entry?.blockId !== blockId || !entry.synced)
          return entry
        // The placement keeps its own id and entry-form flag.
        const updated = { ...clone(sourceFields), id: entry.id, values: clone(values), blockUpdatedAt }
        if ('useForCustomPost' in entry)
          updated.useForCustomPost = entry.useForCustomPost
        return updated
      })
      update[key] = next[key]
    }
    bytes += Buffer.byteLength(JSON.stringify(update))
    const isSource = target.doc.id === doc.id
    addWrite(plan, target.doc.ref, isSource ? { ...update, version: core.getNextVersion(page.version), ...stamp(uid, now) } : update, 'update', isSource ? `Set ${Object.keys(operation.values).join(', ')} on the synced block "${label}" on all ${pageCount} draft page(s) of ${siteId} that have it.` : '')
    if (siteId !== 'templates')
      await prepareCustomTypeWrite(plan, { pageRef: target.doc.ref, pageId: target.doc.id, next })
  }
  if (bytes > MAX_SYNCED_WRITE_BYTES || pageCount > 400)
    problem(plan, 'site.too-large', `The ${pageCount} draft pages with "${label}" are too large to change together; edit the block in the Hub.`)
  if (new Set(synced.map(entry => JSON.stringify(sortedKeys(entry.instance.values || {})))).size > 1)
    plan.notices = [...(plan.notices || []), 'The block\'s draft instances hold different values now. The newest instance\'s values are used, and every page gets them.']
  plan.notices = [...(plan.notices || []), siteId === 'templates' ? core.TEMPLATE_COPY_NOTICE : 'Published pages keep the old values until a person publishes them. Publishing one page that has this block should update the others; on a large site, publish them all.']
  plan.result = { siteId, blockId, pageId: doc.id, instanceId: instance.id, pages: pageCount }
  return plan
}

const planSite = async (core, reader, context) => {
  if (context.operation.type === 'site.syncedValues')
    return planSiteSyncedValues(core, reader, context)
  if (context.operation.type === 'site.update')
    return planSiteUpdate(core, reader, context)
  if (context.operation.type === 'site.settings')
    return planSiteSettings(core, reader, context)
  if (context.operation.type === 'site.menus')
    return planSiteMenus(core, reader, context)
  const { orgId, uid, now, operation } = context
  const plan = createPlan()
  const org = orgRefOf(orgId)
  const name = typeof operation.name === 'string' ? operation.name.trim() : ''
  if (!name)
    problem(plan, 'site.name-required', 'A site needs a name.')
  const themeId = optionalDocId(operation.theme, 'theme id')
  let themeDoc = null
  if (!themeId) {
    problem(plan, 'site.theme-required', 'A site needs a theme.')
  }
  else {
    const themeSnap = await reader.doc(org.collection('themes').doc(themeId))
    if (themeSnap.exists)
      themeDoc = themeSnap.data() || {}
    else
      problem(plan, 'theme.not-found', `Theme "${themeId}" does not exist.`)
  }
  // Like the Hub form: at least one domain, each 45 characters or fewer.
  // Domains reach the public renderer only when the site settings are
  // published.
  const domains = Array.isArray(operation.domains) ? operation.domains.map(domain => (typeof domain === 'string' ? domain.trim() : domain)) : []
  if (!domains.length || domains.some(domain => typeof domain !== 'string' || !domain))
    problem(plan, 'site.domains', 'A site needs at least one domain (domains: ["example.com"]).')
  else if (domains.some(domain => domain.length > 45))
    problem(plan, 'site.domains', 'Each domain must be 45 characters or fewer.')
  const settings = isPlainObject(operation.settings) ? operation.settings : {}
  const defaults = core.siteSettingsDefaults()
  const chosen = {}
  const kindOf = value => (Array.isArray(value) ? 'a list of strings' : typeof value === 'boolean' ? 'true or false' : 'a string')
  for (const [key, value] of Object.entries(settings)) {
    const kind = kindOf(defaults[key])
    const valid = kind === 'a list of strings'
      ? (Array.isArray(value) && value.every(item => typeof item === 'string'))
      : (kind === 'true or false' ? typeof value === 'boolean' : typeof value === 'string')
    if (!core.SITE_CREATE_FIELDS.includes(key))
      problem(plan, 'fields.not-allowed', `"${key}" can't be set by site.create (allowed: ${core.SITE_CREATE_FIELDS.join(', ')}). Set it in the Hub's site settings.`)
    else if (!valid)
      problem(plan, 'fields.type', `${key} must be ${kind}.`)
    else
      chosen[key] = value
  }
  if (chosen.allowedThemes?.length && themeId && !chosen.allowedThemes.includes(themeId))
    problem(plan, 'site.allowed-themes', 'allowedThemes must include the site\'s theme.')
  addStructuredDataFindings(core, plan, chosen)
  problem(plan, 'site.splash-color', ...[await splashColorProblem(reader, orgId, themeId, chosen.splashBackgroundColor)].filter(Boolean))

  const isAdmin = await permissionCheck(uid, 'assign', `organizations/${orgId}`)
  const siteRef = org.collection('sites').doc()
  // The Hub's new-site form has every default except members-only content.
  const { restrictedContent: _restrictedContent, ...formDefaults } = defaults
  const siteDoc = {
    ...formDefaults,
    ...chosen,
    name,
    theme: themeId || '',
    ...core.normalizeSiteDomainSettings({ domains, ...(Object.hasOwn(chosen, 'canonicalDomain') ? { canonicalDomain: chosen.canonicalDomain } : {}) }),
    users: isAdmin ? [] : [uid],
    docId: siteRef.id,
    doc_created_at: now,
    ...stamp(uid, now),
  }
  const pageWrites = []
  if (themeDoc) {
    const themeMenus = core.deriveThemeMenus(themeDoc)
    if (themeMenus) {
      const templates = await reader.query(org.collection('sites').doc('templates').collection('pages'), `organizations/${orgId}/sites/templates/pages`)
      const templatePages = Object.fromEntries(templates.docs.map(doc => [doc.id, doc.data() || {}]))
      const { menus, pages } = core.seedMenusFromTheme(themeMenus, templatePages, () => siteRef.collection('pages').doc().id, now)
      siteDoc.menus = menus
      pageWrites.push(...pages)
    }
    Object.assign(siteDoc, core.buildThemeSettingsPayload(themeDoc, siteDoc))
  }
  addWrite(plan, siteRef, siteDoc, 'set', `Create site "${name}" with theme ${themeId}. Nothing is published.`)
  for (const { pageId, payload } of pageWrites)
    addWrite(plan, siteRef.collection('pages').doc(pageId), { ...payload, docId: pageId, uid }, 'set', `Create draft page "${payload.name}" at /${payload.slug} from the theme's templates.`)
  const pageIds = pageWrites.map(page => page.pageId)
  plan.result = { siteId: siteRef.id, pageIds }
  return plan
}

// ---- Check and run ----

const OPERATION_AREA = type => String(type || '').split('.')[0]

const planOperation = async (reader, context) => {
  const core = await corePromise
  const area = OPERATION_AREA(context.operation.type)
  if (area === 'theme')
    return planTheme(core, reader, context)
  if (area === 'page')
    return planPage(core, reader, context)
  if (area === 'site')
    return planSite(core, reader, context)
  if (area === 'post')
    return planPost(core, reader, context)
  if (area === 'template')
    return planTemplate(core, reader, context)
  return planBlock(core, reader, context)
}

// Checks the organization, the operation type and the caller's write
// permission. `uid` is the signed-in user, or for an agent key the developer
// who created it.
const authorizeOperation = async ({ uid, orgId: rawOrgId, operation }) => {
  const orgId = requireDocId(rawOrgId, 'organization id')
  const core = await corePromise
  if (!isPlainObject(operation) || !core.CMS_OPERATION_TYPES.includes(operation.type))
    throw new HttpsError('invalid-argument', `operation.type must be one of: ${core.CMS_OPERATION_TYPES.join(', ')}.`)
  const target = PERMISSION_TARGETS[OPERATION_AREA(operation.type)]
  if (!await permissionCheck(uid, 'write', `organizations/${orgId}/${target}`))
    throw new HttpsError('permission-denied', `Not allowed to change ${target} in this organization.`)
  return { uid, orgId, operation }
}

const assertOperationCaller = async (request) => {
  const uid = request?.auth?.uid
  if (!uid)
    throw new HttpsError('unauthenticated', 'Authentication required.')
  if (request?.data?.uid !== uid)
    throw new HttpsError('permission-denied', 'UID mismatch.')
  return authorizeOperation({ uid, orgId: request.data.orgId, operation: request.data.operation })
}

const describePlan = (plan, checksum) => ({
  summary: plan.summary,
  changes: plan.changes,
  problems: plan.problems,
  problemCodes: plan.problemCodes,
  notices: plan.notices || [],
  blocked: plan.problems.length > 0,
  result: plan.result,
  ...(plan.currentHash ? { currentHash: plan.currentHash } : {}),
  checksum,
})

// Plans an authorized operation and writes nothing.
const performCheck = async ({ uid, orgId, operation }) => {
  const reader = createReader(null)
  const plan = await planOperation(reader, { orgId, uid, now: Date.now(), operation })
  return describePlan(plan, checksumOf(operation, reader.reads))
}

// Runs an authorized operation if its checksum still matches. `via` is
// "hub" or "agent"; agent runs also record the key and parent connection.
const performRun = async ({ uid, orgId, operation, checksum, client = '', via = 'hub', agentKeyId = null, agentConnectionId = null }) => {
  if (typeof checksum !== 'string' || !checksum)
    throw new HttpsError('invalid-argument', 'checksum is required: run cms-checkOperation first.')
  const now = Date.now()
  // Top level, like agent keys: the generic Firestore rules give clients no
  // access to top-level collections they hold no role on, so organization
  // editors can't edit the record of what they and agents ran.
  const auditRef = db.collection('cms-operations').doc()
  const auditBase = {
    orgId,
    type: operation.type,
    checksum,
    runBy: uid,
    runAt: new Date(now).toISOString(),
    via,
    agentKeyId,
    agentConnectionId,
    client: String(client || '').slice(0, 100),
    status: 'applied',
  }

  const outcome = await db.runTransaction(async (transaction) => {
    const reader = createReader(transaction)
    const plan = await planOperation(reader, { orgId, uid, now, operation })
    if (checksumOf(operation, reader.reads) !== checksum)
      throw new HttpsError('failed-precondition', 'Something this operation depends on changed since it was checked. Check it again.')
    if (plan.problems.length)
      throw new HttpsError('failed-precondition', `The operation has problems: ${plan.problems.join(' ')}`)
    if (plan.draft)
      return { plan }
    for (const write of plan.writes) {
      if (write.mode === 'set')
        transaction.set(write.ref, write.data)
      else
        transaction.update(write.ref, write.data)
    }
    transaction.set(auditRef, { ...auditBase, operation, changes: plan.changes, result: plan.result })
    return { plan }
  })

  let result = outcome.plan.result
  if (outcome.plan.draft) {
    // The draft save is its own transaction with the same base check.
    const revisionsCore = await revisionsCorePromise
    const draft = await saveDraft(revisionsCore, {
      uid,
      blockId: outcome.plan.draft.blockId,
      blockRef: outcome.plan.draft.ref,
      data: { definition: operation.definition, source: via === 'agent' ? 'agent' : 'editor', baseHash: operation.baseHash, baseRevision: operation.baseRevision ?? null },
    })
    result = { ...result, ...draft }
    const { definition: _definition, ...recorded } = operation
    await auditRef.set({ ...auditBase, operation: recorded, changes: outcome.plan.changes, result })
  }
  logger.log(`CMS operation ${operation.type} run by ${uid} via ${via}`, { orgId, result, agentKeyId, agentConnectionId })
  return { operationId: auditRef.id, status: 'applied', result, summary: outcome.plan.summary }
}

exports.checkOperation = onCall({ timeoutSeconds: 120 }, async (request) => {
  const caller = await assertOperationCaller(request)
  return performCheck(caller)
})

exports.runOperation = onCall({ timeoutSeconds: 120 }, async (request) => {
  const caller = await assertOperationCaller(request)
  return performRun({ ...caller, checksum: request.data.checksum, client: request.data.client, via: 'hub' })
})

// ---- Site readiness (phase 6) ----

const READINESS_MAX_PAGES = 500
const READINESS_MAX_BLOCK_CHECKS = 100
// Where the Hub's media lives: Cloudflare Images and the R2 public host.
const mediaHosts = () => {
  const hosts = ['imagedelivery.net']
  try {
    hosts.push(new URL(process.env.CLOUDFLARE_R2_PUBLIC_URL).hostname)
  }
  catch {}
  return hosts
}
const loadValidation = () => Promise.all([import('./helpers/cmsBlockValidation.mjs'), import('@edgedev/template-engine')])

// What stops a site from being finished: see buildSiteReadiness in
// helpers/cmsOperations.mjs. Reads only.
const gatherSiteReadiness = async ({ orgId, siteId }) => {
  const core = await corePromise
  const org = orgRefOf(orgId)
  const siteRef = org.collection('sites').doc(siteId)
  const siteSnap = await siteRef.get()
  // The templates site needs no site document; its report checks the
  // templates' blocks (buildSiteReadiness, templates).
  const templates = siteId === 'templates'
  if (!siteSnap.exists && !templates)
    throw new HttpsError('not-found', `Site "${siteId}" does not exist.`)
  const site = (siteSnap.exists && siteSnap.data()) || {}
  const themeSnap = site.theme ? await org.collection('themes').doc(String(site.theme)).get() : null
  const pagesSnap = await siteRef.collection('pages').limit(READINESS_MAX_PAGES + 1).get()
  const publishedSnap = await siteRef.collection('published').limit(READINESS_MAX_PAGES + 1).get()
  const pages = Object.fromEntries(pagesSnap.docs.slice(0, READINESS_MAX_PAGES).map(doc => [doc.id, doc.data() || {}]))
  const published = Object.fromEntries(publishedSnap.docs.slice(0, READINESS_MAX_PAGES).map(doc => [doc.id, doc.data() || {}]))

  const blockIds = new Set()
  for (const page of Object.values(pages)) {
    for (const instance of [...(page.content || []), ...(page.postContent || [])]) {
      if (instance?.blockId)
        blockIds.add(String(instance.blockId))
    }
  }
  const blocks = {}
  const drafts = {}
  await Promise.all([...blockIds].map(async (blockId) => {
    const snap = await org.collection('blocks').doc(blockId).get()
    if (!snap.exists)
      return
    const block = snap.data() || {}
    blocks[blockId] = block
    if (Number.isInteger(block.draftRevision))
      drafts[blockId] = block.draftRevision
  }))

  const [validation, engine] = await loadValidation()
  const themes = await org.collection('themes').get()
  const knownThemeIds = themes.docs.map(doc => doc.id)
  const blockChecks = {}
  const checked = Object.keys(blocks).sort().slice(0, READINESS_MAX_BLOCK_CHECKS)
  for (const blockId of checked)
    blockChecks[blockId] = await validation.validateBlock({ ...blocks[blockId] }, { knownThemeIds, renderTemplate: engine.renderTemplateAsync })

  // Other sites on the same Google Analytics ID.
  const sites = {}
  const analyticsId = String(site.trackingGoogleAnalytics || '').trim()
  if (analyticsId && !templates) {
    const sharing = await org.collection('sites').where('trackingGoogleAnalytics', '==', analyticsId).get()
    for (const doc of sharing.docs)
      sites[doc.id] = doc.data() || {}
  }

  const report = core.buildSiteReadiness({ siteId, sites, site, theme: themeSnap?.exists ? themeSnap.data() : null, pages, published, blocks, drafts, blockChecks, mediaHosts: mediaHosts(), templates })
  const blockCount = Object.keys(blocks).length
  const morePages = pagesSnap.size > READINESS_MAX_PAGES || publishedSnap.size > READINESS_MAX_PAGES
  const truncated = morePages || blockCount > READINESS_MAX_BLOCK_CHECKS
  if (truncated) {
    // What the check skipped may hold errors, so an incomplete check never
    // says the site is ready. Reported as an error item, so the Hub dialog,
    // the agent endpoint and the MCP all show it.
    const covered = []
    if (morePages)
      covered.push(`the first ${READINESS_MAX_PAGES} pages`)
    if (blockCount > READINESS_MAX_BLOCK_CHECKS)
      covered.push(`${READINESS_MAX_BLOCK_CHECKS} of ${blockCount} blocks`)
    report.items.unshift({ severity: 'error', code: 'site.check-incomplete', message: `The check is incomplete: it covered ${covered.join(' and ')}, so it can't confirm the site is ready.` })
    report.counts.error += 1
    report.ready = false
  }
  return {
    siteId,
    ...report,
    pagesChecked: Object.keys(pages).length,
    blocksChecked: checked.length,
    truncated,
  }
}

// cms-siteReadiness { orgId, siteId }: for anyone who can read the sites.
exports.siteReadiness = onCall({ timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
  const uid = request?.auth?.uid
  if (!uid)
    throw new HttpsError('unauthenticated', 'Authentication required.')
  if (request?.data?.uid !== uid)
    throw new HttpsError('permission-denied', 'UID mismatch.')
  const orgId = requireDocId(request.data.orgId, 'organization id')
  const siteId = requireDocId(request.data.siteId, 'site id')
  if (!await permissionCheck(uid, 'read', `organizations/${orgId}/sites`))
    throw new HttpsError('permission-denied', 'Not allowed to read sites in this organization.')
  return gatherSiteReadiness({ orgId, siteId })
})

// ---- Page reads (agent page editing) ----

const PAGE_OUTLINE_MAX_BLOCKS = 200

const loadSite = async (orgId, siteId) => {
  const siteRef = orgRefOf(orgId).collection('sites').doc(siteId)
  const siteSnap = await siteRef.get()
  // The templates site needs no site document (its templates are its pages).
  if (!siteSnap.exists && siteId !== 'templates')
    throw new HttpsError('not-found', `Site "${siteId}" does not exist.`)
  return { siteRef, site: (siteSnap.exists && siteSnap.data()) || {} }
}

// The site's menus and pages with their publication state (buildSitePages
// in helpers/cmsOperations.mjs). Reads only.
const gatherSitePages = async ({ orgId, siteId }) => {
  const core = await corePromise
  const { siteRef, site } = await loadSite(orgId, siteId)
  const pagesSnap = await siteRef.collection('pages').limit(READINESS_MAX_PAGES + 1).get()
  const publishedSnap = await siteRef.collection('published').limit(READINESS_MAX_PAGES + 1).get()
  const pages = Object.fromEntries(pagesSnap.docs.slice(0, READINESS_MAX_PAGES).map(doc => [doc.id, doc.data() || {}]))
  const published = Object.fromEntries(publishedSnap.docs.slice(0, READINESS_MAX_PAGES).map(doc => [doc.id, doc.data() || {}]))
  return {
    siteId,
    siteName: String(site.name || ''),
    ...core.buildSitePages({ site, pages, published }),
    // The draft site's sitemap settings, so a site.settings sitemap patch can
    // start from what is stored.
    sitemap: isPlainObject(site.sitemap) ? site.sitemap : null,
    pageCount: Object.keys(pages).length,
    truncated: pagesSnap.size > READINESS_MAX_PAGES || publishedSnap.size > READINESS_MAX_PAGES,
  }
}

// One page as an outline (buildPageOutline in helpers/cmsOperations.mjs):
// the draft, or its published copy with the route the published menus give
// it. Reads only.
const gatherPageOutline = async ({ orgId, siteId, pageId, source = 'draft', includeValues = true, includeSchema = false }) => {
  const core = await corePromise
  const from = source === 'published' ? 'published' : 'draft'
  const { siteRef, site } = await loadSite(orgId, siteId)
  const draftSnap = await siteRef.collection('pages').doc(pageId).get()
  const liveSnap = await siteRef.collection('published').doc(pageId).get()
  const page = from === 'published' ? liveSnap : draftSnap
  if (!page.exists)
    throw new HttpsError('not-found', `${from === 'published' ? 'Published' : 'Draft'} page "${pageId}" does not exist on site "${siteId}".`)
  let menus = site.menus
  if (from === 'published') {
    const settings = await orgRefOf(orgId).collection('published-site-settings').doc(siteId).get()
    menus = settings.exists ? settings.data()?.menus : null
  }
  const data = page.data() || {}
  const blockIds = [...new Set([...(data.content || []), ...(data.postContent || [])].map(instance => String(instance?.blockId || '')).filter(Boolean))]
  if (blockIds.length > PAGE_OUTLINE_MAX_BLOCKS)
    throw new HttpsError('failed-precondition', `The page uses ${blockIds.length} library blocks; outlines read at most ${PAGE_OUTLINE_MAX_BLOCKS}.`)
  const blocks = {}
  await Promise.all(blockIds.map(async (blockId) => {
    const snap = await orgRefOf(orgId).collection('blocks').doc(blockId).get()
    if (snap.exists)
      blocks[blockId] = snap.data() || {}
  }))
  return {
    siteId,
    ...core.buildPageOutline({
      pageId,
      page: data,
      source: from,
      status: draftSnap.exists ? core.pagePublicationStatus(draftSnap.data() || {}, liveSnap.exists ? (liveSnap.data() || {}) : null) : 'missing',
      path: core.pageRoutePath(menus, pageId),
      blocks,
      includeValues: includeValues !== false,
      includeSchema: includeSchema === true,
    }),
  }
}

// ---- Post reads (agent post editing) ----

const POSTS_MAX = 500
const POST_LIST_MAX = 100

// The library blocks a set of posts uses, at most PAGE_OUTLINE_MAX_BLOCKS.
const readLibraryBlocks = async (orgId, docs, what) => {
  const blockIds = [...new Set(docs.flatMap(doc => (Array.isArray(doc?.content) ? doc.content : []).map(instance => String(instance?.blockId || '')).filter(Boolean)))]
  if (blockIds.length > PAGE_OUTLINE_MAX_BLOCKS)
    throw new HttpsError('failed-precondition', `${what} use ${blockIds.length} library blocks; post reads read at most ${PAGE_OUTLINE_MAX_BLOCKS}. Ask for fewer posts.`)
  const blocks = {}
  await Promise.all(blockIds.map(async (blockId) => {
    const snap = await orgRefOf(orgId).collection('blocks').doc(blockId).get()
    if (snap.exists)
      blocks[blockId] = snap.data() || {}
  }))
  return blocks
}

// A site's posts, newest first, with their publication state (the Hub's
// status: the draft resolved as publishing resolves it, compared with the
// snapshot). Filtered by type and tag, paged by postId. Reads only.
const gatherSitePosts = async ({ orgId, siteId, type = null, tag = null, postTypeId = null, limit = 50, startAfter = null }) => {
  const core = await corePromise
  if (type !== null && type !== undefined && (typeof type !== 'string' || core.normalizePostType(type) !== type))
    throw new HttpsError('invalid-argument', 'type must be "post", "event" or a custom type key ("custom-…", as cms_list_posts reports it).')
  if (postTypeId !== null && postTypeId !== undefined && (typeof postTypeId !== 'string' || !DOC_ID_PATTERN.test(postTypeId)))
    throw new HttpsError('invalid-argument', 'postTypeId must be a page id.')
  if (tag !== null && tag !== undefined && typeof tag !== 'string')
    throw new HttpsError('invalid-argument', 'tag must be a string.')
  const count = (limit === undefined || limit === null) ? 50 : Number(limit)
  if (!Number.isInteger(count) || count < 1 || count > POST_LIST_MAX)
    throw new HttpsError('invalid-argument', `limit must be a whole number from 1 to ${POST_LIST_MAX}.`)
  const { siteRef, site } = await loadSite(orgId, siteId)
  const postsSnap = await siteRef.collection('posts').limit(POSTS_MAX + 1).get()
  const publishedSnap = await siteRef.collection('published_posts').limit(POSTS_MAX + 1).get()
  const posts = Object.fromEntries(postsSnap.docs.slice(0, POSTS_MAX).map(doc => [doc.id, doc.data() || {}]))
  const published = Object.fromEntries(publishedSnap.docs.slice(0, POSTS_MAX).map(doc => [doc.id, doc.data() || {}]))
  const cursor = startAfter ? String(startAfter) : null
  if (cursor && !posts[cursor] && !published[cursor])
    throw new HttpsError('invalid-argument', `startAfter "${cursor}" is not a post on this site.`)
  const selected = core.selectSitePosts({ posts, published, type: type || null, tag: tag || null, postTypeId: postTypeId || null, limit: count, startAfter: cursor })
  const blocks = await readLibraryBlocks(orgId, selected.postIds.map(postId => posts[postId]), 'These posts')
  return {
    siteId,
    siteName: String(site.name || ''),
    posts: selected.postIds.map(postId => core.describePost({ postId, post: posts[postId] || null, live: published[postId] || null, blocks })),
    matched: selected.matched,
    nextStartAfter: selected.nextStartAfter,
    postCount: Object.keys(posts).length,
    truncated: postsSnap.size > POSTS_MAX || publishedSnap.size > POSTS_MAX,
  }
}

// One post as its fields and body outline (buildPostOutline in
// helpers/cmsOperations.mjs): the draft, or its published snapshot, with
// the routes the site's post template pages give it. Reads only.
const gatherPostOutline = async ({ orgId, siteId, postId, source = 'draft', includeValues = true, includeSchema = false }) => {
  const core = await corePromise
  const from = source === 'published' ? 'published' : 'draft'
  const { siteRef, site } = await loadSite(orgId, siteId)
  const draftSnap = await siteRef.collection('posts').doc(postId).get()
  const liveSnap = await siteRef.collection('published_posts').doc(postId).get()
  const post = from === 'published' ? liveSnap : draftSnap
  if (!post.exists)
    throw new HttpsError('not-found', `${from === 'published' ? 'Published' : 'Draft'} post "${postId}" does not exist on site "${siteId}".`)
  const draft = draftSnap.exists ? (draftSnap.data() || {}) : null
  const live = liveSnap.exists ? (liveSnap.data() || {}) : null
  const data = post.data() || {}
  const blocks = await readLibraryBlocks(orgId, [draft, live], 'The post')
  // Post routes: the draft menus and pages, or the published ones.
  let menus = site.menus
  let routePages = await siteRef.collection('pages').where('post', '==', true).limit(READINESS_MAX_PAGES).get()
  if (from === 'published') {
    const settings = await orgRefOf(orgId).collection('published-site-settings').doc(siteId).get()
    menus = settings.exists ? settings.data()?.menus : null
    routePages = await siteRef.collection('published').where('post', '==', true).limit(READINESS_MAX_PAGES).get()
  }
  const pages = Object.fromEntries(routePages.docs.map(doc => [doc.id, doc.data() || {}]))
  // A custom entry's values keyed by the defining page's field paths, the
  // shape post.update fields.values takes back.
  let postValues = null
  if (data.postTypeId && includeValues !== false) {
    const definition = pages[data.postTypeId] || (await siteRef.collection(from === 'published' ? 'published' : 'pages').doc(data.postTypeId).get()).data()
    if (definition?.post === true) {
      const { buildPostTypeFields, getPostPath } = await import('./helpers/cmsPostTypes.mjs')
      postValues = Object.fromEntries(buildPostTypeFields(definition).map(field => [field.field, getPostPath(data, field.field) ?? null]))
    }
  }
  return {
    siteId,
    ...core.buildPostOutline({
      postValues,
      postId,
      post: data,
      source: from,
      status: core.postPublicationStatus(draft, live, blocks),
      paths: siteId === 'templates' ? [] : core.postRoutePaths(menus, data.postTypeId ? { [data.postTypeId]: pages[data.postTypeId] } : Object.fromEntries(Object.entries(pages).filter(([, page]) => !page.postType?.enabled)), data.name),
      blocks,
      includeValues: includeValues !== false,
      includeSchema: includeSchema === true,
    }),
  }
}

// For the agent endpoint (cmsAgentKeys.js); cms.js doesn't re-export these.
exports.authorizeOperation = authorizeOperation
exports.performCheck = performCheck
exports.performRun = performRun
exports.gatherSiteReadiness = gatherSiteReadiness
exports.gatherSitePages = gatherSitePages
exports.gatherPageOutline = gatherPageOutline
exports.gatherSitePosts = gatherSitePosts
exports.gatherPostOutline = gatherPostOutline
