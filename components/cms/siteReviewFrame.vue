<script setup>
import { buildCmsSitePreviewUrl } from '../../lib/cmsPublishedSitePreview'
import { SITE_REVIEW_CHANNEL, createReviewFrameFixture, validateReviewFrameMessage } from '../../lib/cmsSiteReviewFrame'

const props = defineProps({
  orgId: { type: String, required: true },
  siteId: { type: String, required: true },
  pageId: { type: String, required: true },
  path: { type: String, required: true },
  selectedNoteId: { type: String, default: undefined },
  reviewing: Boolean,
})
const emit = defineEmits(['archived'])
const firebase = inject('edgeFirebase')
const config = useRuntimeConfig()
const route = useRoute()
const demo = import.meta.dev && route.query.siteReviewDemo === '1'
const source = ref('')
const frame = ref(null)
const status = ref('')
const ready = ref(false)
let origin = ''
let frameId = ''
let timer
let run = 0
const preview = { pageId: props.pageId, path: props.path }
let selectedId
let capabilities = {}
let fixture
let knownNotes = new Set()
let pending = new Set()

const send = (type, data = {}) => {
  if (frameId && origin)
    frame.value?.contentWindow?.postMessage({ channel: SITE_REVIEW_CHANNEL, type, frameId, ...data }, origin)
}

const accessRenderer = async (action, extra = {}) => {
  const uid = firebase.user?.uid
  if (!uid)
    throw new Error('Sign in to Site Review.')
  const request = { uid, orgId: props.orgId, siteId: props.siteId, pageId: preview.pageId, action, view: 'active' }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined)
      request[key] = value
  }
  if (import.meta.dev && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    const token = await firebase.auth.currentUser.getIdToken()
    const result = await fetch('http://127.0.0.1:3301/site-review', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(12000),
    })
    if (!result.ok)
      throw new Error('Review service unavailable.')
    return result.json()
  }
  const result = await firebase.runFunction('cmsSiteReview-access', request)
  return result?.data ?? result
}

const access = (action, extra) => demo ? fixture(action, extra) : accessRenderer(action, extra)

const serializeImages = async (files) => {
  if (files.some(file => !(file instanceof File) || file.size > 5 * 1024 * 1024)
    || files.reduce((size, file) => size + file.size, 0) > 20 * 1024 * 1024)
    throw new Error('Review images are too large.')
  return Promise.all(files.map(file => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ type: file.type, base64: String(reader.result).split(',')[1] })
    reader.onerror = reject
    reader.readAsDataURL(file)
  })))
}

const openPreview = () => {
  const url = buildCmsSitePreviewUrl(config.public.cmsFrontendUrl, props.siteId, props.orgId, { route: preview.path })
  if (!url) {
    status.value = 'Published preview is not configured.'
    return
  }
  const next = new URL(url)
  origin = next.origin
  next.searchParams.set('reviewParent', window.location.origin)
  frameId = ''
  ready.value = false
  source.value = next.href
  clearTimeout(timer)
  timer = setTimeout(() => {
    status.value = 'The renderer did not connect to Site Review.'
  }, 12000)
}

const refresh = async () => {
  const revision = ++run
  capabilities = {}
  knownNotes = new Set()
  if (!props.reviewing || !firebase.user?.uid) {
    send('clear')
    status.value = props.reviewing ? 'Sign in to view review feedback.' : ''
    return
  }
  status.value = 'Loading review feedback…'
  const notes = []
  const cursors = new Set()
  let cursor
  try {
    if (demo && !fixture) {
      // Use a saved element identity, but never copy real text or send demo writes.
      const existing = await accessRenderer('comments').catch(() => null)
      if (revision !== run)
        return
      fixture = createReviewFrameFixture(preview.pageId, preview.path, existing?.comments?.find(note => note.anchor)?.anchor)
    }
    do {
      const result = await access('comments', cursor ? { cursor } : {})
      if (revision !== run)
        return
      capabilities = {
        siteList: result.canListSite === true,
        live: result.canJoinLive === true,
        canArchive: result.canArchive === true && result.canArchiveThread === true,
        canResolve: result.canResolve === true,
        canComment: result.canPost === true,
        canReply: result.canPost === true,
      }
      notes.push(...result.comments.filter(note => note.anchor).slice(0, 1000 - notes.length))
      cursor = result.cursor
      if (cursor && cursors.has(cursor))
        throw new Error('Invalid review pagination.')
      cursors.add(cursor)
    } while (!capabilities.siteList && cursor && cursors.size < 20 && notes.length < 1000)
    knownNotes = new Set(notes.map(note => note.id))
    const reviewerName = firebase.auth.currentUser?.displayName?.trim().slice(0, 100) || 'Hub reviewer'
    send('state', { pageId: preview.pageId, notes, ...capabilities, reviewerName, selectedId: selectedId ?? (preview.pageId === props.pageId ? props.selectedNoteId : undefined) })
    selectedId = undefined
    status.value = (cursor && !capabilities.siteList) ? 'More feedback is available in the Site Review inbox.' : ''
  }
  catch {
    if (revision !== run)
      return
    capabilities = {}
    send('clear')
    status.value = 'Could not load feedback. The published page is still available.'
  }
}

