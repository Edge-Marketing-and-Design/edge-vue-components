<script setup>
import { Archive, ArrowUpRight, CheckCircle2, FileText, MapPin, MessageSquare, Trash2 } from 'lucide-vue-next'
import { createSiteReviewDemo } from '../../lib/cmsSiteReviewDemo'
import { cmsReviewDiscussionRoute, reviewUuid } from '../../lib/cmsSiteReviewFrame'

const props = defineProps({
  orgId: { type: String, required: true },
  siteId: { type: String, required: true },
  siteName: { type: String, default: 'This site' },
  pageId: { type: String, default: '' },
  pages: { type: Object, default: null },
  published: Boolean,
  refreshVersion: { type: Number, default: 0 },
  blocks: { type: Array, default: () => [] },
})

const route = useRoute()
const NuxtLink = resolveComponent('NuxtLink')
const firebase = inject('edgeFirebase')
const demo = import.meta.dev && route.query.siteReviewDemo === '1'
const open = ref(false)
const view = ref('active')
const list = ref([])
const cursor = ref(null)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const confirmArchive = ref(false)
const purgePhrase = 'PURGE ALL COMMENTS'
const purgeDialog = ref(false)
const purgeConfirmation = ref('')
const purge = ref({ available: false })
const purgeBusy = ref(false)
const purgeError = ref('')
const pendingPurgeIntent = ref('')
const purgeIntentKey = () => `cms-site-review-purge-intent:${props.orgId}:${props.siteId}:${firebase.user?.uid}`
const savePurgeIntent = (id) => {
  pendingPurgeIntent.value = id
  if (id)
    sessionStorage.setItem(purgeIntentKey(), id)
  else
    sessionStorage.removeItem(purgeIntentKey())
}
let purgeTimer
let purgeRetries = 0
let reviewedInbox = 0
const canArchive = ref(false)
const replies = ref({})
const pageResults = ref({})
const pageOptions = computed(() => Object.entries(props.pages || {}).map(([id, page]) => ({ id, label: page.name || id })))
const selectedPageId = computed(() => props.pageId || pageOptions.value[0]?.id || '')
const sections = computed(() => props.pages
  ? pageOptions.value.map(page => ({ ...page, ...pageResults.value[page.id] })).filter(page => page.items?.length || page.error)
  : [{ id: props.pageId, items: list.value }])
let demoAccess
const canOpenDiscussion = note => view.value === 'active' && !demo && reviewUuid(note.id)
const feedbackCount = computed(() => sections.value.reduce((total, section) => total + (section.items?.length || 0), 0))

const blocksFor = pageId => props.pages ? (props.pages[pageId]?.content || []) : props.blocks
const blockLabel = (id, pageId) => {
  if (!id)
    return 'Page feedback'
  const match = blocksFor(pageId).find(block => (block.id || block.blockId || block.docId) === id)
  return match?.name || 'Pinned to page'
}

const access = async (action, extra = {}) => {
  const request = { orgId: props.orgId, siteId: props.siteId, pageId: selectedPageId.value, view: view.value, action, ...extra }
  if (demo) {
    demoAccess ||= createSiteReviewDemo(sessionStorage, `${props.orgId}:${props.siteId}`)
    const block = blocksFor(request.pageId)[0]
    return demoAccess({ ...request, blockId: block?.id || block?.blockId || block?.docId || '' })
  }
  if (import.meta.dev && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    const token = await firebase.auth.currentUser.getIdToken()
    const response = await fetch('http://127.0.0.1:3301/site-review', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, uid: firebase.user.uid }),
    })
    const result = await response.json()
    if (!response.ok)
      throw Object.assign(new Error('Review request failed'), { code: result.code })
    return result
  }
  const response = await firebase.runFunction('cmsSiteReview-access', { ...request, uid: firebase.user.uid })
  return response?.data ?? response
}

const loadSection = async (pageId, more = false) => {
  const previous = pageResults.value[pageId]
  try {
    const result = await access('comments', { pageId, ...(more ? { cursor: previous.cursor } : {}) })
    pageResults.value[pageId] = {
      items: more ? [...previous.items, ...result.comments] : result.comments,
      cursor: result.cursor,
      path: result.path || null,
    }
    canArchive.value ||= result.canArchive === true
  }
  catch (err) {
    // A site can contain pages the editor is not allowed to review.
    if (String(err?.code || '').split('/').pop() !== 'permission-denied')
      pageResults.value[pageId] = { ...previous, error: 'Feedback for this page could not be loaded.' }
  }
}

