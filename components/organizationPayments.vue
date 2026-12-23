<script setup>
import { ArrowLeft, ArrowRight, Check, Copy, CreditCard, Loader2, Plus, Settings2, ShieldCheck } from 'lucide-vue-next'

const props = defineProps({
  organizationId: { type: String, required: true },
  overview: { type: Boolean, default: false },
})
const emit = defineEmits(['showIntegrations', 'showPayments'])
const edgeFirebase = inject('edgeFirebase')
const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID || ''
const region = import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION || 'us-west1'
const emulatorPort = import.meta.env.VITE_FIREBASE_EMULATOR_FUNCTIONS || ''
const emptyForm = () => ({
  id: '',
  newId: '',
  label: '',
  sandbox: false,
  live: { publishableKey: '', secretKey: '', webhookSecret: '' },
  test: { publishableKey: '', secretKey: '', webhookSecret: '' },
  makeDefault: false,
})
const form = reactive(emptyForm())
const connections = ref([])
const defaultAccount = computed(() => connections.value.find(connection => connection.isDefault))
const loading = ref(true)
const saving = ref(false)
const open = ref(false)
const listError = ref('')
const formError = ref('')
const copied = ref(false)
const editing = computed(() => connections.value.find(connection => connection.id === form.id))
const keyGroups = computed(() => {
  const groups = [
    { mode: 'live', title: 'Live', accountId: editing.value?.liveAccountId || '' },
    { mode: 'test', title: 'Sandbox', accountId: editing.value?.sandboxAccountId || '' },
  ]
  return form.sandbox ? groups.reverse() : groups
})
const canSave = computed(() => {
  const values = group => Object.values(form[group.mode]).map(value => value.trim())
  const ready = group => group.accountId ? Boolean(form[group.mode].publishableKey.trim()) : values(group).every(Boolean)
  const untouched = group => !group.accountId && !values(group).some(Boolean)
  const [active, other] = keyGroups.value
  return Boolean(form.label.trim() && ready(active) && (ready(other) || untouched(other)))
})
const webhookUrl = computed(() => {
  const connectionId = form.id || form.newId
  if (!projectId || !props.organizationId || !connectionId)
    return ''
  const query = new URLSearchParams({ orgId: props.organizationId, connectionId })
  if (/^\d+$/.test(emulatorPort))
    return `http://127.0.0.1:${emulatorPort}/${projectId}/${region}/cms-restrictedContentStripeWebhook?${query}`
  return `https://${region}-${projectId}.cloudfunctions.net/cms-restrictedContentStripeWebhook?${query}`
})

const call = async (name, orgId, args = {}) => {
  const response = await edgeFirebase.runFunction(`cms-${name}`, { ...args, uid: edgeFirebase.user.uid, orgId })
  return response?.data
}

const load = async () => {
  const orgId = props.organizationId
  loading.value = true
  listError.value = ''
  try {
    const result = await call('listOrgStripeConnections', orgId)
    if (props.organizationId === orgId)
      connections.value = result?.connections || []
  }
  catch (error) {
    if (props.organizationId === orgId)
      listError.value = error?.message || 'Could not load payment connections.'
  }
  finally {
    if (props.organizationId === orgId)
      loading.value = false
  }
}

const resetForm = () => {
  Object.assign(form, emptyForm())
  formError.value = ''
  copied.value = false
}

const editConnection = (connection) => {
  resetForm()
  form.id = connection?.id || ''
  form.newId = connection ? '' : crypto.randomUUID()
  form.label = connection?.label || ''
  form.sandbox = connection?.mode === 'test'
  form.live.publishableKey = connection?.livePublishableKey || ''
  form.test.publishableKey = connection?.sandboxPublishableKey || ''
  form.makeDefault = connection?.isDefault || connections.value.length === 0
  open.value = true
}

