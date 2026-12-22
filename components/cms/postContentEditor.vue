<script setup>
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from 'lucide-vue-next'
import { computed, reactive, ref } from 'vue'
import { blockHasPostContent } from '../../lib/cmsPostTypes'
import { filterCmsPostContentToStructure, normalizeCmsPostStructure, removeCmsPostBlockReferences } from '../../lib/cmsPostStructure'
import { createCmsLayoutColumns } from '../../lib/cmsRowLayouts'

const props = defineProps({
  label: { type: String, required: true },
  modelValue: { type: [Object, String], default: null },
  site: { type: String, required: true },
  theme: { type: Object, default: null },
})
const emit = defineEmits(['apply', 'cancel'])
const createId = () => edgeGlobal.generateShortId()
const dragGroup = createId()
const content = edgeGlobal.dupObject(props.modelValue?.content || [])
const layout = reactive({
  content,
  structure: normalizeCmsPostStructure({
    structure: edgeGlobal.dupObject(props.modelValue?.structure || []),
    contentIds: content.map(block => block.id),
    createId,
  }),
})
const error = ref('')
const blockIndexes = computed(() => new Map(layout.content.map((block, index) => [block.id, index])))

function addRow(option, index = layout.structure.length) {
  layout.structure.splice(index, 0, {
    id: createId(),
    width: 'full',
    gap: '4',
    verticalAlign: 'start',
    background: 'transparent',
    mobileStack: 'normal',
    columns: createCmsLayoutColumns(option.spans, createId).map((column, mobileOrder) => ({ ...column, mobileOrder })),
  })
}

function moveRow(index, offset) {
  const [row] = layout.structure.splice(index, 1)
  layout.structure.splice(index + offset, 0, row)
}

function addBlock(column, block) {
  if (blockHasPostContent(block)) {
    error.value = 'Choose a block without a Post Content field.'
    return
  }
  error.value = ''
  const id = createId()
  layout.content.push({ ...edgeGlobal.dupObject(block), id, synced: false })
  column.blocks.push(id)
}

function removeBlock(id) {
  removeCmsPostBlockReferences(layout.structure, id)
  layout.content = filterCmsPostContentToStructure(layout.content, layout.structure)
}

function removeRow(index) {
  layout.structure.splice(index, 1)
  layout.content = filterCmsPostContentToStructure(layout.content, layout.structure)
}

function apply() {
  const structure = layout.structure.filter(row => row.columns.some(column => column.blocks.length))
  emit('apply', edgeGlobal.dupObject({ content: layout.content, structure }))
}
</script>

<template>
  <DialogContent class="inset-0 left-0 top-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:rounded-none">
    <DialogHeader class="shrink-0 border-b px-5 py-4 pr-12 text-left sm:px-6 sm:pr-12">
      <DialogTitle>{{ label }}</DialogTitle>
      <DialogDescription>Choose a layout for each row and drag blocks between columns. Apply changes here, then save the post.</DialogDescription>
    </DialogHeader>
    <div class="min-h-0 flex-1 overflow-y-auto bg-muted/30">
      <div class="mx-auto max-w-screen-xl space-y-4 px-3 py-5 sm:px-6">
        <edge-button-divider>
          <edge-cms-page-row-layout-picker @select="option => addRow(option, 0)" />
        </edge-button-divider>
        <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
        <p v-if="!layout.structure.length" class="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          This article has no content blocks. Add a row to get started.
        </p>
        <template v-for="(row, rowIndex) in layout.structure" :key="row.id">
          <section class="space-y-3 rounded-lg border bg-background p-3">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-sm font-medium">Row {{ rowIndex + 1 }}</h3>
              <div class="flex items-center gap-1">
                <edge-shad-button type="button" variant="ghost" size="icon" aria-label="Move row up" :disabled="rowIndex === 0" @click="moveRow(rowIndex, -1)">
                  <ArrowUp class="size-4" />
                </edge-shad-button>
                <edge-shad-button type="button" variant="ghost" size="icon" aria-label="Move row down" :disabled="rowIndex === layout.structure.length - 1" @click="moveRow(rowIndex, 1)">
                  <ArrowDown class="size-4" />
                </edge-shad-button>
                <edge-shad-button type="button" variant="ghost" size="icon" aria-label="Remove row and its blocks" class="text-destructive" @click="removeRow(rowIndex)">
                  <Trash2 class="size-4" />
                </edge-shad-button>
              </div>
            </div>
            <div class="grid gap-3 md:flex">
              <div
                v-for="(column, columnIndex) in row.columns"
                :key="column.id"
                :style="{ flexGrow: column.span || 1 }"
                class="min-w-0 flex-1 space-y-2 rounded-md border border-dashed bg-muted/20 p-2"
              >
                <div class="px-1 text-xs font-medium text-muted-foreground">Column {{ columnIndex + 1 }}</div>
                <edge-cms-page-column-blocks v-model="column.blocks" :group="dragGroup" class="min-h-12 space-y-2">
                  <template #default="{ element: id, index }">
                    <div v-if="blockIndexes.has(id)" class="rounded-md border">
                      <div class="flex items-center justify-between gap-2 border-b px-2">
                        <span class="flex min-w-0 items-center gap-2 text-sm">
                          <GripVertical class="block-drag-handle size-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden="true" />
                          <span class="truncate">{{ layout.content[blockIndexes.get(id)].name || 'Block' }}</span>
                        </span>
                        <div class="flex shrink-0">
                          <edge-shad-button type="button" variant="ghost" size="icon" aria-label="Move block up" :disabled="index === 0" @click="column.blocks.splice(index - 1, 2, id, column.blocks[index - 1])">
                            <ArrowUp class="size-4" />
                          </edge-shad-button>
                          <edge-shad-button type="button" variant="ghost" size="icon" aria-label="Move block down" :disabled="index === column.blocks.length - 1" @click="column.blocks.splice(index, 2, column.blocks[index + 1], id)">
                            <ArrowDown class="size-4" />
                          </edge-shad-button>
                        </div>
                      </div>
                      <edge-cms-block
                        v-model="layout.content[blockIndexes.get(id)]"
                        :site-id="site"
                        :theme="theme"
                        :block-id="id"
                        :edit-mode="true"
                        :override-clicks-in-edit-mode="true"
                        :contain-fixed="true"
                        :allow-protection-editor="false"
                        :allow-richtext-image-tools="true"
                        :allow-richtext-article-tools="true"
                        @delete="removeBlock(id)"
                      />
                    </div>
                  </template>
                </edge-cms-page-column-blocks>
                <edge-button-divider>
                  <edge-cms-block-picker :site-id="site" :theme="theme" :allowed-types="['Post']" @pick="block => addBlock(column, block)" />
                </edge-button-divider>
              </div>
            </div>
          </section>
          <edge-button-divider v-if="rowIndex < layout.structure.length - 1">
            <edge-cms-page-row-layout-picker @select="option => addRow(option, rowIndex + 1)" />
          </edge-button-divider>
        </template>
        <edge-button-divider v-if="layout.structure.length">
          <edge-cms-page-row-layout-picker @select="option => addRow(option)" />
        </edge-button-divider>
      </div>
    </div>
    <DialogFooter class="shrink-0 border-t bg-background px-5 py-4 sm:px-6">
      <edge-shad-button type="button" variant="outline" @click="emit('cancel')">Cancel</edge-shad-button>
      <edge-shad-button type="button" @click="apply">Apply to post</edge-shad-button>
    </DialogFooter>
  </DialogContent>
</template>
