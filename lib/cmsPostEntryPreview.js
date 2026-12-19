// Editor-only preview of a post's detail blocks. Like a page block's preview, an
// empty field uses its default and otherwise stays empty, so a section the block
// shows only when a field is set stays hidden. Never saved to the post or its page.
import { buildPostTypeFields, getPostPath, setPostPath } from './cmsPostTypes.js'
import { normalizeCmsPostStructure } from './cmsPostStructure.js'

const clone = value => JSON.parse(JSON.stringify(value))
export const buildPostEntryPreviewBlock = (page, blockId, post) => {
  const original = (page?.postContent || []).find(block => block.id === blockId)
  if (!original)
    return null
  const block = clone(original)
  const values = clone(post || {})
  for (const field of buildPostTypeFields(page)) {
    const current = getPostPath(values, field.field)
    const empty = current === undefined || current === null || current === '' || (Array.isArray(current) && !current.length)
    if (empty && field.default !== undefined && field.default !== null)
      setPostPath(values, field.field, clone(field.default))
  }
  block.values = { ...block.values }
  for (const [alias, source] of Object.entries(block.dataSources || {})) {
    if (source?.path === 'posts') {
      block.dataSources[alias] = { value: [values] }
      block.values[alias] = [values]
      if (block.meta)
        delete block.meta[alias]
    }
  }
  return block
}
export const postEntryPreviewRows = (page) => {
  let next = 0
  const blocks = (page?.postContent || []).filter(block => page?.postType?.enabled !== true || block.useForCustomPost === true)
  return normalizeCmsPostStructure({ structure: page?.postStructure, contentIds: blocks.map(block => block.id), createId: () => `entry-preview-${next++}` })
    .filter(row => row.columns.some(column => column.blocks.length))
}