const save = async () => {
  if (saving.value)
    return
  const orgId = props.organizationId
  saving.value = true
  formError.value = ''
  try {
    await call('saveOrgStripeConnection', orgId, {
      connectionId: form.id,
      newConnectionId: form.newId,
      label: form.label,
      sandbox: form.sandbox,
      live: { ...form.live },
      test: { ...form.test },
      makeDefault: form.makeDefault,
    })
    if (props.organizationId === orgId) {
      open.value = false
      await load()
    }
  }
  catch (error) {
    if (props.organizationId === orgId)
      formError.value = error?.message || 'Could not save the Stripe connection.'
  }
  finally {
    saving.value = false
  }
}

const copyWebhook = async () => {
  try {
    await navigator.clipboard.writeText(webhookUrl.value)
    copied.value = true
  }
  catch {
    copied.value = false
  }
}

watch(open, (value) => {
  if (!value)
    resetForm()
})

watch(() => props.overview, (overview) => {
  if (overview)
    open.value = false
})

watch(() => props.organizationId, () => {
  open.value = false
  resetForm()
  connections.value = []
  if (props.organizationId)
    load()
}, { immediate: true })
</script>

<template>
  <section v-if="props.overview" class="w-full min-w-0 max-w-4xl space-y-5" aria-labelledby="org-integrations-heading">
    <div class="space-y-1">
      <h2 id="org-integrations-heading" class="text-2xl font-semibold tracking-tight">
        Integrations
      </h2>
      <p class="text-sm text-muted-foreground">
        Connect and manage the external services your organization uses across its sites.
      </p>
    </div>

    <ul class="grid gap-4 xl:grid-cols-2">
      <li class="min-w-0">
        <div class="flex h-full flex-col rounded-xl border bg-card p-5 shadow-sm">
          <div class="flex items-start justify-between gap-3">
            <span class="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted/40 text-foreground">
              <CreditCard class="size-5" aria-hidden="true" />
            </span>
            <Badge variant="outline">
              Stripe
            </Badge>
          </div>
          <h3 class="mt-4 text-lg font-semibold">
            Payments
          </h3>
          <p class="mt-1 text-sm text-muted-foreground">
            Connect the Stripe accounts your organization uses to accept payments.
          </p>
          <div class="mt-4 flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-t pt-3 text-xs text-muted-foreground" aria-live="polite">
            <template v-if="loading">
              <Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
              Loading account summary…
            </template>
            <span v-else-if="listError">Account summary unavailable</span>
            <template v-else>
              <span>{{ connections.length === 1 ? '1 Stripe account' : `${connections.length} Stripe accounts` }}</span>
              <span v-if="defaultAccount" class="min-w-0 break-words">· Default: <span class="font-medium text-foreground">{{ defaultAccount.label }}</span></span>
            </template>
          </div>
          <edge-shad-button type="button" variant="outline" class="mt-4 w-fit gap-2" @click="emit('showPayments')">
            Manage payments
            <ArrowRight class="size-4" aria-hidden="true" />
          </edge-shad-button>
        </div>
      </li>
    </ul>
  </section>
  <section v-else class="w-full min-w-0 max-w-4xl space-y-5" aria-labelledby="org-payments-heading">
    <edge-shad-button type="button" variant="ghost" size="sm" class="-ml-2 gap-2" @click="emit('showIntegrations')">
      <ArrowLeft class="size-4" aria-hidden="true" />
      All integrations
    </edge-shad-button>
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex min-w-0 gap-3">
        <span class="grid size-11 shrink-0 place-items-center rounded-xl border bg-background text-primary">
          <CreditCard class="size-5" aria-hidden="true" />
        </span>
        <div>
          <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Integrations
          </p>
          <h2 id="org-payments-heading" class="text-2xl font-semibold tracking-tight">
            Payments
          </h2>
          <p class="mt-1 text-sm text-muted-foreground">
            Manage the Stripe accounts available to your sites.
          </p>
        </div>
      </div>
      <edge-shad-button type="button" class="gap-2 bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200" :disabled="loading || Boolean(listError)" @click="editConnection()">
        <Plus class="size-4" aria-hidden="true" />
        Add Stripe account
      </edge-shad-button>
    </div>

    <div class="flex items-center gap-2 border-b pb-2">
      <h3 class="text-sm font-semibold">
        Stripe accounts
      </h3>
    </div>
    <div v-if="loading" class="flex items-center gap-2 rounded-xl border bg-card p-5 text-sm text-muted-foreground" role="status">
      <Loader2 class="size-4 animate-spin" aria-hidden="true" />
      Loading payment connections…
    </div>
    <div v-else-if="listError" class="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5" role="alert">
      <p class="text-sm text-destructive">
        {{ listError }}
      </p>
      <edge-shad-button type="button" size="sm" variant="outline" @click="load">
        Try again
      </edge-shad-button>
    </div>
    <div v-else-if="!connections.length" class="rounded-xl border border-dashed bg-card p-7 text-center">
      <ShieldCheck class="mx-auto mb-3 size-7 text-muted-foreground" aria-hidden="true" />
      <h3 class="text-sm font-semibold">
        No Stripe accounts connected
      </h3>
      <p class="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
        Add your first account, then select it in a site’s Paid Access Plans.
      </p>
    </div>
    <ul v-else class="divide-y overflow-hidden rounded-xl border bg-card">
      <li v-for="connection in connections" :key="connection.id" class="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="break-words text-sm font-semibold">
              {{ connection.label }}
            </h3>
            <Badge v-if="connection.isDefault" variant="secondary">
              Default
            </Badge>
            <Badge variant="outline" :class="connection.mode === 'test' ? 'border-amber-500/60 bg-amber-500/10' : ''">
              {{ connection.mode === 'test' ? 'Sandbox mode' : 'Live mode' }}
            </Badge>
          </div>
          <p class="mt-1 break-all font-mono text-xs text-muted-foreground">
            {{ connection.mode === 'test' ? connection.sandboxAccountId : connection.liveAccountId }}
          </p>
          <p v-if="connection.mode === 'test'" class="mt-1 text-xs text-muted-foreground">
            Not accepting real payments.
          </p>
        </div>
        <edge-shad-button type="button" size="sm" variant="outline" class="gap-2" :aria-label="`Manage ${connection.label}`" @click="editConnection(connection)">
          <Settings2 class="size-4" aria-hidden="true" />
          Manage
        </edge-shad-button>
      </li>
    </ul>
    <p class="text-xs text-muted-foreground">
      The default is suggested for new setups. Changing it never switches a site that already has an account selected.
    </p>

    <edge-shad-dialog v-model="open">
      <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl" :disable-outside-pointer-events="saving">
        <DialogHeader>
          <DialogTitle>{{ form.id ? 'Manage Stripe account' : 'Add a Stripe account' }}</DialogTitle>
          <DialogDescription>
            Give this connection a name so site admins can pick the right account.
          </DialogDescription>
        </DialogHeader>
        <edge-shad-form v-if="open" class="space-y-4" @submit="save">
          <edge-shad-input v-model="form.label" name="stripe-connection-label" label="Connection name" placeholder="e.g. Membership payments" />
          <div class="flex items-start justify-between gap-4 rounded-lg border p-3" :class="form.sandbox ? 'border-amber-500/60 bg-amber-500/10' : 'bg-muted/40'">
            <div>
              <label for="stripe-sandbox-mode" class="text-sm font-medium">Sandbox mode</label>
              <p id="stripe-sandbox-help" class="mt-0.5 text-xs text-muted-foreground">
                {{ form.sandbox
                  ? 'Checkout uses the sandbox keys. Stripe test cards work and no real money moves, including on published events.'
                  : 'Off. Checkout uses the live keys and charges real cards.' }}
              </p>
            </div>
            <Switch id="stripe-sandbox-mode" v-model="form.sandbox" aria-describedby="stripe-sandbox-help" />
          </div>
          <fieldset v-for="group in keyGroups" :key="group.mode" class="space-y-3 rounded-lg border p-3">
            <legend class="flex items-center gap-2 px-1 text-sm font-semibold">
              {{ group.title }}
              <Badge v-if="group.accountId" variant="secondary">
                Connected
              </Badge>
            </legend>
            <p v-if="group.accountId" class="break-all font-mono text-xs text-muted-foreground">
              {{ group.accountId }}
            </p>
            <edge-shad-input
              v-model="form[group.mode].publishableKey"
              :name="`stripe-${group.mode}-publishable-key`"
              :label="`${group.title} publishable key`"
              :placeholder="`pk_${group.mode}_…`"
              :input-attrs="{ autocomplete: 'off', spellcheck: 'false' }"
            />
            <edge-shad-input
              v-model="form[group.mode].secretKey"
              :name="`stripe-${group.mode}-api-key`"
              type="password"
              :label="`${group.title} secret key`"
              :placeholder="group.accountId ? 'Leave blank to keep the current key' : `sk_${group.mode}_… or rk_${group.mode}_…`"
              :input-attrs="{ autocomplete: 'new-password', spellcheck: 'false' }"
            />
            <edge-shad-input
              v-model="form[group.mode].webhookSecret"
              :name="`stripe-${group.mode}-webhook-secret`"
              type="password"
              :label="`${group.title} webhook signing secret`"
              :placeholder="group.accountId ? 'Leave blank to keep the current secret' : 'whsec_…'"
              :input-attrs="{ autocomplete: 'new-password', spellcheck: 'false' }"
            />
          </fieldset>
          <div class="space-y-2 rounded-lg border bg-muted/40 p-3">
            <p class="text-sm font-medium">
              Webhook endpoint
            </p>
            <div class="flex items-center gap-2">
              <code class="min-w-0 flex-1 break-all text-xs text-muted-foreground">{{ webhookUrl }}</code>
              <edge-shad-button type="button" variant="outline" size="sm" :disabled="!webhookUrl" class="shrink-0 gap-1" @click="copyWebhook">
                <Check v-if="copied" class="size-3" aria-hidden="true" />
                <Copy v-else class="size-3" aria-hidden="true" />
                {{ copied ? 'Copied' : 'Copy' }}
              </edge-shad-button>
            </div>
            <p v-if="emulatorPort" class="text-xs text-muted-foreground">
              Local endpoint. Use Stripe CLI forwarding for emulator testing; Stripe can’t reach it directly.
            </p>
            <p class="text-xs text-muted-foreground">
              Add this same address in Stripe for live and again in your sandbox. Each one has its own signing secret. Select
              <code>checkout.session.completed</code>, <code>checkout.session.async_payment_succeeded</code>,
              <code>checkout.session.async_payment_failed</code>, <code>checkout.session.expired</code>,
              <code>customer.subscription.updated</code>, <code>customer.subscription.deleted</code>, <code>invoice.payment_succeeded</code>, and <code>invoice.payment_failed</code>.
            </p>
          </div>
          <label class="flex items-center gap-2 text-sm">
            <Checkbox v-model="form.makeDefault" :disabled="form.id ? connections.some(item => item.id === form.id && item.isDefault) : !connections.length" />
            Use as the organization default
          </label>
          <p v-if="formError" class="text-sm text-destructive" role="alert">
            {{ formError }}
          </p>
          <DialogFooter>
            <edge-shad-button type="button" variant="outline" :disabled="saving" @click="open = false">
              Cancel
            </edge-shad-button>
            <edge-shad-button type="submit" :disabled="saving || !canSave">
              <Loader2 v-if="saving" class="mr-2 size-4 animate-spin" aria-hidden="true" />
              Save connection
            </edge-shad-button>
          </DialogFooter>
        </edge-shad-form>
      </DialogContent>
    </edge-shad-dialog>
  </section>
</template>
