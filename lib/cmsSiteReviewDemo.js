const sample = (pageId, blockId) => ({
  id: `dev-${pageId}`,
  pageId,
  blockId,
  author: 'Internal reviewer (sample)',
  body: 'Can we make the main call to action easier to spot?',
  createdAt: '2026-12-09T20:00:00.000Z',
  replyCount: 1,
  attachmentCount: 0,
  archived: false,
})

export function createSiteReviewDemo(storage, siteKey) {
  const key = `cms-site-review-demo:v1:${siteKey}`
  const persist = (next) => {
    storage.setItem(key, JSON.stringify(next))
  }
  return ({ action, pageId, blockId, view, noteId, confirmation, intentId, requestId }) => {
    let saved = JSON.parse(storage.getItem(key) || '{"archived":false,"rows":[]}')
    if (action === 'purge-status')
      return { available: true, status: 'idle', ...saved.purge }
    if (action === 'purge-start') {
      if (confirmation !== 'PURGE ALL COMMENTS')
        throw new Error('The purge confirmation does not match.')
      if (saved.purge?.status === 'pending' || saved.purge?.requestId === intentId)
        return saved.purge
      const counts = { threads: saved.rows.length, replies: saved.rows.reduce((total, row) => total + row.replyCount, 0), attachments: 0 }
      const purge = { available: true, status: 'pending', canResume: true, requestId: intentId, retryAfterSeconds: 2, counts }
      persist({ archived: true, rows: [], purge })
      return purge
    }
    if (action === 'purge-resume') {
      if (!saved.purge || saved.purge.requestId !== requestId)
        throw new Error('Sample purge not found.')
      const purge = { ...saved.purge, status: 'completed', completedAt: new Date().toISOString() }
      persist({ ...saved, purge })
      return purge
    }
    if (action === 'archive') {
      const archivedCount = saved.rows.filter(row => !row.archived).length
      persist({ ...saved, archived: true, rows: saved.rows.map(row => ({ ...row, archived: true })) })
      return { archivedCount }
    }
    if (['resolve', 'reopen', 'archive-thread'].includes(action)) {
      if (!saved.rows.some(row => row.id === noteId && row.pageId === pageId && !row.archived))
        throw new Error('That discussion is not available.')
      persist({
        ...saved,
        rows: saved.rows.map(row => row.id !== noteId
          ? row
          : {
              ...row,
              ...(action === 'archive-thread' ? { archived: true } : { resolved: action === 'resolve' }),
            }),
      })
      return { updated: true }
    }
    if (action === 'comments' && !saved.archived && !saved.rows.some(row => row.pageId === pageId)) {
      saved = { ...saved, rows: [...saved.rows, sample(pageId, blockId)] }
      persist(saved)
    }
    const comments = saved.rows.filter(row => row.pageId === pageId && row.archived === (view === 'archived'))
    if (action === 'replies') {
      if (!comments.some(row => row.id === noteId))
        throw new Error('That discussion is not available.')
      return { replies: [{ id: 'dev-reply', author: 'Editor (sample)', body: 'I’ll take a look at this in the draft.' }], cursor: null }
    }
    return { comments, cursor: null, canArchive: true, canModerate: true }
  }
}
