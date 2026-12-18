<script setup>
import { useId } from 'vue'

const props = defineProps({
  post: { type: Object, required: true },
  site: { type: String, required: true },
  detailsOpen: { type: Boolean, default: false },
  eventOpen: { type: Boolean, default: false },
  isEvent: { type: Boolean, default: false },
  postTypes: { type: Array, default: () => [] },
  typeLabel: { type: String, default: '' },
  tagOptions: { type: Array, default: null },
  disabled: { type: Boolean, default: false },
  startingEntry: { type: Boolean, default: false },
  issues: { type: Object, default: () => ({}) },
  registrationBlocks: { type: Array, default: () => [] },
  publishedRegistrationBlocks: { type: Array, default: () => [] },
  registrationTheme: { type: Object, default: null },
})
const emit = defineEmits(['update:detailsOpen', 'update:eventOpen', 'patch', 'addTag', 'addEvent', 'continue'])
const titleErrorId = useId()
const slugErrorId = useId()
const showSlugError = computed(() => !!props.issues.name && (!props.startingEntry || !props.issues.title || !!props.post.name))

const preventAccidentalClose = (event) => {
  if (props.startingEntry)
    event.preventDefault()
}

const openEvent = async () => {
  emit('update:detailsOpen', false)
  await nextTick()
  emit('update:eventOpen', true)
}
</script>