const load = async (more = false) => {
  busy.value = true
  error.value = ''
  try {
    if (props.pages) {
      pageResults.value = {}
      canArchive.value = false
      const ids = pageOptions.value.map(page => page.id)
      for (let i = 0; i < ids.length; i += 4)
        await Promise.all(ids.slice(i, i + 4).map(pageId => loadSection(pageId)))
      return
    }
    const result = await access('comments', more ? { cursor: cursor.value } : {})
    list.value = more ? [...list.value, ...result.comments] : result.comments
    cursor.value = result.cursor
    canArchive.value = result.canArchive === true
  }
  catch (err) {
    const code = String(err?.code || '').split('/').pop()
    error.value = code === 'permission-denied'
      ? 'You don’t have access to this page’s feedback.'
      : code === 'failed-precondition'
        ? 'Publish this page before opening Site Review.'
        : 'Review service not connected or unavailable. This does not mean there are no comments.'
  }
  finally {
    busy.value = false
  }
}

const selectView = async (next) => {
  view.value = next
  list.value = []
  cursor.value = null
  replies.value = {}
  confirmArchive.value = false
  await load()
}

const loadReplies = async (noteId, pageId, more = false) => {
  replies.value[noteId] ||= { items: [], open: false, busy: false }
  const state = replies.value[noteId]
  if (!more && state.open) {
    state.open = false
    return
  }
  state.open = true
  state.busy = true
  state.error = ''
  try {
    const result = await access('replies', { noteId, pageId, ...(more ? { cursor: state.cursor } : {}) })
    state.items = more ? [...state.items, ...result.replies] : result.replies
    state.cursor = result.cursor
  }
  catch {
    state.error = 'Could not load replies. Close and reopen the discussion to retry.'
  }
  finally {
    state.busy = false
  }
}

const nextSection = async (pageId) => {
  busy.value = true
  try {
    await loadSection(pageId, true)
  }
  finally {
    busy.value = false
  }
}

const archive = async () => {
  if (!canArchive.value || !confirmArchive.value || busy.value)
    return
  busy.value = true
  error.value = ''
  notice.value = ''
  confirmArchive.value = false
  try {
    const result = await access('archive')
    notice.value = `Archived ${result.archivedCount} site thread(s). History was kept.`
    await selectView('active')
  }
  catch {
    error.value = 'Could not confirm the archive. Refresh before trying again.'
  }
  finally {
    busy.value = false
  }
}

const loadPurge = async (version = reviewedInbox) => {
  if (!props.pages || (!props.published && !demo))
    return
  try {
    const state = await access('purge-status')
    if (open.value && version === reviewedInbox) {
      purge.value = state
      if (state.intentId && state.intentId === pendingPurgeIntent.value)
        savePurgeIntent('')
    }
  }
  catch {
    if (open.value && version === reviewedInbox)
      purge.value = { available: false }
  }
}

