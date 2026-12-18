export const postSectionEntries = (posts, definition) => {
  const ids = new Set(Array.isArray(definition?.page?.postType?.legacyPostIds) ? definition.page.postType.legacyPostIds : [])
  if (!definition?.id)
    return []
  return Object.entries(posts || {}).flatMap(([docId, post]) => {
    if (!post || (post.postTypeId !== definition.id && (post.postTypeId || !ids.has(docId))))
      return []
    return [{ ...post, docId }]
  })
}
