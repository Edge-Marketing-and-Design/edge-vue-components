<script setup>
import { ref } from 'vue'
import { cmsRowLayouts } from '../../lib/cmsRowLayouts'

defineProps({ selected: { type: String, default: '' } })
const emit = defineEmits(['select'])
const open = ref(false)

function choose(layout) {
  emit('select', layout)
  open.value = false
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <edge-shad-button type="button" variant="outline" size="sm">
        Add Row
      </edge-shad-button>
    </PopoverTrigger>
    <PopoverContent class="w-[min(360px,calc(100vw-2rem))]">
      <div class="grid grid-cols-2 gap-2">
        <button
          v-for="layout in cmsRowLayouts"
          :key="layout.id"
          type="button"
          class="w-full rounded-md border bg-background p-2 text-left transition hover:border-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          :class="{ 'border-primary ring-1 ring-primary/40': selected === layout.id }"
          @click="choose(layout)"
        >
          <div class="mb-1 text-xs font-medium">{{ layout.label }}</div>
          <div class="grid h-8 grid-cols-6 gap-0.5" aria-hidden="true">
            <div
              v-for="(span, index) in layout.spans"
              :key="index"
              class="rounded-sm bg-muted-foreground/20"
              :style="{ gridColumn: `span ${span} / span ${span}` }"
            />
          </div>
        </button>
      </div>
    </PopoverContent>
  </Popover>
</template>
