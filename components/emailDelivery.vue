<script setup>
import { computed, inject, ref, watch } from 'vue'
import { CheckCircle2, Mail, RefreshCw, Send } from 'lucide-vue-next'

const props = defineProps({
  orgId: { type: String, required: true },
  siteId: { type: String, default: '' },
  settings: { type: Object, default: null },
})
const edgeFirebase = inject('edgeFirebase')
const result = ref(null)
const form = ref({})
const busy = ref('')
const error = ref('')
const notice = ref('')
const testOpen = ref(false)
const testRecipient = ref('')
const testError = ref('')
const dirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(result.value?.config))
const senderLocalPart = computed({
  get: () => String(form.value.fromAddress || '').split('@')[0],
  set: (value) => {
    form.value.fromAddress = value ? `${value}@notify.${form.value.domain}` : ''
  },
})
const draftDomain = computed(() => String(props.settings?.domains?.[0] || '').trim().toLowerCase().replace(/^www\./, ''))
const status = computed(() => result.value?.state.status)
const active = computed(() => result.value?.config.provider === 'cloudflare')
let generation = 0

function chooseDomain(domain) {
  form.value.domain = domain
  form.value.fromAddress = domain ? 'no-reply@notify.' + domain : ''
}

async function run(action, recipient = '') {
  if (action === 'save' && form.value.provider === 'cloudflare' && (!form.value.domain || !form.value.fromName.trim() || !form.value.fromAddress)) {
    error.value = 'Select a published domain and enter the sender name and address.'
    return
  }
  const current = ++generation
  busy.value = action
  error.value = ''
  notice.value = ''
  if (action === 'test') testError.value = ''
  try {
    const { data } = await edgeFirebase.runFunction('emailDelivery-manage', {
      uid: edgeFirebase.user?.uid,
      orgId: props.orgId, siteId: props.siteId, action,
      ...(action === 'save' ? { settings: { ...form.value } } : {}),
      ...(action === 'test' ? { recipient } : {}),
    }, { timeout: 95000 })
    if (current !== generation) return
    result.value = data
    form.value = { ...data.config }
    if (action === 'save') notice.value = 'Organization settings saved.'
    if (action === 'test') {
      notice.value = `Cloudflare accepted the test email for ${recipient}.`
      testOpen.value = false
    }
  }
  catch (e) {
    if (current === generation) {
      if (action === 'test') testError.value = e.message || 'Unable to send the test email.'
      else error.value = e.message || 'Unable to load email delivery settings.'
    }
  }
  finally {
    if (current === generation) busy.value = ''
  }
}

function openSendTest() {
  testRecipient.value = edgeFirebase.user?.email || ''
  testError.value = ''
  testOpen.value = true
}

watch(() => [props.orgId, props.siteId], () => {
  testOpen.value = false
  result.value = null
  run('get')
}, { immediate: true })
</script>