const receive = async (event) => {
  const data = validateReviewFrameMessage(event, {
    source: frame.value?.contentWindow,
    origin,
    siteKey: `sites:${props.orgId}:${props.siteId}`,
    path: preview.path,
    frameId,
    pageId: preview.pageId,
  })
  if (!data)
    return
  if (data.type === 'ready') {
    clearTimeout(timer)
    frameId = data.frameId
    ready.value = true
    pending = new Set()
    return refresh()
  }
  if (!props.reviewing || !firebase.user?.uid || pending.has(data.requestId) || pending.size >= 8)
    return
  const revision = run
  if (data.type === 'navigate') {
    if (!capabilities.siteList || fixture)
      return
    try {
      const result = await access('navigate', { destination: data.destination })
      if (revision !== run || preview.pageId === result.pageId)
        return
      send('clear')
      run++
      Object.assign(preview, result)
      selectedId = data.noteId
      openPreview()
    }
    catch {
      if (revision === run)
        status.value = 'That published page is not available.'
    }
    return
  }
  const requests = pending
  requests.add(data.requestId)
  const [action, responseType] = {
    'load-replies': ['replies', 'replies'],
    'load-notes': ['site-comments', 'notes'],
    'join-live': ['live', 'live-ticket'],
    'resolve': ['resolve', 'resolve-result'],
    'create-note': ['create-note', 'note-created'],
    'send-reply': ['send-reply', 'reply-created'],
    'archive': [data.scope === 'site' ? 'archive' : 'archive-thread', 'archive-result'],
  }[data.type]
  try {
    if ((data.type === 'load-replies' && !capabilities.siteList && !knownNotes.has(data.noteId))
      || (data.type === 'load-notes' && !capabilities.siteList)
      || (data.type === 'join-live' && !capabilities.live)
      || (data.type === 'archive' && !capabilities.canArchive)
      || (data.type === 'create-note' && !capabilities.canComment)
      || (data.type === 'send-reply' && !capabilities.canReply)
      || (data.type === 'resolve' && !capabilities.canResolve))
      throw new Error('Review action is not available.')
    const files = data.files ? await serializeImages(data.files) : undefined
    if (run !== revision)
      return
    const result = await access(action, {
      noteId: data.noteId,
      notePageId: data.notePageId || undefined,
      notePath: data.notePath,
      cursor: data.cursor,
      resolved: data.resolved,
      draft: data.draft,
      body: data.body,
      files,
    })
    if (revision !== run)
      return
    const payload = data.type === 'load-notes' ? { notes: result.comments, cursor: result.cursor } : result
    send(responseType, { requestId: data.requestId, ...payload })
    if (data.type === 'archive' || data.type === 'resolve') {
      emit('archived')
      if (!capabilities.siteList)
        await refresh()
    }
  }
  catch {
    if (revision === run)
      send(responseType, { requestId: data.requestId, error: true })
  }
  finally {
    requests.delete(data.requestId)
  }
}

onMounted(() => {
  window.addEventListener('message', receive)
  openPreview()
})

watch(() => [props.reviewing, props.selectedNoteId, firebase.user?.uid], async () => {
  if (props.reviewing && props.selectedNoteId && preview.pageId !== props.pageId) {
    send('clear')
    run++
    Object.assign(preview, { pageId: props.pageId, path: props.path })
    openPreview()
    return
  }
  if (ready.value)
    await refresh()
})

onBeforeUnmount(() => {
  send('clear')
  run++
  clearTimeout(timer)
  window.removeEventListener('message', receive)
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-background">
    <div v-if="demo && reviewing" class="shrink-0 border-b px-3 py-1 text-xs">
      Sample feedback — changes do not affect the live site.
    </div>
    <div v-if="status" class="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-xs" role="status">
      {{ status }}
      <edge-shad-button v-if="ready && reviewing" type="button" variant="ghost" size="sm" @click="refresh">
        Refresh feedback
      </edge-shad-button>
    </div>
    <iframe
      v-if="source"
      ref="frame"
      :src="source"
      :title="reviewing ? 'Published page with Site Review' : 'Published page preview'"
      class="min-h-0 w-full flex-1 border-0"
      referrerpolicy="no-referrer"
    />
  </div>
</template>
