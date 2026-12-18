import { POST_BLURB_MAX } from './cmsOperations.js'

export const postEntryDetailsIssues = (post, posts = []) => {
  const issues = {}
  const name = String(post?.name || '').trim().toLowerCase()
  if (!String(post?.title || '').trim())
    issues.title = 'Enter a title.'
  if (!name)
    issues.name = 'Enter a URL slug.'
  else if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(name))
    issues.name = 'Use letters, numbers, dashes or underscores for the URL slug.'
  else if (posts.some(entry => entry.docId !== post.docId && entry.name === name))
    issues.name = 'That URL slug is already used by another post in this site.'
  if (String(post?.blurb || '').length > POST_BLURB_MAX)
    issues.blurb = `Preview text must be at most ${POST_BLURB_MAX} characters.`
  return issues
}
