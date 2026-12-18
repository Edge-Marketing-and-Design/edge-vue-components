<script setup>
import { defineProps, inject, watch } from 'vue'
import { selectStartupOrganization } from '../composables/organizationStartup.mjs'
const props = defineProps({
  type: {
    type: String,
    default: 'login',
  },
  registrationCode: {
    type: String,
    default: '',
  },
  providers: {
    type: Array,
    default: () => ['email'],
  },
  title: {
    type: String,
    default: 'Organization',
  },
  joinMessage: {
    type: String,
    default: 'Join an existing organization',
  },
  termsLinks: {
    type: String,
    default: '',
  },
  singleOrganization: {
    type: Boolean,
    default: false,
  },
  showRequestedOrgId: {
    type: Boolean,
    default: false,
  },
  requestedOrgIdLabel: {
    type: String,
    default: 'Organization ID',
  },
  primaryButtonClasses: {
    type: String,
    default: '',
  },
  secondaryButtonClasses: {
    type: String,
    default: 'w-full',
  },
})

const emit = defineEmits(['update:auth'])

const edgeFirebase = inject('edgeFirebase')
const config = useRuntimeConfig()
const { singleOrg: envSingleOrg } = useEdgeOrgMode()
const effectiveSingleOrganization = computed(() => envSingleOrg.value || props.singleOrganization)
const effectiveRegistrationCode = computed(() =>
  effectiveSingleOrganization.value ? '' : (props.registrationCode || config.public.registrationCode || ''),
)

const organizationStartupStatus = useState('organizationStartupStatus', () => 'loading')
const organizationStartupRetry = useState('organizationStartupRetry', () => 0)

const getLoginKey = () => {
  const rolesKey = (edgeFirebase.user?.roles || [])
    .map(role => `${role.collectionPath || ''}:${role.role || ''}`)
    .sort()
    .join('|')
  return [
    edgeFirebase.user?.loggedIn === true ? '1' : '0',
    edgeFirebase.user?.uid || '',
    rolesKey,
    organizationStartupRetry.value,
  ].join('::')
}

watch(getLoginKey, async (loginKey, _previous, onCleanup) => {
  let active = true
  onCleanup(() => {
    active = false
  })
  edgeGlobal.edgeState.user = edgeFirebase.user
  emit('update:auth', edgeFirebase.user)
  organizationStartupStatus.value = 'loading'
  if (!edgeFirebase.user.loggedIn || edgeGlobal.edgeState.organizationSigningOut)
    return

  const currentId = edgeGlobal.edgeState.currentOrganization
  const stillCurrent = () => active && getLoginKey() === loginKey
    && !edgeGlobal.edgeState.organizationSigningOut && edgeGlobal.edgeState.currentOrganization === currentId
  let storedId = ''
  try {
    storedId = localStorage.getItem('organizationID') || ''
  }
  catch {
    // Continue without a saved organization.
  }
  const result = await selectStartupOrganization({
    currentId,
    storedId,
    singleOrg: effectiveSingleOrganization.value,
    roles: edgeFirebase.user.roles,
    stillCurrent,
    loadOrganization: async (id) => {
      const response = await edgeFirebase.startDocumentSnapshot('organizations', id)
      return response?.success ? edgeFirebase.data[`organizations/${id}`] : null
    },
  })
  if (!stillCurrent())
    return
  organizationStartupStatus.value = result.status
  if (result.id) {
    const selecting = edgeGlobal.setOrganization(result.id, edgeFirebase)
    edgeGlobal.getOrganizations(edgeFirebase).catch(error => console.warn('Could not load organizations', error))
    await selecting
  }
  else if (currentId) {
    edgeGlobal.edgeState.organizationDocPath = ''
    edgeGlobal.edgeState.currentOrganization = ''
  }
}, { immediate: true })
</script>

<template>
  <edge-auth-login
    v-if="props.type === 'login'"
    :providers="props.providers"
    :primary-button-classes="props.primaryButtonClasses"
    :secondary-button-classes="props.secondaryButtonClasses"
  >
    <slot />
  </edge-auth-login>
  <edge-auth-register
    v-else-if="props.type === 'register'"
    :single-organization="effectiveSingleOrganization"
    :registration-code="effectiveRegistrationCode"
    :title="props.title"
    :join-message="props.joinMessage"
    :providers="props.providers"
    :terms-links="props.termsLinks"
    :show-requested-org-id="props.showRequestedOrgId"
    :requested-org-id-label="props.requestedOrgIdLabel"
    :primary-button-classes="props.primaryButtonClasses"
    :secondary-button-classes="props.secondaryButtonClasses"
  >
    <slot />
  </edge-auth-register>
</template>

<style lang="scss" scoped>

</style>
