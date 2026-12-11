<script setup>
import { useEdgeCmsDialogPositionFix } from '~/edge/composables/useEdgeCmsDialogPositionFix'

const route = useRoute()


const state = reactive({
  mounted: false,
})

useEdgeCmsDialogPositionFix()

const page = computed(() => {
  if (route.params?.page) {
    return route.params.page
  }
  return ''
})

const site = computed(() => {
  if (route.params?.site) {
    return route.params.site
  }
  return ''
})

definePageMeta({
  middleware: 'auth',
})

onMounted(() => {
  state.mounted = true
})
</script>

<template>
  <div
    v-if="edgeGlobal.edgeState.organizationDocPath && state.mounted"
    :class="page ? 'cms-site-page-layout min-h-0' : ''"
  >
    <edge-cms-site
      :site="site"
      :page="page"
    />
  </div>
</template>

<style scoped>
.cms-site-page-layout {
  overflow: hidden;
}

:global(.dropdown-uppercase:has(.cms-site-page-layout)) {
  height: 100dvh;
}
</style>
