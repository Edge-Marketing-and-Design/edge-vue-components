<script setup>
import DOMPurify from 'dompurify'
import { renderTemplateAsync } from '@edgedev/template-engine'
import { decodeEmbeddedBlock, embeddedHtmlOptions, prepareEmbeddedBlock } from '../../lib/cmsEmbeddedBlocks.mjs'

const props = defineProps({ payload: { type: String, default: '' }, site: { type: String, default: '' }, theme: { type: Object, default: null } })
const emit = defineEmits(['save', 'cancel'])
const block = ref(null)
const error = ref('')
const saving = ref(false)
const editorAdapter = computed(() => ({
  schema: block.value?.schema || {},
  values: block.value?.values || {},
  preview: values => ({ ...block.value, values }),
}))
const selectBlock = (value) => {
  try {
    block.value = prepareEmbeddedBlock(value)
    error.value = ''
  }
  catch (err) {
    error.value = err.message
  }
}
if (props.payload) {
  try {
    block.value = decodeEmbeddedBlock(props.payload)
  }
  catch (err) {
    error.value = err.message
  }
}
const save = async () => {
  if (saving.value || !block.value)
    return
  saving.value = true
  error.value = ''
  try {
    const snapshot = prepareEmbeddedBlock(block.value)
    const html = await renderTemplateAsync(snapshot.template, snapshot.values, {}, { templateVersion: 2, schema: snapshot.schema })
    emit('save', { block: snapshot, html: DOMPurify.sanitize(html, embeddedHtmlOptions) })
  }
  catch (err) {
    error.value = err.message
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <DialogHeader>
    <DialogTitle>{{ block ? `Edit ${block.name}` : 'Insert CMS block' }}</DialogTitle>
    <DialogDescription>Edit this article's copy of the block. Changes stay in the article until you save the post.</DialogDescription>
  </DialogHeader>
  <div class="min-h-0 flex-1 space-y-4 overflow-y-auto py-4">
    <p v-if="error" role="alert" class="text-sm text-destructive">
      {{ error }}
    </p>
    <template v-if="!block && !props.payload">
      <p class="text-sm text-muted-foreground">
        Choose a static content block. Tables keep their editable rows, headings and notes.
      </p>
      <edge-cms-block-picker :site-id="site" :theme="theme" :allowed-types="['Post']" @pick="selectBlock" />
    </template>
    <edge-cms-block
      v-if="block"
      v-model="block"
      block-id="preview"
      :site-id="site"
      :theme="theme"
      :edit-mode="false"
      :preview-block="block"
      :content-editor-adapter="editorAdapter"
      :allow-preview-content-edit="true"
      :allow-delete="false"
      :allow-protection-editor="false"
      :allow-richtext-image-tools="true"
    >
      <template #preview-edit-control="{ openEditor }">
        <edge-shad-button type="button" variant="outline" class="mb-3" @click="openEditor">
          Edit block fields
        </edge-shad-button>
      </template>
    </edge-cms-block>
  </div>
  <DialogFooter>
    <edge-shad-button type="button" variant="outline" :disabled="saving" @click="emit('cancel')">
      Cancel
    </edge-shad-button>
    <edge-shad-button type="button" :disabled="!block || saving" @click="save">
      {{ saving ? 'Saving block…' : 'Apply to article' }}
    </edge-shad-button>
  </DialogFooter>
</template>