<template>
  <section class="max-w-3xl space-y-5 rounded-lg border bg-card p-5 text-card-foreground" :aria-busy="!!busy">
    <div class="flex items-start gap-3">
      <Mail class="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div>
        <h3 class="font-semibold">{{ settings ? 'Visitor emails' : 'Organization email delivery' }}</h3>
        <p class="mt-1 text-sm text-muted-foreground">
          {{ settings ? 'Sign-in emails and payment receipts use the connected site sender.' : 'The organization sender handles staff notifications, contact forms and invitations. It also covers sites without a connected sender.' }}
        </p>
      </div>
    </div>
    <p v-if="!result && busy" role="status" class="text-sm">Loading sender settings…</p>
    <template v-if="result">
      <div v-if="settings" class="space-y-3">
        <label class="flex items-center gap-2 text-sm font-medium">
          <input v-model="settings.useOrganizationEmail" type="checkbox" class="size-4 accent-primary">
          Use organization email settings
        </label>
        <p class="break-all text-sm text-muted-foreground">
          After publishing, {{ settings.useOrganizationEmail || !draftDomain ? 'this site will use the organization sender.' : 'the site will request no-reply@notify.' + draftDomain + ' when Cloudflare delivery is enabled.' }}
        </p>
      </div>
      <div v-else class="space-y-4">
        <fieldset class="grid gap-4 sm:grid-cols-2" :disabled="!!busy">
          <label class="grid gap-1.5 text-sm font-medium">
            Provider
            <select v-model="form.provider" class="h-10 rounded-md border bg-background px-3">
              <option value="sendgrid">SendGrid</option>
              <option value="cloudflare">Cloudflare</option>
            </select>
          </label>
          <template v-if="form.provider === 'cloudflare'">
            <label class="grid gap-1.5 text-sm font-medium">
              Published domain
              <select :value="form.domain" required class="h-10 min-w-0 rounded-md border bg-background px-3" @change="chooseDomain($event.target.value)">
                <option value="">Select a domain</option>
                <option v-for="item in result.domains" :key="item" :value="item">{{ item }}</option>
              </select>
            </label>
            <label class="grid gap-1.5 text-sm font-medium">
              From name
              <Input v-model="form.fromName" required maxlength="100" />
            </label>
            <label class="grid min-w-0 gap-1.5 text-sm font-medium">
              From address
              <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <Input v-model="senderLocalPart" required maxlength="64" class="w-40" placeholder="no-reply" :disabled="!form.domain" />
                <span v-if="form.domain" class="break-all text-muted-foreground">@notify.{{ form.domain }}</span>
              </span>
            </label>
            <p class="text-sm text-muted-foreground sm:col-span-2">
              {{ result.domains.length ? 'Saving sets up the notify subdomain in Cloudflare. Saving settings for a connected site also requests setup automatically.' : 'Connect and publish a site with a custom domain to start sending.' }}
            </p>
          </template>
        </fieldset>
        <Button type="button" size="sm" :disabled="!!busy || !dirty" @click="run('save')">{{ busy === 'save' ? 'Saving…' : 'Save email settings' }}</Button>
      </div>
      <div class="space-y-2 border-t pt-4 text-sm">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium">{{ settings ? 'Published sender' : 'Current sender' }}</span>
          <span class="break-all">{{ result.sender?.address || (active ? 'Cloudflare · No connected sender yet' : 'SendGrid') }}</span>
          <span v-if="active" class="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium capitalize" :class="status === 'verified' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'">
            <CheckCircle2 v-if="status === 'verified'" class="size-3.5" />{{ status }}
          </span>
        </div>
        <p v-if="settings && !active" class="text-muted-foreground">Enable Cloudflare in Organization → Email Delivery to use a site sender.</p>
        <p v-if="active && result.domain" class="break-all text-muted-foreground">
          {{ result.inherited ? 'Organization domain' : 'Sending domain' }} · notify.{{ result.domain }}
        </p>
        <p v-if="result.state.message" class="text-muted-foreground">{{ result.state.message }}</p>
        <div v-if="active && result.domain" class="flex flex-wrap gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" :disabled="!!busy || dirty" @click="run('check')">
            <RefreshCw class="mr-2 size-4" :class="{ 'animate-spin': busy === 'check' }" />Check again
          </Button>
          <Button type="button" variant="outline" size="sm" :disabled="!!busy || dirty || !result.sender" @click="openSendTest">
            <Send class="mr-2 size-4" />Send test email
          </Button>
        </div>
      </div>
    </template>
    <p v-if="notice" role="status" class="text-sm">{{ notice }}</p>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <Button v-if="error && !result" type="button" variant="outline" @click="run('get')">Retry</Button>
    <Dialog v-model:open="testOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send test email</DialogTitle>
          <DialogDescription>Send one test message from {{ result?.sender?.address }}.</DialogDescription>
        </DialogHeader>
        <form class="space-y-4" @submit.prevent.stop="run('test', testRecipient.trim())">
          <label class="grid gap-1.5 text-sm font-medium">
            Recipient email
            <Input v-model="testRecipient" type="email" maxlength="254" autocomplete="email" placeholder="you@example.com" required :disabled="!!busy" />
          </label>
          <p v-if="testError" role="alert" class="text-sm text-destructive">{{ testError }}</p>
          <DialogFooter>
            <Button type="button" variant="outline" :disabled="!!busy" @click="testOpen = false">Cancel</Button>
            <Button type="submit" :disabled="!!busy || !testRecipient.trim()">{{ busy === 'test' ? 'Sending…' : 'Send test email' }}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </section>
</template>
