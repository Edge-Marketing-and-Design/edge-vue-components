<script setup>
import DOMPurify from 'dompurify'
import { Loader2 } from 'lucide-vue-next'
import { renderEventFormMarkup } from '../../lib/cmsEventFormMarkup.mjs'

const props = defineProps({
  block: { type: Object, required: true },
  theme: { type: Object, default: null },
})

const html = ref('')
const loading = ref(true)
const failed = ref(false)

watch(() => props.block, async (block, _, onCleanup) => {
  let cancelled = false
  onCleanup(() => { cancelled = true })
  html.value = ''
  failed.value = false
  loading.value = true
  try {
    const rendered = await renderEventFormMarkup(block)
    if (!cancelled) {
      html.value = DOMPurify.sanitize(rendered, {
        FORBID_TAGS: ['iframe', 'object', 'embed', 'link', 'meta', 'base'],
        FORBID_ATTR: ['action', 'formaction', 'href', 'target', 'autofocus'],
      })
    }
  }
  catch {
    if (!cancelled)
      failed.value = true
  }
  finally {
    if (!cancelled)
      loading.value = false
  }
}, { immediate: true, deep: true })
</script>

<template>
  <p v-if="loading" class="flex items-center gap-2 px-4 py-5 text-sm text-muted-foreground" role="status">
    <Loader2 class="size-4 animate-spin" aria-hidden="true" /> Loading form preview…
  </p>
  <p v-else-if="failed || !html" class="px-4 py-5 text-sm text-muted-foreground" role="status">
    The form preview couldn’t be loaded.
  </p>
  <edge-cms-page-canvas v-else enabled fit="content" :theme="props.theme || {}">
    <div data-cms-content inert @submit.prevent v-html="html" />
  </edge-cms-page-canvas>
</template>
