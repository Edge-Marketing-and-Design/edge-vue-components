<script setup>
const props = defineProps({
  modelValue: { type: Object, required: true },
  registration: { type: Object, default: null },
  site: { type: String, required: true },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'update:registration'])
</script>

<template>
  <Tabs default-value="details" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <div class="shrink-0 border-b bg-background px-5 py-2 sm:px-6">
      <TabsList class="grid w-full max-w-xs grid-cols-2">
        <TabsTrigger value="details">
          Details
        </TabsTrigger>
        <TabsTrigger value="registration">
          Registration
        </TabsTrigger>
      </TabsList>
    </div>
    <TabsContent value="details" class="mt-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
      <edge-cms-post-event-fields :model-value="props.modelValue" :disabled="props.disabled" @update:model-value="emit('update:modelValue', $event)" />
    </TabsContent>
    <TabsContent value="registration" class="mt-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
      <edge-cms-event-registration-fields
        :model-value="props.registration" :legacy-url="props.modelValue.registrationUrl" :site="props.site" :disabled="props.disabled"
        @update:model-value="emit('update:registration', $event)"
        @update:legacy-url="emit('update:modelValue', { ...props.modelValue, registrationUrl: $event })"
      />
    </TabsContent>
  </Tabs>
</template>
