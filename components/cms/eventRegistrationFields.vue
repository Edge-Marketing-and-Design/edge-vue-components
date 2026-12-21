<script setup>
import { GripVertical, ListChecks, Loader2, Pencil, Plus, Ticket, Trash2 } from 'lucide-vue-next'
import { EVENT_REGISTRATION_FIELD_TYPES, EVENT_TICKET_CURRENCIES, eventRegistrationDefaults, eventRegistrationProblem, registrationFieldProblem, registrationStarterFields, registrationTierProblem, ticketAmountMinor } from '../../lib/cmsEventRegistration.mjs'

const props = defineProps({
  modelValue: { type: Object, default: null },
  legacyUrl: { type: String, default: '' },
  site: { type: String, required: true },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'update:legacyUrl'])
const edgeFirebase = inject('edgeFirebase')
const modes = [
  { id: 'none', label: 'No registration' },
  { id: 'external', label: 'External registration link' },
  { id: 'free', label: 'Free registration' },
  { id: 'paid', label: 'Paid registration' },
]
const pricingModes = [
  { id: 'single', label: 'Single price' },
  { id: 'tiered', label: 'Tiered pricing' },
]
const fieldScopes = [
  { id: 'order', label: 'Per order' },
  { id: 'attendee', label: 'Per attendee' },
]
const config = computed(() => eventRegistrationDefaults(props.modelValue, props.legacyUrl))
const hasForm = computed(() => ['free', 'paid'].includes(config.value.mode))
const formTab = ref('fields')
watch(() => config.value.mode, () => {
  formTab.value = 'fields'
})
// Check tickets on their own; the shared check would report a field problem first.
const ticketsProblem = computed(() => hasForm.value
  ? eventRegistrationProblem({ type: 'event', eventRegistration: { ...config.value, fields: registrationStarterFields() } })
  : '')
const org = computed(() => edgeGlobal.edgeState.currentOrganization)
const stripeAccounts = reactive({ connections: [], loading: false, error: '' })
const fieldOpen = ref(false)
const fieldDraft = ref(null)
const fieldError = ref('')
const switchMode = (mode) => {
  const fields = !config.value.fields.length && !hasForm.value && ['free', 'paid'].includes(mode)
    ? registrationStarterFields()
    : config.value.fields
  emit('update:modelValue', { ...config.value, mode, fields })
  emit('update:legacyUrl', mode === 'external' ? config.value.url : '')
}
const change = (patch) => {
  emit('update:modelValue', { ...config.value, ...patch })
  if ('url' in patch)
    emit('update:legacyUrl', patch.url)
}
const orderedFields = computed({
  get: () => config.value.fields,
  set: fields => change({ fields }),
})
const openField = (field = null) => {
  fieldError.value = ''
  fieldDraft.value = {
    id: field?.id || '',
    label: field?.label || '',
    type: field?.type || 'text',
    scope: field?.scope || 'order',
    required: field?.required === true,
    choices: (field?.options || []).join('\n'),
  }
  fieldOpen.value = true
}
const saveField = () => {
  const draft = fieldDraft.value
  if (!draft || props.disabled)
    return
  const field = {
    id: draft.id || crypto.randomUUID(),
    label: String(draft.label || '').trim(),
    type: draft.type,
    scope: draft.scope,
    required: draft.required === true,
    options: draft.type === 'select' ? draft.choices.split(/\r?\n/).map(choice => choice.trim()).filter(Boolean) : [],
  }
  fieldError.value = registrationFieldProblem(field)
  if (fieldError.value)
    return
  if (!draft.id && config.value.fields.length >= 20) {
    fieldError.value = 'A registration form can have up to 20 fields.'
    return
  }
  change({ fields: draft.id ? config.value.fields.map(existing => existing.id === draft.id ? field : existing) : [...config.value.fields, field] })
  fieldOpen.value = false
}
const removeField = () => {
  if (!props.disabled && fieldDraft.value?.id) {
    change({ fields: config.value.fields.filter(field => field.id !== fieldDraft.value.id) })
    fieldOpen.value = false
  }
}
const moveItem = (key, index, offset) => {
  const reordered = [...config.value[key]]
  if (props.disabled || index + offset < 0 || index + offset >= reordered.length)
    return
  const [item] = reordered.splice(index, 1)
  reordered.splice(index + offset, 0, item)
  change({ [key]: reordered })
}
const fieldTypeLabel = type => EVENT_REGISTRATION_FIELD_TYPES.find(item => item.id === type)?.label || type
const selectedAccount = computed(() => stripeAccounts.connections.find(row => row.id === config.value.connectionId))
const sandboxSelected = computed(() => selectedAccount.value?.mode === 'test')
const missingPublishableKey = computed(() => selectedAccount.value && !(sandboxSelected.value ? selectedAccount.value.sandboxPublishableKey : selectedAccount.value.livePublishableKey))
const connectionItems = computed(() => stripeAccounts.connections.map(row => ({
  id: row.id,
  label: `${row.label} · ${row.mode === 'live' ? 'Live' : 'Sandbox'}${row.isDefault ? ' · Default' : ''}`,
})))
const ticketLimit = value => /^\d+$/.test(String(value ?? '')) ? Number(value) : null
const tierOpen = ref(false)
const tierDraft = ref(null)
const tierError = ref('')
const orderedTiers = computed({
  get: () => config.value.tiers,
  set: tiers => change({ tiers }),
})
const tierProblem = tier => registrationTierProblem(tier, config.value.tiers.filter(other => other.id !== tier.id), config.value.currency)
const tierPrice = (tier) => {
  const minor = ticketAmountMinor(tier.amount, config.value.currency, true)
  if (minor === 0)
    return 'Free'
  return minor === null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency: config.value.currency }).format(minor / 100)
}
const openTier = (tier = null) => {
  tierError.value = ''
  tierDraft.value = { id: tier?.id || '', label: tier?.label || '', amount: tier?.amount || '', maxTickets: tier?.maxTickets ?? '' }
  tierOpen.value = true
}
const saveTier = () => {
  const draft = tierDraft.value
  if (!draft || props.disabled)
    return
  const tier = {
    id: draft.id || crypto.randomUUID(),
    label: String(draft.label || '').trim(),
    amount: String(draft.amount ?? '').trim(),
    maxTickets: ticketLimit(draft.maxTickets),
  }
  tierError.value = tierProblem(tier)
  if (tierError.value)
    return
  if (!draft.id && config.value.tiers.length >= 20) {
    tierError.value = 'An event can have up to 20 ticket tiers.'
    return
  }
  change({ tiers: draft.id ? config.value.tiers.map(existing => existing.id === draft.id ? tier : existing) : [...config.value.tiers, tier] })
  tierOpen.value = false
}
const removeTier = () => {
  if (!props.disabled && tierDraft.value?.id) {
    change({ tiers: config.value.tiers.filter(tier => tier.id !== tierDraft.value.id) })
    tierOpen.value = false
  }
}