const runPurge = async (mode) => {
  if (purgeBusy.value || !purge.value.available || purge.value.ready === false)
    return
  const start = mode !== 'resume'
  if ((mode === 'start' && (purgeConfirmation.value !== purgePhrase || pendingPurgeIntent.value))
    || (mode === 'retry-start' && !reviewUuid(pendingPurgeIntent.value))
    || (start && purge.value.status === 'pending')
    || (!start && (purge.value.status !== 'pending' || !purge.value.canResume)))
    return
  clearTimeout(purgeTimer)
  if (start)
    purgeRetries = 0
  const version = reviewedInbox
  if (mode === 'start')
    savePurgeIntent(crypto.randomUUID())
  const data = start
    ? { confirmation: purgePhrase, intentId: pendingPurgeIntent.value }
    : { requestId: purge.value.requestId }
  const refreshLists = start || purgeRetries === 0
  purgeError.value = ''
  purgeBusy.value = true
  purgeDialog.value = false
  purgeConfirmation.value = ''
  try {
    const result = await access(start ? 'purge-start' : 'purge-resume', data)
    if (start)
      savePurgeIntent('')
    if (!open.value || version !== reviewedInbox)
      return
    purge.value = result
    if (result.status === 'completed') {
      const { threads, replies, attachments } = result.counts
      notice.value = `Purge complete. Deleted ${threads} discussions, ${replies} replies, and ${attachments} attachments.`
    }
    if (refreshLists || result.status === 'completed')
      await selectView(view.value)
    if (open.value && version === reviewedInbox && result.status === 'pending' && result.canResume && purgeRetries < 10) {
      purgeRetries++
      purgeTimer = setTimeout(() => runPurge('resume'), Math.max(1, result.retryAfterSeconds || 0) * 1000)
    }
  }
  catch (err) {
    if (start && String(err?.code || '').split('/').pop() === 'already-exists')
      savePurgeIntent('')
    if (open.value && version === reviewedInbox) {
      await loadPurge(version)
      if (open.value && version === reviewedInbox)
        purgeError.value = 'Could not verify the purge. Resume the existing request or reopen Site Review to check its status.'
    }
  }
  finally {
    purgeBusy.value = false
  }
}

const openPurgeDialog = () => {
  purgeConfirmation.value = ''
  purgeError.value = ''
  purgeDialog.value = true
  return loadPurge()
}

watch(open, async (value) => {
  const version = ++reviewedInbox
  clearTimeout(purgeTimer)
  if (!value)
    return
  purgeError.value = ''
  purge.value = { available: false }
  pendingPurgeIntent.value = sessionStorage.getItem(purgeIntentKey()) || ''
  await Promise.all([
    loadPurge(version),
    (selectedPageId.value && (props.published || demo) && !busy.value) ? selectView('active') : undefined,
  ])
})
onBeforeUnmount(() => {
  reviewedInbox++
  clearTimeout(purgeTimer)
})
watch(() => props.refreshVersion, async () => {
  if (open.value && selectedPageId.value)
    await selectView(view.value)
})

const openReview = () => {
  open.value = true
}
defineExpose({ openReview })
</script>

