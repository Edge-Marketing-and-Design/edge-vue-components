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

// The detail binder can generate a cmsPost loop, or a template can declare its
// own slug-scoped posts source. Resolve both forms before sorting the fields.
export const unwrapPreparedPostTemplate = (template, dataSources = {}, fields = []) => {
  const raw = String(template || '')
  const text = raw.trim()
  const match = text.match(/^\{\{#for\s+([A-Za-z_$][\w$]*)\s+in\s+source\(\s*(["'])([^"']+)\2\s*\)\s*\}\}([\s\S]*)\{\{\/for\}\}$/)
  if (!match)
    return raw
  const source = dataSources?.[match[3]]
  const scopedPost = source?.type === 'collection' && source.path === 'posts' && source.queryItems?.name === '{routeLastSegment}'
  if (match[3] !== 'cmsPost' && !scopedPost)
    return raw

  const [, alias, , , body] = match
  const fieldSet = new Set(fields)
  let nestedScopes = 0
  const tokens = /\{\{\{\s*[#/][\s\S]*?\}\}\}\}?|\{\{[^{}]*\}\}/g
  const references = /(^|[^\w$.])([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g
  return body.replace(tokens, (token) => {
    if (/^\{\{\{?\s*#(?:for|array|subarray)\b/.test(token)) {
      nestedScopes++
      return token
    }
    if (/^\{\{\{?\s*\/(?:for|array|subarray)\b/.test(token)) {
      nestedScopes--
      return token
    }
    if (nestedScopes)
      return token
    return token.replace(references, (ref, prefix, root, field) => {
      // 'item' is the innermost loop record. Only resolve authored inputs.
      if (root === alias || (root === 'item' && (fieldSet.has(field) || fieldSet.has(field.split('.')[0]))))
        return prefix + field
      return ref
    })
  })
}