const refreshAccounts = async () => {
  const request = { orgId: org.value, siteId: props.site, uid: edgeFirebase.user.uid }
  const current = () => org.value === request.orgId && props.site === request.siteId && config.value.mode === 'paid'
  if (!current() || !request.orgId || !request.siteId)
    return
  stripeAccounts.loading = true
  stripeAccounts.connections = []
  stripeAccounts.error = ''
  try {
    const { data } = await edgeFirebase.runFunction('cms-getEventRegistrationStripeOptions', request)
    if (!current())
      return
    stripeAccounts.connections = data.connections || []
    if (!config.value.connectionId && !props.disabled) {
      const suggested = stripeAccounts.connections.find(row => row.isDefault)
      if (suggested)
        change({ connectionId: suggested.id })
    }
  }
  catch (error) {
    if (current())
      stripeAccounts.error = error?.message || 'Could not load Stripe accounts.'
  }
  finally {
    if (current())
      stripeAccounts.loading = false
  }
}
watch([org, () => props.site, () => config.value.mode], refreshAccounts, { immediate: true })
</script>

<template>
  <div class="space-y-4 py-1">
    <edge-shad-select :model-value="config.mode" :items="modes" item-title="label" item-value="id" label="Registration method" :disabled="disabled" @update:model-value="switchMode" />
    <p v-if="config.mode === 'none'" class="text-sm text-muted-foreground">
      This event is listed without a registration form.
    </p>
    <edge-shad-input v-else-if="config.mode === 'external'" :model-value="config.url" name="event-registration-url" type="url" label="External registration URL" placeholder="https://…" :disabled="disabled" @update:model-value="value => change({ url: value })" />
    <Tabs v-if="hasForm" v-model="formTab">
      <TabsList>
        <TabsTrigger value="fields">
          <ListChecks class="mr-1.5 inline size-4 align-text-bottom" aria-hidden="true" />Registration fields
        </TabsTrigger>
        <TabsTrigger value="tickets">
          <Ticket class="mr-1.5 inline size-4 align-text-bottom" aria-hidden="true" />{{ config.mode === 'paid' ? 'Tickets & Pricing' : 'Tickets' }}
          <template v-if="ticketsProblem">
            <span class="ml-1 inline-block size-2 rounded-full bg-destructive align-middle" aria-hidden="true" />
            <span class="sr-only">Needs details</span>
          </template>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="fields" class="mt-3">
        <div class="overflow-hidden rounded-xl border bg-card">
          <div class="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/20 px-4 py-3">
            <p class="text-xs text-muted-foreground">
              Ask each question once per order or repeat it for each ticket.
            </p>
            <edge-shad-button type="button" size="sm" variant="outline" :disabled="disabled || config.fields.length >= 20" @click="openField()">
              <Plus class="mr-1.5 size-4" aria-hidden="true" /> Add field
            </edge-shad-button>
          </div>
          <div v-if="!config.fields.length" class="flex flex-wrap items-center justify-between gap-2 px-4 py-4 text-sm text-muted-foreground">
            <span>Add at least one field before publishing.</span>
            <edge-shad-button type="button" size="sm" variant="ghost" :disabled="disabled" @click="change({ fields: registrationStarterFields() })">
              Start with name and email
            </edge-shad-button>
          </div>
          <draggable v-else v-model="orderedFields" item-key="id" handle=".registration-field-handle" :disabled="disabled" tag="ul" class="divide-y" :animation="150">
            <template #item="{ element: field, index }">
              <li class="flex min-h-11 items-center gap-2 px-3 py-1.5">
                <button
                  type="button" class="registration-field-handle grid size-8 shrink-0 cursor-grab place-items-center rounded text-muted-foreground hover:bg-muted disabled:cursor-default"
                  :disabled="disabled || config.fields.length < 2" :aria-label="`Reorder ${field.label} with the up and down arrow keys`"
                  @keydown.up.prevent="moveItem('fields', index, -1)" @keydown.down.prevent="moveItem('fields', index, 1)"
                >
                  <GripVertical class="size-4" aria-hidden="true" />
                </button>
                <button type="button" class="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline" :title="field.label" :disabled="disabled" @click="openField(field)">
                  {{ field.label }}
                </button>
                <Badge v-if="field.required" variant="secondary" class="max-sm:hidden">Required</Badge>
                <Badge variant="outline" class="shrink-0">{{ field.scope === 'attendee' ? 'Per attendee' : 'Per order' }}</Badge>
                <span class="shrink-0 text-xs text-muted-foreground">{{ fieldTypeLabel(field.type) }}</span>
                <edge-shad-button type="button" variant="ghost" size="icon" class="size-8" :disabled="disabled" :aria-label="`Edit ${field.label}`" @click="openField(field)">
                  <Pencil class="size-3.5" aria-hidden="true" />
                </edge-shad-button>
              </li>
            </template>
          </draggable>
        </div>
      </TabsContent>
      <TabsContent value="tickets" class="mt-3 space-y-3">
        <div v-if="config.mode === 'free'" class="overflow-hidden rounded-xl border bg-card">
          <p class="border-b bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
            Registration is free. Set how many tickets are available across all orders.
          </p>
          <div class="max-w-xs p-4">
            <edge-shad-input :model-value="config.maxTickets ?? ''" name="event-free-ticket-limit" type="number" label="Total tickets available" placeholder="e.g. 100" :input-attrs="{ min: 1, max: 100000, step: 1 }" :disabled="disabled" @update:model-value="value => change({ maxTickets: ticketLimit(value) })" />
          </div>
        </div>
        <div v-else class="overflow-hidden rounded-xl border bg-card">
          <div class="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/20 px-4 py-3">
            <p class="text-xs text-muted-foreground">
              {{ config.pricingMode === 'tiered' ? 'Buyers can mix tiers in one order. Each tier has its own ticket limit.' : 'Every ticket has the same price.' }}
            </p>
            <edge-shad-button v-if="config.pricingMode === 'tiered'" type="button" size="sm" variant="outline" :disabled="disabled || config.tiers.length >= 20" @click="openTier()">
              <Plus class="mr-1.5 size-4" aria-hidden="true" /> Add tier
            </edge-shad-button>
          </div>
          <div class="space-y-4 p-4">
            <div class="grid gap-3 sm:grid-cols-3">
              <edge-shad-select :model-value="config.connectionId" :items="connectionItems" item-title="label" item-value="id" label="Stripe account" placeholder="Choose an account" :disabled="disabled || stripeAccounts.loading" @update:model-value="value => change({ connectionId: value })" />
              <edge-shad-select :model-value="config.pricingMode" :items="pricingModes" item-title="label" item-value="id" label="Pricing" :disabled="disabled" @update:model-value="value => change({ pricingMode: value })" />
              <edge-shad-select :model-value="config.currency" :items="EVENT_TICKET_CURRENCIES" item-title="label" item-value="id" label="Currency" :disabled="disabled" @update:model-value="value => change({ currency: value })" />
            </div>
            <div v-if="config.pricingMode === 'single'" class="grid gap-3 sm:grid-cols-2">
              <edge-shad-input :model-value="config.amount" name="event-ticket-price" :label="`Price per ticket (${config.currency.toUpperCase()})`" placeholder="25.00" :input-attrs="{ inputmode: 'decimal', maxlength: 8 }" :disabled="disabled" @update:model-value="value => change({ amount: value })" />
              <edge-shad-input :model-value="config.maxTickets ?? ''" name="event-ticket-limit" type="number" label="Total tickets available" placeholder="e.g. 100" :input-attrs="{ min: 1, max: 100000, step: 1 }" :disabled="disabled" @update:model-value="value => change({ maxTickets: ticketLimit(value) })" />
            </div>
            <p v-if="stripeAccounts.loading" class="flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <Loader2 class="size-4 animate-spin" /> Loading Stripe accounts…
            </p>
            <p v-else-if="stripeAccounts.error" class="text-xs text-destructive" role="alert">
              {{ stripeAccounts.error }}
            </p>
            <p v-else-if="missingPublishableKey" class="text-xs text-destructive" role="alert">
              This account can’t take payments yet. Add its publishable key under Organization Settings → Integrations → Payments.
            </p>
            <p v-else-if="sandboxSelected" class="rounded-lg border border-amber-500/60 bg-amber-500/10 p-3 text-xs">
              This account is in sandbox mode. Checkout takes Stripe test cards only, even after the event is published.
            </p>
            <p v-else-if="!connectionItems.length" class="text-xs text-muted-foreground">
              Add a Stripe account under Organization Settings → Integrations → Payments.
            </p>
          </div>
          <template v-if="config.pricingMode === 'tiered'">
            <p v-if="!config.tiers.length" class="border-t px-4 py-4 text-sm text-muted-foreground">
              Add a tier such as General Admission or VIP.
            </p>
            <draggable v-else v-model="orderedTiers" item-key="id" handle=".registration-tier-handle" :disabled="disabled" tag="ul" class="divide-y border-t" :animation="150">
              <template #item="{ element: tier, index }">
                <li class="flex min-h-11 items-center gap-2 px-3 py-1.5">
                  <button
                    type="button" class="registration-tier-handle grid size-8 shrink-0 cursor-grab place-items-center rounded text-muted-foreground hover:bg-muted disabled:cursor-default"
                    :disabled="disabled || config.tiers.length < 2" :aria-label="`Reorder ${tier.label || 'tier'} with the up and down arrow keys`"
                    @keydown.up.prevent="moveItem('tiers', index, -1)" @keydown.down.prevent="moveItem('tiers', index, 1)"
                  >
                    <GripVertical class="size-4" aria-hidden="true" />
                  </button>
                  <button type="button" class="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline" :title="tier.label" :disabled="disabled" @click="openTier(tier)">
                    {{ tier.label || 'Untitled tier' }}
                  </button>
                  <Badge v-if="tierProblem(tier)" variant="destructive" class="shrink-0">
                    Needs details
                  </Badge>
                  <Badge v-if="tier.maxTickets" variant="outline" class="shrink-0">
                    {{ tier.maxTickets.toLocaleString() }} {{ tier.maxTickets === 1 ? 'ticket' : 'tickets' }}
                  </Badge>
                  <span class="shrink-0 text-sm tabular-nums">{{ tierPrice(tier) }}</span>
                  <edge-shad-button type="button" variant="ghost" size="icon" class="size-8" :disabled="disabled" :aria-label="`Edit ${tier.label || 'tier'}`" @click="openTier(tier)">
                    <Pencil class="size-3.5" aria-hidden="true" />
                  </edge-shad-button>
                </li>
              </template>
            </draggable>
          </template>
          <p class="border-t px-4 py-3 text-xs text-muted-foreground">
            Once checkout starts, keep the pricing mode and don’t remove tiers. Paid orders appear in the inbox after Stripe confirms payment.
          </p>
        </div>
        <p v-if="ticketsProblem" class="text-xs text-destructive">
          Before publishing: {{ ticketsProblem }}
        </p>
      </TabsContent>
    </Tabs>
    <Dialog v-model:open="fieldOpen">
      <DialogContent v-if="fieldDraft" class="max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ fieldDraft.id ? 'Edit field' : 'Add field' }}</DialogTitle>
          <DialogDescription>Choose the question people will see when they register.</DialogDescription>
        </DialogHeader>
        <edge-shad-form class="space-y-4" @submit="saveField">
          <edge-shad-input v-model="fieldDraft.label" name="registration-field-label" label="Field label" :input-attrs="{ maxlength: 80, 'aria-label': 'Field label' }" />
          <div class="grid gap-3 sm:grid-cols-2">
            <edge-shad-select v-model="fieldDraft.type" name="registration-field-type" label="Field type" :items="EVENT_REGISTRATION_FIELD_TYPES" item-title="label" item-value="id" />
            <edge-shad-select v-model="fieldDraft.scope" name="registration-field-scope" label="Ask this question" :items="fieldScopes" item-title="label" item-value="id" />
          </div>
          <edge-shad-textarea v-if="fieldDraft.type === 'select'" v-model="fieldDraft.choices" name="registration-field-choices" label="Choices" description="Enter one choice per line." />
          <edge-shad-checkbox v-model="fieldDraft.required" name="registration-field-required">Require an answer</edge-shad-checkbox>
          <p v-if="fieldError" role="alert" class="text-sm text-destructive">{{ fieldError }}</p>
          <DialogFooter class="gap-2">
            <edge-shad-button v-if="fieldDraft.id" type="button" variant="ghost" class="text-destructive sm:mr-auto" :disabled="disabled" @click="removeField">
              <Trash2 class="mr-1.5 size-4" aria-hidden="true" /> Remove
            </edge-shad-button>
            <edge-shad-button type="button" variant="outline" @click="fieldOpen = false">Cancel</edge-shad-button>
            <edge-shad-button type="submit" :disabled="disabled">{{ fieldDraft.id ? 'Save field' : 'Add field' }}</edge-shad-button>
          </DialogFooter>
        </edge-shad-form>
      </DialogContent>
    </Dialog>
    <Dialog v-model:open="tierOpen">
      <DialogContent v-if="tierDraft" class="max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ tierDraft.id ? 'Edit tier' : 'Add tier' }}</DialogTitle>
          <DialogDescription>Set the name, price, and number of tickets for this option. Enter 0 for a free tier.</DialogDescription>
        </DialogHeader>
        <edge-shad-form class="space-y-4" @submit="saveTier">
          <edge-shad-input v-model="tierDraft.label" name="registration-tier-label" label="Tier name" placeholder="e.g. VIP" :input-attrs="{ maxlength: 80 }" />
          <div class="grid gap-3 sm:grid-cols-2">
            <edge-shad-input v-model="tierDraft.amount" name="registration-tier-price" :label="`Price per ticket (${config.currency.toUpperCase()})`" placeholder="25.00" :input-attrs="{ inputmode: 'decimal', maxlength: 8 }" />
            <edge-shad-input v-model="tierDraft.maxTickets" name="registration-tier-limit" type="number" label="Max tickets" placeholder="e.g. 100" :input-attrs="{ min: 1, max: 100000, step: 1 }" />
          </div>
          <p v-if="tierError" role="alert" class="text-sm text-destructive">
            {{ tierError }}
          </p>
          <DialogFooter class="gap-2">
            <edge-shad-button v-if="tierDraft.id" type="button" variant="ghost" class="text-destructive sm:mr-auto" :disabled="disabled" @click="removeTier">
              <Trash2 class="mr-1.5 size-4" aria-hidden="true" /> Remove
            </edge-shad-button>
            <edge-shad-button type="button" variant="outline" @click="tierOpen = false">
              Cancel
            </edge-shad-button>
            <edge-shad-button type="submit" :disabled="disabled">
              {{ tierDraft.id ? 'Save tier' : 'Add tier' }}
            </edge-shad-button>
          </DialogFooter>
        </edge-shad-form>
      </DialogContent>
    </Dialog>
  </div>
</template>
