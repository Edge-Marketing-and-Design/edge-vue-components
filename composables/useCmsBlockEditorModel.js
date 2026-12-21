const asRecord = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return {}
  return value
}

export const orderCmsBlockEditorMeta = ({
  meta,
  orderedFields,
  includeUnreferenced = false,
  shouldIgnore = () => false,
} = {}) => {
  const metaObj = asRecord(meta)
  const out = []
  const picked = new Set()

  const addField = (field) => {
    if (!field || picked.has(field) || !(field in metaObj) || shouldIgnore(metaObj[field]))
      return
    out.push({ field, meta: metaObj[field] })
    picked.add(field)
  }

  for (const field of Array.isArray(orderedFields) ? orderedFields : [])
    addField(field)

  if (includeUnreferenced) {
    for (const field of Object.keys(metaObj))
      addField(field)
  }

  return out
}

export const buildCmsBlockEditorDraftValues = ({
  schemaDefaults,
  legacyValues,
  blockValues,
  instanceValues,
} = {}) => ({
  ...asRecord(schemaDefaults),
  ...asRecord(legacyValues),
  ...asRecord(blockValues),
  ...asRecord(instanceValues),
})

// A custom post entry edits its page's prepared detail block, whose template is
// wrapped in the post loop with each field read as `post.<field>` (see
// preparePostTypePage). Undo that so fields order as in the block's template.
export const unwrapPreparedPostTemplate = (template) => {
  const text = String(template || '')
  const match = text.match(/^\{\{#for\s+([A-Za-z_$][\w$]*)\s+in\s+source\("cmsPost"\)\s*\}\}([\s\S]*)\{\{\/for\}\}$/)
  if (!match)
    return text
  const alias = new RegExp(`(^|[^\\w$.])${match[1]}\\.(?=[A-Za-z_$])`, 'g')
  return match[2].replace(/\{\{[^{}]*\}\}/g, token => token.replace(alias, '$1'))
}
