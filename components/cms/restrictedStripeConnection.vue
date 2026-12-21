<script setup>
import { CreditCard, Loader2, LockKeyhole, Settings2 } from 'lucide-vue-next'

const props = defineProps({
  siteId: { type: String, required: true },
  catalogLoading: { type: Boolean, default: false },
})
const emit = defineEmits(['importCatalog'])
const edgeFirebase = inject('edgeFirebase')
const orgId = computed(() => edgeGlobal.edgeState.currentOrganization)
const state = reactive({ data: null, selection: '', loading: true, saving: false, error: '' })
const canManageOrg = computed(() => {
  const path = `organizations-${orgId.value}`
  return Object.values(edgeFirebase.user?.roles || {}).some(role =>
    String(role?.role || '').toLowerCase() === 'admin' && ['-', path, `organizations-${path}`].includes(role.collectionPath),
  )
})
const selectedConnection = computed(() => state.data?.connections.find(item => item.id === state.data.connectionId))
// Memberships stay in the mode they started in, whatever the account uses now.
const selectedMode = computed(() => state.data?.lockedMode || selectedConnection.value?.mode)
const items = computed(() => (state.data?.connections || []).map(item => ({
  id: item.id,
  label: `${item.label} · ${item.mode === 'live' ? 'Live' : 'Sandbox'}${item.isDefault ? ' · Default' : ''}`,
})))
const configured = computed(() => Boolean(state.data?.legacy || selectedConnection.value))
const showPicker = computed(() => !state.loading && !state.data?.locked && items.value.length > 0)
const canSave = computed(() => showPicker.value && state.selection && state.selection !== state.data?.connectionId && !state.saving)
const context = () => ({ uid: edgeFirebase.user.uid, orgId: orgId.value, siteId: props.siteId })
const isCurrent = scope => scope.orgId === orgId.value && scope.siteId === props.siteId

const load = async ({ keepError = false } = {}) => {
  const scope = context()
  if (!scope.orgId || !scope.siteId)
    return
  state.loading = true
  if (!keepError)
    state.error = ''
  try {
    const result = await edgeFirebase.runFunction('cms-getRestrictedStripeConnection', scope)
    if (!isCurrent(scope))
      return
    state.data = result.data
    const defaultId = (!state.data.legacy && !state.data.locked)
      ? (state.data.connections.find(item => item.isDefault)?.id || '')
      : ''
    state.selection = state.data.connectionId || defaultId
  }
  catch (error) {
    if (isCurrent(scope)) {
      state.data = null
      state.error = error?.message || 'Could not load Stripe connections.'
    }
  }
  finally {
    if (isCurrent(scope))
      state.loading = false
  }
}

const save = async () => {
  if (!canSave.value)
    return
  const scope = context()
  state.saving = true
  state.error = ''
  try {
    await edgeFirebase.runFunction('cms-setRestrictedStripeConnection', { ...scope, connectionId: state.selection })
    if (isCurrent(scope)) {
      await load()
      edgeFirebase.toast?.success?.('Stripe account saved for this site.')
    }
  }
  catch (error) {
    if (isCurrent(scope)) {
      state.error = error?.message || 'Could not select the Stripe account.'
      await load({ keepError: true })
    }
  }
  finally {
    if (isCurrent(scope))
      state.saving = false
  }
}

watch([orgId, () => props.siteId], () => {
  state.data = null
  state.selection = ''
  state.saving = false
  load()
}, { immediate: true })
</script>

<template>
  <Card class="mb-4 shrink-0 border-border/70">
    <CardContent class="space-y-3 p-3 sm:p-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex min-w-0 gap-3">
          <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <CreditCard class="size-4" aria-hidden="true" />
          </span>
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-semibold">
                Stripe account
              </h3>
              <Badge v-if="state.data?.locked" variant="secondary" class="gap-1">
                <LockKeyhole class="size-3" aria-hidden="true" />
                Locked
              </Badge>
              <Badge v-else-if="state.data?.legacy" variant="outline">
                Existing setup
              </Badge>
            </div>
            <p class="mt-1 text-xs text-muted-foreground">
              One account for all paid access plans on this site.
            </p>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <edge-shad-button
            v-if="canManageOrg"
            type="button"
            variant="ghost"
            size="sm"
            to="/app/account/organization-settings?tab=integrations&section=payments"
            class="gap-1.5"
          >
            <Settings2 class="size-4" aria-hidden="true" />
            Manage connections
          </edge-shad-button>
          <edge-shad-button type="button" size="sm" variant="outline" :disabled="!configured || props.catalogLoading || state.saving" @click="emit('importCatalog')">
            Import from Stripe
          </edge-shad-button>
        </div>
      </div>
      <div v-if="state.error" class="flex flex-wrap items-center gap-2 text-xs text-destructive" role="alert">
        {{ state.error }}
        <edge-shad-button v-if="!state.data && !state.loading" type="button" size="sm" variant="outline" @click="load()">
          Try again
        </edge-shad-button>
      </div>
      <p v-if="state.loading" class="flex items-center gap-2 text-xs text-muted-foreground" role="status">
        <Loader2 class="size-3 animate-spin" aria-hidden="true" /> Loading Stripe accounts…
      </p>
      <template v-else-if="state.data">
        <p v-if="state.data.locked || state.data.legacy || selectedConnection" class="text-xs text-muted-foreground">
          <span v-if="selectedConnection" class="font-medium text-foreground">{{ selectedConnection.label }} ({{ selectedMode === 'live' ? 'Live' : 'Sandbox' }})</span>
          <span v-else-if="state.data.legacy" class="font-medium text-foreground">Using this site’s existing Stripe account.</span>
          <span v-if="state.data.locked"> The account and its live or sandbox mode can’t be changed after paid checkout has started.</span>
          <span v-else-if="state.data.legacy"> No changes are needed to keep using it.</span>
        </p>
        <div v-if="showPicker" class="flex flex-wrap items-end gap-2">
          <div class="min-w-48 flex-1 sm:max-w-sm">
            <edge-shad-select
              v-model="state.selection"
              :items="items"
              item-title="label"
              item-value="id"
              label="Account for this site"
              placeholder="Select a Stripe account"
              :disabled="state.saving"
            />
          </div>
          <edge-shad-button type="button" size="sm" :disabled="!canSave" @click="save">
            {{ state.saving ? 'Saving…' : 'Use this account' }}
          </edge-shad-button>
          <p v-if="canSave && configured" class="basis-full text-xs text-muted-foreground">
            Prices belong to their Stripe account. Review this site’s paid plans if you switch accounts or sandbox mode.
          </p>
        </div>
        <p v-else-if="!configured && !state.data.locked" class="text-xs text-muted-foreground">
          No accounts are available. Ask an organization admin to add one under Integrations → Payments.
        </p>
      </template>
    </CardContent>
  </Card>
</template>
