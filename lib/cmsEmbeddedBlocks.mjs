const MAX_SNAPSHOT_BYTES = 128 * 1024
export const EMBEDDED_BLOCK_ATTRIBUTE = 'data-cms-block'
export const EMBEDDED_BLOCK_MARKER = 'data-cms-embedded-block'
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const clone = value => JSON.parse(JSON.stringify(value))
const bytes = value => new TextEncoder().encode(value).length
const escapeAttribute = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export const prepareEmbeddedBlock = (input) => {
  if (!object(input) || Number(input.templateVersion) !== 2)
    throw new Error('Choose a Template v2 block for this article.')
  if (input.synced || input.isOverrideBlock || Object.keys(input.dataSources || {}).length)
    throw new Error('Article embeds support static, non-synced blocks without data sources or Vue overrides.')
  const template = input.template || input.content
  if (typeof template !== 'string' || !template.trim())
    throw new Error('This block has no template.')
  if (/data-cms-embedded-block|#renderBlocks|\bsource\s*\(|<\s*(script|style|iframe|form|object|embed)\b|\son[a-z]+\s*=|(?:href|src)\s*=\s*["']\s*(?:javascript|vbscript|data):/i.test(template))
    throw new Error('Choose a static block without scripts, nested blocks, forms, or external players.')
  const values = { ...Object.fromEntries(Object.entries(input.schema || {}).map(([key, config]) => [key, config.value ?? ''])), ...(input.values || {}) }
  if (/data-cms-embedded-block/.test(JSON.stringify(values)))
    throw new Error('An embedded block cannot contain another embedded block.')
  const block = clone({ id: 'preview', blockId: input.blockId || input.docId || '', name: input.name || 'Article block', templateVersion: 2, content: template, template, schema: input.schema || {}, values, dataSources: {}, meta: {}, synced: false, isOverrideBlock: false })
  if (bytes(JSON.stringify(block)) > MAX_SNAPSHOT_BYTES)
    throw new Error('This block is too large to embed. Keep its content under 128 KB.')
  return block
}

export const encodeEmbeddedBlock = block => encodeURIComponent(JSON.stringify({ version: 1, block: prepareEmbeddedBlock(block) }))
export const decodeEmbeddedBlock = (encoded) => {
  try {
    if (typeof encoded !== 'string' || encoded.length > MAX_SNAPSHOT_BYTES * 9)
      throw new Error('Invalid snapshot')
    const snapshot = JSON.parse(decodeURIComponent(encoded))
    if (snapshot.version !== 1)
      throw new Error('Unknown version')
    return prepareEmbeddedBlock(snapshot.block)
  }
  catch {
    throw new Error('This embedded block cannot be edited because its saved snapshot is invalid. Its visible content has been preserved.')
  }
}

export const embeddedHtmlOptions = { FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math'], FORBID_ATTR: ['style', 'contenteditable'], ADD_ATTR: ['scope', 'tabindex'] }
export const serializeEmbeddedBlock = (block, html) => `<div ${EMBEDDED_BLOCK_MARKER}="1" ${EMBEDDED_BLOCK_ATTRIBUTE}="${escapeAttribute(encodeEmbeddedBlock(block))}">${html}</div>`
