<script setup>
import { CreditCard, ListChecks, Loader2 } from 'lucide-vue-next'
import { eventFormPreviewSelection, eventRegistrationDefaults } from '../../lib/cmsEventRegistration.mjs'

const props = defineProps({
  modelValue: { type: Object, default: null },
  legacyUrl: { type: String, default: '' },
  site: { type: String, required: true },
  disabled: { type: Boolean, default: false },
  registrationBlocks: { type: Array, default: () => [] },
  publishedRegistrationBlocks: { type: Array, default: () => [] },
  registrationTheme: { type: Object, default: null },
})
const emit = defineEmits(['update:modelValue', 'update:legacyUrl'])
const edgeFirebase = inject('edgeFirebase')
const modes = [
  { id: 'none', label: 'No registration' },
  { id: 'external', label: 'External registration link' },
  { id: 'free', label: 'Free registration' },
  { id: 'paid', label: 'Paid registration' },
]
const config = computed(() => eventRegistrationDefaults(props.modelValue, props.legacyUrl))
const hasForm = computed(() => ['free', 'paid'].includes(config.value.mode))
const preview = computed(() => eventFormPreviewSelection(props.registrationBlocks, props.publishedRegistrationBlocks))
const org = computed(() => edgeGlobal.edgeState.currentOrganization)
const catalog = reactive({ connections: [], prices: [], loading: false, error: '' })
const switchMode = (mode) => {
  emit('update:modelValue', { ...config.value, mode })
  emit('update:legacyUrl', mode === 'external' ? config.value.url : '')
}
const change = (patch) => {
  emit('update:modelValue', { ...config.value, ...patch })
  if ('url' in patch)
    emit('update:legacyUrl', patch.url)
}
const connectionItems = computed(() => catalog.connections.map(row => ({
  id: row.id,
  label: `${row.label} · ${row.mode === 'live' ? 'Live' : 'Test'}${row.isDefault ? ' · Default' : ''}`,
})))
const priceItems = computed(() => {
  if (!config.value.priceId || catalog.prices.some(row => row.id === config.value.priceId))
    return catalog.prices
  return [{ id: config.value.priceId, label: 'Previously selected price', unavailable: true }, ...catalog.prices]
})

const refreshPrices = async () => {
  const request = { orgId: org.value, siteId: props.site, connectionId: config.value.connectionId, uid: edgeFirebase.user.uid }
  const current = () => org.value === request.orgId && props.site === request.siteId && config.value.connectionId === request.connectionId && config.value.mode === 'paid'
  if (!current() || !request.orgId || !request.siteId)
    return
  catalog.loading = true
  catalog.prices = []
  catalog.error = ''
  try {
    const { data } = await edgeFirebase.runFunction('cms-getEventRegistrationStripeOptions', request)
    if (!current())
      return
    catalog.connections = data.connections || []
    catalog.prices = data.prices || []
    catalog.error = data.priceError || ''
    if (!config.value.connectionId && !props.disabled) {
      const suggested = catalog.connections.find(row => row.isDefault)
      if (suggested)
        change({ connectionId: suggested.id })
    }
  }
  catch (error) {
    if (current())
      catalog.error = error?.message || 'Could not load the Stripe catalog.'
  }
  finally {
    if (current())
      catalog.loading = false
  }
}
watch([org, () => props.site, () => config.value.mode, () => config.value.connectionId], refreshPrices, { immediate: true })
</script>

<template>
  <div class="space-y-4 py-1">
    <edge-shad-select :model-value="config.mode" :items="modes" item-title="label" item-value="id" label="Registration method" :disabled="disabled" @update:model-value="switchMode" />
    <p v-if="config.mode === 'none'" class="text-sm text-muted-foreground">
      This event is listed without a registration form.
    </p>
    <edge-shad-input v-else-if="config.mode === 'external'" :model-value="config.url" name="event-registration-url" type="url" label="External registration URL" placeholder="https://…" :disabled="disabled" @update:model-value="value => change({ url: value })" />
    <template v-if="hasForm">
      <div class="overflow-hidden rounded-xl border bg-card">
        <div class="flex flex-wrap items-center justify-between gap-2 bg-muted/20 px-4 py-3" :class="{ 'border-b': preview.block }">
          <h3 class="flex items-center gap-2 text-sm font-semibold">
            <ListChecks class="size-4" aria-hidden="true" /> Registration form preview
          </h3>
          <span v-if="preview.block" class="text-xs text-muted-foreground">Read-only</span>
        </div>
        <edge-cms-event-registration-preview v-if="preview.block" :block="preview.block" :theme="props.registrationTheme" />
        <div v-if="preview.problem || preview.unpublished" class="space-y-1 px-4 py-3 text-sm" :class="{ 'border-t': preview.block }">
          <p v-if="preview.problem" role="status" class="text-amber-800 dark:text-amber-300">{{ preview.problem }}</p>
          <p v-else-if="preview.unpublished" class="text-muted-foreground">This preview includes unpublished detail layout changes.</p>
          <p v-if="!preview.count && config.fields.length" class="text-xs text-muted-foreground">
            This event can still use its previously saved registration fields.
          </p>
        </div>
      </div>
      <div v-if="config.mode === 'paid'" class="space-y-3 rounded-xl border bg-card p-4">
        <h3 class="flex items-center gap-2 text-sm font-semibold">
          <CreditCard class="size-4" aria-hidden="true" /> Payment
        </h3>
        <div class="grid gap-3 sm:grid-cols-2">
          <edge-shad-select :model-value="config.connectionId" :items="connectionItems" item-title="label" item-value="id" label="Stripe account" placeholder="Choose an account" :disabled="disabled || (catalog.loading && !connectionItems.length)" @update:model-value="value => change({ connectionId: value, priceId: '' })" />
          <edge-shad-select :model-value="config.priceId" :items="priceItems" item-title="label" item-value="id" label="One-time price" placeholder="Choose a price" :disabled="disabled || !config.connectionId || catalog.loading" @update:model-value="value => change({ priceId: value })" />
        </div>
        <p v-if="catalog.loading" class="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Loader2 class="size-4 animate-spin" /> Loading Stripe options…
        </p>
        <p v-else-if="catalog.error" class="text-xs text-destructive" role="alert">
          {{ catalog.error }}
        </p>
        <p v-else-if="!connectionItems.length" class="text-xs text-muted-foreground">
          Add a Stripe account under Organization Settings → Integrations → Payments.
        </p>
        <p v-else-if="config.connectionId && !catalog.prices.length" class="text-xs text-muted-foreground">
          No active one-time prices were found. Create one in Stripe and reopen this tab.
        </p>
        <p class="text-xs text-muted-foreground">
          Registration appears in the inbox only after Stripe confirms payment. No membership or account access is granted.
        </p>
      </div>
    </template>
  </div>
</template>