<template>
  <Dialog :open="props.detailsOpen" @update:open="emit('update:detailsOpen', $event)">
    <DialogContent class="flex max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-4xl flex-col gap-0 overflow-hidden rounded-xl p-0" @interact-outside="preventAccidentalClose">
      <DialogHeader class="shrink-0 border-b px-5 py-4 pr-12 text-left sm:px-6 sm:pr-12">
        <DialogTitle>{{ props.startingEntry ? (props.isEvent ? 'New event' : 'New post') : 'Post details' }}</DialogTitle>
        <DialogDescription>{{ props.startingEntry ? 'Start with a title. You can add the preview text now or come back to it later.' : 'Update how the post is named, listed, and shared.' }}</DialogDescription>
      </DialogHeader>
      <div class="min-h-0 overflow-y-auto overscroll-contain p-5 sm:p-6">
        <div class="grid items-start gap-5 md:grid-cols-[minmax(0,1fr)_minmax(15rem,1fr)]">
          <div class="space-y-4">
            <div>
              <edge-shad-input :model-value="props.post.title" name="title" label="Title (required)" :disabled="props.disabled" :input-attrs="{ 'aria-label': 'Title', 'aria-required': true, 'aria-invalid': !!props.issues.title, 'aria-errormessage': props.issues.title ? titleErrorId : undefined }" @update:model-value="emit('patch', { title: $event })" />
              <p v-if="props.issues.title" :id="titleErrorId" role="alert" class="mt-1 text-sm text-destructive">{{ props.issues.title }}</p>
            </div>
            <div>
              <edge-shad-input :model-value="props.post.name" name="name" label="URL slug" :description="props.startingEntry ? 'Generated from the title. You can edit it if needed.' : undefined" :disabled="props.disabled" :input-attrs="{ 'aria-label': 'URL slug', 'aria-required': true, 'aria-invalid': showSlugError, 'aria-errormessage': showSlugError ? slugErrorId : undefined }" @update:model-value="emit('patch', { name: $event })" />
              <p v-if="showSlugError" :id="slugErrorId" role="alert" class="mt-1 text-sm text-destructive">{{ props.issues.name }}</p>
            </div>
            <div>
              <edge-shad-textarea :model-value="props.post.blurb" name="blurb" label="Preview text (optional)" :rows="4" :disabled="props.disabled" @update:model-value="emit('patch', { blurb: $event })" />
              <p v-if="props.issues.blurb" role="alert" class="mt-1 text-sm text-destructive">{{ props.issues.blurb }}</p>
            </div>
            <edge-shad-select-tags
              v-if="props.tagOptions"
              :model-value="props.post.tags" name="tags" label="Tags" placeholder="Add a tag" :items="props.tagOptions" :disabled="props.disabled" allow-additions
              @update:model-value="emit('patch', { tags: $event })"
              @add="emit('addTag', $event)"
            />
            <edge-shad-tags v-else :model-value="props.post.tags" name="tags" label="Tags" :disabled="props.disabled" @update:model-value="emit('patch', { tags: $event })" />
          </div>
          <div class="space-y-4">
            <edge-shad-select
              v-if="props.postTypes.length" :model-value="props.post.type" :items="props.postTypes" item-title="label" item-value="value"
              name="type" label="Post type" :disabled="props.disabled" @update:model-value="emit('patch', { type: $event })"
            />
            <div v-else-if="props.typeLabel">
              <div class="text-sm font-medium">
                Post type
              </div>
              <div class="mt-1 flex items-center justify-between gap-2 rounded-md border bg-muted/35 px-3 py-2 text-sm">
                <span class="min-w-0 truncate">{{ props.typeLabel }}</span>
                <span class="shrink-0 text-xs text-muted-foreground">Set by the collection</span>
              </div>
            </div>
            <slot name="extra" />
            <div class="rounded-lg border bg-muted/20 p-3">
              <edge-cms-block-input :model-value="props.post.featuredImage" field="featuredImage" type="image" label="Featured image" :site="props.site" :disabled="props.disabled" @update:model-value="emit('patch', { featuredImage: $event })" />
            </div>
          </div>
        </div>
      </div>
      <DialogFooter class="shrink-0 gap-2 border-t bg-background px-5 py-3 sm:justify-between sm:px-6">
        <edge-shad-button v-if="props.startingEntry" type="button" variant="outline" @click="emit('update:detailsOpen', false)">
          Cancel
        </edge-shad-button>
        <edge-shad-button v-else-if="props.isEvent" type="button" variant="outline" @click="openEvent">
          Event details
        </edge-shad-button>
        <edge-shad-button type="button" class="sm:ml-auto" :disabled="props.disabled" @click="props.startingEntry ? emit('continue') : emit('update:detailsOpen', false)">
          {{ props.startingEntry ? 'Continue to editor' : 'Done' }}
        </edge-shad-button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog :open="props.eventOpen" @update:open="emit('update:eventOpen', $event)">
    <DialogContent class="flex h-[min(87dvh,52rem)] w-[calc(100%-1.5rem)] max-w-4xl flex-col gap-0 overflow-hidden rounded-xl p-0">
      <DialogHeader class="shrink-0 border-b px-5 py-4 pr-12 text-left sm:px-6 sm:pr-12">
        <DialogTitle>Event details</DialogTitle>
        <DialogDescription>Manage the event schedule, location, and registration. Save the post to keep your changes.</DialogDescription>
      </DialogHeader>
      <edge-cms-post-event-settings
        v-if="props.post.event"
        :model-value="props.post.event" :registration="props.post.eventRegistration" :site="props.site" :disabled="props.disabled"
        :registration-blocks="props.registrationBlocks" :published-registration-blocks="props.publishedRegistrationBlocks" :registration-theme="props.registrationTheme"
        @update:model-value="emit('patch', { event: $event })"
        @update:registration="emit('patch', { eventRegistration: $event })"
      />
      <div v-else class="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 sm:p-6">
        <p class="text-sm text-muted-foreground">
          This entry predates event support. Add event details to set its dates and location.
        </p>
        <edge-shad-button type="button" :disabled="props.disabled" @click="emit('addEvent')">
          Add event details
        </edge-shad-button>
      </div>
      <DialogFooter class="shrink-0 border-t bg-background px-5 py-3 sm:px-6">
        <edge-shad-button type="button" @click="emit('update:eventOpen', false)">
          Done
        </edge-shad-button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
