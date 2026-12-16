export const INBOX_ACTIONS = ['Contact Form', 'Event Registration']

const text = value => typeof value === 'string' ? value.trim() : ''
const readableSegment = (value) => {
  if (!/^[a-z\d_-]+$/.test(value))
    return value
  return value.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase())
}
export const friendlyInboxLabel = (value) => {
  const label = text(value)
  if (!label)
    return ''
  return label.split('/').map(part => readableSegment(part.trim())).filter(Boolean).join(' / ')
}
const pathOf = (value) => {
  const raw = text(value)
  if (!raw)
    return ''
  try {
    return new URL(raw, 'https://inbox.invalid').pathname.replace(/\/+$/, '') || '/'
  }
  catch {
    return ''
  }
}
const pathLabel = (path) => {
  if (path === '/')
    return 'Home'
  let label = path.replace(/^\//, '')
  try {
    label = decodeURIComponent(label)
  }
  catch {}
  return friendlyInboxLabel(label).replace(/(^|\/ )([a-z])/g, (_all, prefix, letter) => prefix + letter.toUpperCase())
}

export const inboxSource = (item, pages = {}, posts = {}) => {
  const data = item?.data || {}
  if (item?.action === 'Event Registration' && text(data.eventPostId)) {
    const postId = text(data.eventPostId)
    return { key: `event:${postId}`, kind: 'event', label: text(posts[postId]?.title) || text(data.eventTitle) || 'Event registration' }
  }
  const pageId = text(data.pageId)
  const blockId = text(data.blockId)
  const path = pathOf(data.url || data.path)
  const name = text(data.formSource?.name)
  const formKey = text(data.formSource?.key)
  const page = pages[pageId]
  const pageLabel = friendlyInboxLabel(page?.title || data.pageName || page?.name) || pathLabel(path)
  const block = page?.content?.find?.(item => item?.id === blockId || item?.blockId === blockId)
  const blockLabel = friendlyInboxLabel(block?.label || block?.name)
  if (pageId || path) {
    return {
      key: JSON.stringify([pageId ? 'page' : 'path', pageId || path, blockId, formKey]),
      kind: 'form',
      label: name || pageLabel || 'Form submissions',
      pageLabel,
      blockLabel,
    }
  }
  return { key: 'unknown-form', kind: 'form', label: 'Unknown form' }
}

export const selectInboxFolder = (folders, selected) => folders.find(folder => folder.key === selected)
  || folders.find(folder => folder.kind === 'form' && folder.key !== 'unknown-form')
  || folders.find(folder => folder.kind === 'event')
  || folders[0]
  || null

const fieldKey = value => text(value).toLowerCase().replace(/[^a-z0-9]/g, '')
const fieldPreview = (value) => {
  if (typeof value === 'string')
    return value.trim().replace(/\s+/g, ' ')
  if (Array.isArray(value))
    return value.map(fieldPreview).filter(Boolean).join(', ')
  if (typeof value === 'boolean')
    return value ? 'Yes' : 'No'
  return typeof value === 'number' ? String(value) : ''
}

export const summarizeInboxSubmission = (entries, fallback = 'Unknown sender') => {
  const fields = (entries || []).map((entry) => {
    const label = text(entry.label) || text(entry.key)
    return { label, keys: [fieldKey(entry.key), fieldKey(label)], value: fieldPreview(entry.value) }
  }).filter(field => field.label && field.value)
  const find = keys => fields.find(field => field.keys.some(key => keys.includes(key)))
  const first = find(['firstname', 'givenname', 'fname', 'first'])
  const last = find(['lastname', 'familyname', 'surname', 'lname', 'last'])
  const full = find(['fullname', 'name', 'yourname', 'contactname', 'attendeename', 'applicantname'])
  const email = find(['email', 'emailaddress', 'youremail', 'contactemail'])
  const company = find(['company', 'companyname', 'organization', 'businessname'])
  const combined = [first?.value, last?.value].filter(Boolean).join(' ')
  const sender = full?.value || combined || email?.value || company?.value || fallback
  const usedFields = new Set([first, last, full])
  const usedValues = new Set([sender])
  const common = [email, company, find(['phone', 'phonenumber', 'mobile', 'telephone']), find(['subject', 'message', 'comments', 'notes', 'questions'])]
  const reserved = new Set(['pagename', 'url', 'path', 'payment', 'formsource', 'timestamp', 'userid', 'recipientuserid', 'uuid'])
  const preview = []
  for (const field of [...common, ...fields]) {
    if (!field || usedFields.has(field) || usedValues.has(field.value) || field.keys.some(key => reserved.has(key)))
      continue
    usedFields.add(field)
    usedValues.add(field.value)
    preview.push({ label: field.label, value: field.value.slice(0, 180) })
    if (preview.length >= 3)
      break
  }
  return { sender, preview }
}

export const groupInbox = (items, pages, posts) => {
  const groups = new Map()
  for (const item of items) {
    if (!INBOX_ACTIONS.includes(item?.action))
      continue
    const source = inboxSource(item, pages, posts)
    const current = groups.get(source.key) || { ...source, total: 0, unread: 0 }
    current.total += 1
    current.unread += item.readAt ? 0 : 1
    groups.set(source.key, current)
  }
  const buckets = [...groups.values()]
  const duplicates = new Map()
  for (const group of buckets) {
    const key = JSON.stringify([group.kind, group.label])
    const peers = duplicates.get(key) || []
    peers.push(group)
    duplicates.set(key, peers)
  }
  for (const peers of duplicates.values()) {
    if (peers.length < 2)
      continue
    peers.sort((a, b) => a.key.localeCompare(b.key))
    const seen = new Map()
    for (const group of peers) {
      const label = group.blockLabel ? `${group.label} · ${group.blockLabel}` : group.label
      const count = (seen.get(label) || 0) + 1
      seen.set(label, count)
      group.label = count > 1 ? `${label} (${count})` : label
    }
  }
  return buckets.sort((a, b) => a.label.localeCompare(b.label))
}
