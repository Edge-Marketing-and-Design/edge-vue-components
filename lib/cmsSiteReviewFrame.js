export const SITE_REVIEW_CHANNEL = 'edge:site-review:v1'
export const reviewUuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

export function cmsReviewDiscussionRoute(siteId, pageId, noteId) {
  if (![siteId, pageId].every(id => typeof id === 'string' && /^[\w-]{1,160}$/.test(id)) || !reviewUuid(noteId))
    return null
  return { path: `/app/dashboard/sites/${siteId}/${pageId}`, query: { reviewNote: noteId } }
}

const normalizedPath = (value) => {
  if (typeof value !== 'string' || !/^\/(?!\/)/.test(value) || /[?#\\]/.test(value))
    return null
  try {
    return value.split('/').map(segment => encodeURIComponent(decodeURIComponent(segment))).join('/').replace(/\/+$/, '') || '/'
  }
  catch {
    return null
  }
}

export function validateReviewFrameMessage(event, { source, origin, siteKey, path, frameId, pageId }) {
  const data = event.data
  if (!source || event.source !== source || event.origin !== origin || data?.channel !== SITE_REVIEW_CHANNEL
    || data.siteKey !== siteKey || !reviewUuid(data.frameId) || !normalizedPath(path) || normalizedPath(data.path) !== normalizedPath(path))
    return null
  if (data.type === 'ready')
    return data
  if (data.frameId !== frameId)
    return null
  // Navigation in the renderer is fire-and-forget; its destination still
  // needs to be resolved and authorized against the Hub's published menus.
  if (data.type === 'navigate' && normalizedPath(data.destination) && (data.noteId == null || reviewUuid(data.noteId)))
    return data
  if (data.pageId !== pageId || !reviewUuid(data.requestId))
    return null
  const cursorOk = data.cursor == null || (typeof data.cursor === 'string' && data.cursor.length <= 128)
  const targetOk = reviewUuid(data.noteId) && (data.notePageId === undefined || (typeof data.notePageId === 'string' && /^(?:[\w-]{1,160})?$/.test(data.notePageId)))
    && (data.notePath === undefined || normalizedPath(data.notePath))
  if ((data.type === 'load-replies' && targetOk && cursorOk) || (data.type === 'load-notes' && cursorOk) || data.type === 'join-live')
    return data
  if (data.type === 'resolve' && targetOk && typeof data.resolved === 'boolean')
    return data
  if (['create-note', 'send-reply'].includes(data.type) && typeof data.body === 'string' && data.body.length <= 4000
    && Array.isArray(data.files) && data.files.length <= 5
    && (data.type === 'create-note' ? normalizedPath(data.draft?.path) : targetOk))
    return data
  if (data.type === 'archive' && ((data.scope === 'discussion' && targetOk) || (data.scope === 'site' && data.noteId === undefined && data.notePageId === undefined)))
    return data
  return null
}

export function createReviewFrameFixture(pageId, path, savedAnchor) {
  let notes = [{
    id: 'e1f0a366-2d1a-4be2-9bac-fabc5dca9aa2',
    path,
    author: 'Internal reviewer (test)',
    body: 'Can we make the main call to action easier to spot?',
    createdAt: '2026-12-09T20:00:00.000Z',
    replyCount: 0,
    resolvedAt: null,
    resolvedBy: null,
    anchor: { ...(savedAnchor || { block: '', selector: 'h1', tag: 'h1', text: '', href: '', src: '', x: 0.5, y: 0.1, width: 1280, height: 800 }), page: pageId },
  }]
  return (action, { noteId, resolved } = {}) => {
    if (action === 'comments' || action === 'site-comments')
      return { comments: notes, cursor: null, canListSite: true, canArchive: true, canArchiveThread: true, canResolve: true }
    if (action === 'archive') {
      const archivedCount = notes.length
      notes = []
      return { archivedCount }
    }
    const note = notes.find(row => row.id === noteId)
    if (!note)
      throw new Error('Test discussion not found.')
    if (action === 'replies')
      return { replies: [], cursor: null }
    if (action === 'resolve') {
      note.resolvedAt = resolved ? new Date().toISOString() : null
      note.resolvedBy = resolved ? 'Hub reviewer (test)' : null
      return { resolvedAt: note.resolvedAt, resolvedBy: note.resolvedBy }
    }
    if (action === 'archive-thread') {
      notes = notes.filter(row => row.id !== noteId)
      return { archivedCount: 1 }
    }
    throw new Error('Test review action not supported.')
  }
}
