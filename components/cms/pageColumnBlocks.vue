<script setup>
import draggable from 'vuedraggable'

defineProps({
  group: { type: String, required: true },
  disabled: Boolean,
})
const blocks = defineModel({ type: Array, required: true })
const blockKey = id => id
</script>

<template>
  <draggable
    v-model="blocks"
    :group="{ name: group, pull: true, put: true }"
    :disabled="disabled"
    :item-key="blockKey"
    handle=".block-drag-handle"
    ghost-class="block-ghost"
    chosen-class="block-dragging"
    drag-class="block-dragging"
  >
    <template #item="item">
      <div>
        <slot v-bind="item" />
      </div>
    </template>
  </draggable>
</template>