<template>
  <Sheet v-model:open="open">
    <SheetTrigger v-if="!pages" as-child>
      <edge-shad-button type="button" variant="outline" class="h-6 px-2 text-xs">
        Site Review
      </edge-shad-button>
    </SheetTrigger>
    <SheetContent class="w-full overflow-y-auto" :class="pages ? 'sm:max-w-4xl' : 'sm:max-w-xl'">
      <SheetHeader class="border-b pb-5">
        <SheetTitle class="flex items-center gap-2 text-xl">
          <MessageSquare class="h-5 w-5" aria-hidden="true" />
          Site Review
        </SheetTitle>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <SheetDescription>
            {{ pages ? 'Feedback across published pages. Open a discussion to see it in context.' : 'Open a discussion to see exactly where it was left.' }}
          </SheetDescription>
          <edge-shad-button
            v-if="purge.available && purge.status !== 'pending' && !pendingPurgeIntent"
            type="button"
            variant="ghost"
            size="sm"
            class="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
            :disabled="purgeBusy || busy"
            @click="openPurgeDialog"
          >
            <Trash2 class="h-4 w-4" aria-hidden="true" />
            Purge all comments
          </edge-shad-button>
        </div>
      </SheetHeader>
      <edge-shad-dialog v-model="purgeDialog">
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Purge all comments for {{ siteName }}?</DialogTitle>
            <DialogDescription>
              This permanently deletes every active and archived discussion, reply, and attachment for this site. It cannot be undone.
              <span v-if="demo">Only sample feedback will be affected.</span>
            </DialogDescription>
          </DialogHeader>
          <p v-if="purge.ready === false" role="status" class="rounded-md border bg-muted/40 p-3 text-sm">
            The renderer isn’t accepting the archive credential for purge yet. No feedback can be deleted from this dialog until it does.
          </p>
          <div class="space-y-2">
            <label :for="`review-purge-confirmation-${siteId}`" class="text-sm font-medium">
              Type {{ purgePhrase }} to confirm
            </label>
            <Input :id="`review-purge-confirmation-${siteId}`" v-model="purgeConfirmation" autocomplete="off" />
          </div>
          <DialogFooter>
            <edge-shad-button type="button" variant="outline" @click="purgeDialog = false">
              Cancel
            </edge-shad-button>
            <edge-shad-button type="button" variant="destructive" :disabled="purgeConfirmation !== purgePhrase || purgeBusy || !purge.available || purge.ready === false" @click="runPurge('start')">
              Permanently delete feedback
            </edge-shad-button>
          </DialogFooter>
        </DialogContent>
      </edge-shad-dialog>
      <div v-if="purgeBusy || purge.status === 'pending' || purgeError || (purge.available && pendingPurgeIntent)" class="mt-4 rounded-lg border bg-muted/40 p-4 text-sm">
        <p v-if="purgeError" role="alert">
          {{ purgeError }}
        </p>
        <p v-else-if="purgeBusy" role="status">
          Checking purge progress…
        </p>
        <p v-else-if="purge.status === 'pending'" role="status">
          {{ purge.canResume ? 'Purge cleanup is pending.' : 'A purge is pending. Only the administrator who started it can resume it.' }}
        </p>
        <p v-else role="status">
          A confirmed purge has not been acknowledged yet.
        </p>
        <edge-shad-button v-if="purge.status === 'pending' && purge.canResume" type="button" size="sm" variant="outline" class="mt-2" :disabled="purgeBusy || purge.ready === false" @click="runPurge('resume')">
          Resume purge
        </edge-shad-button>
        <edge-shad-button v-if="purge.available && purge.status !== 'pending' && pendingPurgeIntent" type="button" size="sm" variant="outline" class="mt-2" :disabled="purgeBusy || purge.ready === false" @click="runPurge('retry-start')">
          Retry confirmed purge
        </edge-shad-button>
      </div>
      <p v-if="demo" class="mt-4 text-sm text-amber-700">
        Dev sample feedback. Nothing here changes the live preview.
      </p>
      <p v-if="!selectedPageId || (!published && !demo)" class="mt-4 text-sm">
        Publish this page to start collecting review feedback.
      </p>
      <div v-else class="mt-4 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="inline-flex gap-1 rounded-lg border bg-muted/40 p-1" role="group" aria-label="Feedback status">
            <edge-shad-button v-for="tab in ['active', 'archived']" :key="tab" type="button" size="sm" :variant="view === tab ? 'secondary' : 'ghost'" :aria-pressed="view === tab" :disabled="busy" @click="selectView(tab)">
              {{ tab === 'active' ? 'Active' : 'Archived' }}
            </edge-shad-button>
          </div>
          <edge-shad-button v-if="pages && canArchive && view === 'active' && feedbackCount && !confirmArchive" type="button" size="sm" variant="ghost" :disabled="busy" @click="confirmArchive = true">
            <Archive class="h-4 w-4" aria-hidden="true" />
            Archive all active feedback
          </edge-shad-button>
        </div>
        <div v-if="confirmArchive" class="space-y-2 rounded-lg border bg-muted/40 p-4 text-sm">
          <p>This archives active feedback across the entire site, not just this page. Comments, replies and attachments are kept.</p>
          <div class="flex gap-2">
            <edge-shad-button type="button" :disabled="busy" @click="archive">
              Archive site feedback
            </edge-shad-button>
            <edge-shad-button type="button" variant="outline" @click="confirmArchive = false">
              Cancel
            </edge-shad-button>
          </div>
        </div>
        <p v-if="notice" role="status" class="text-sm">
          {{ notice }}
        </p>
        <div v-if="error" role="alert" class="space-y-2 text-sm">
          <p>{{ error }}</p>
          <edge-shad-button type="button" variant="outline" :disabled="busy" @click="load()">
            Refresh feedback
          </edge-shad-button>
        </div>
        <p v-else-if="busy" role="status" class="text-sm">
          Loading feedback…
        </p>
        <p v-else-if="!sections.some(section => section.items?.length || section.error)" class="text-sm">
          No {{ view }} feedback {{ pages ? 'across the published pages' : 'on this page' }}.
        </p>
        <section v-for="section in sections" :key="section.id" class="overflow-hidden rounded-lg border">
          <header v-if="pages" class="flex items-center justify-between gap-2 border-b bg-muted/50 px-4 py-2.5">
            <h3 class="flex items-center gap-2 text-sm font-semibold">
              <FileText class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              {{ section.label }}
            </h3>
            <span v-if="section.items?.length" class="text-xs text-muted-foreground">{{ section.items.length }}{{ section.cursor ? '+' : '' }} {{ section.items.length === 1 && !section.cursor ? 'discussion' : 'discussions' }}</span>
          </header>
          <p v-if="section.error" role="alert" class="px-4 py-3 text-sm">
            {{ section.error }}
          </p>
          <div class="divide-y">
            <article v-for="note in section.items" :key="note.id" class="bg-background text-sm">
              <component
                :is="canOpenDiscussion(note) ? NuxtLink : 'div'"
                :to="canOpenDiscussion(note) ? cmsReviewDiscussionRoute(siteId, section.id, note.id) : undefined"
                class="block space-y-2 px-4 py-3"
                :class="{ 'group transition-colors hover:bg-muted/60 focus-visible:bg-muted/60': canOpenDiscussion(note) }"
                @click="canOpenDiscussion(note) && (open = false)"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold">{{ note.author || 'Reviewer' }}</span>
                  <time v-if="note.createdAt" :datetime="note.createdAt" class="text-xs text-muted-foreground">{{ note.createdAt.slice(0, 10) }}</time>
                  <span v-if="note.resolvedAt || note.resolved" class="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100">
                    <CheckCircle2 class="h-3 w-3" aria-hidden="true" /> Resolved
                  </span>
                  <span v-if="canOpenDiscussion(note)" class="ml-auto inline-flex items-center gap-1 text-xs font-medium group-hover:underline">
                    Open discussion <ArrowUpRight class="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </div>
                <p class="whitespace-pre-wrap break-words">
                  {{ note.body || 'Image attachment' }}
                </p>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span class="inline-flex items-center gap-1"><MapPin class="h-3 w-3" aria-hidden="true" />{{ blockLabel(note.blockId, section.id) }}</span>
                  <span class="inline-flex items-center gap-1"><MessageSquare class="h-3 w-3" aria-hidden="true" />{{ note.replyCount || 0 }} {{ note.replyCount === 1 ? 'reply' : 'replies' }}</span>
                  <span v-if="note.attachmentCount">{{ note.attachmentCount }} {{ note.attachmentCount === 1 ? 'attachment' : 'attachments' }}</span>
                </div>
              </component>
              <edge-shad-button v-if="!canOpenDiscussion(note) && note.replyCount" type="button" variant="ghost" size="sm" class="mb-2 ml-3" :aria-expanded="Boolean(replies[note.id]?.open)" :disabled="busy || replies[note.id]?.busy" @click="loadReplies(note.id, section.id)">
                {{ replies[note.id]?.open ? 'Hide replies' : `Show replies (${note.replyCount})` }}
              </edge-shad-button>
              <div v-if="replies[note.id]?.open" class="mx-4 mb-4 space-y-2 border-l pl-3">
                <p v-if="replies[note.id].busy" role="status">
                  Loading replies…
                </p>
                <p v-if="replies[note.id].error" role="alert">
                  {{ replies[note.id].error }}
                </p>
                <div v-for="reply in replies[note.id].items" :key="reply.id">
                  <p class="font-medium">
                    {{ reply.author || 'Reviewer' }}
                  </p>
                  <p class="whitespace-pre-wrap break-words">
                    {{ reply.body }}
                  </p>
                  <p v-if="reply.attachmentCount">
                    {{ reply.attachmentCount }} attachment(s)
                  </p>
                </div>
                <edge-shad-button v-if="replies[note.id].cursor" type="button" variant="outline" :disabled="busy || replies[note.id].busy" @click="loadReplies(note.id, section.id, true)">
                  More replies
                </edge-shad-button>
              </div>
            </article>
          </div>
          <edge-shad-button v-if="pages && section.cursor" type="button" variant="ghost" size="sm" class="m-2" :disabled="busy" @click="nextSection(section.id)">
            More on {{ section.label }}
          </edge-shad-button>
        </section>
        <edge-shad-button v-if="cursor" type="button" variant="outline" :disabled="busy" @click="load(true)">
          More feedback
        </edge-shad-button>
      </div>
    </SheetContent>
  </Sheet>
</template>
