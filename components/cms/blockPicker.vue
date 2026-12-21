<script setup>
import { Plus } from 'lucide-vue-next'
import { prepareCmsTemplateV2PickedBlock } from '../../composables/useCmsTemplateRuntimeMeta'
import { applyLibraryBlockIdentity } from '../../lib/cmsPickedBlock'
import { pickerTagOptions } from '../../lib/cmsBlockTags'
import { useCmsBlockTagList } from '../../composables/useCmsBlockTagList'
import { EVENT_REGISTRATION_BLOCK_TAG, createEventRegistrationBlock, isEventRegistrationPickerBlock } from '../../lib/cmsEventRegistrationBlock.mjs'

const props = defineProps({
  allowEventRegistration: Boolean,
  blockOverride: {
    type: Object,
    default: null,
  },
  theme: {
    type: Object,
    default: null,
  },
  listOnly: {
    type: Boolean,
    default: false,
  },
  siteId: {
    type: String,
    default: '',
  },
  viewportMode: {
    type: String,
    default: 'auto',
  },
  allowedTypes: {
    type: [String, Array],
    default: () => [],
  },
  renderContext: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['pick'])

const SHARED_PICKER_STATE = reactive({
  hostId: null,
  open: false,
  activeInstance: null,
  activeProps: {
    siteId: '',
    theme: null,
    viewportMode: 'auto',
    allowedTypes: [],
    allowEventRegistration: false,
    renderContext: null,
  },
  blocksLoaded: [],
  selectedTags: ['Quick Picks'],
})

const HANDLERS = new Map()
let blocksSnapshotStarted = false

const localState = reactive({
  open: false,
  blocksLoaded: [],
  selectedTags: ['Quick Picks'],
})

const isSharedMode = computed(() => !props.blockOverride && !props.listOnly)
const instanceId = Symbol('blockPicker')

const edgeFirebase = inject('edgeFirebase')

const activeState = computed(() => {
  return isSharedMode.value ? SHARED_PICKER_STATE : localState
})
const pickerState = activeState

const sheetOpen = computed({
  get: () => isSharedMode.value ? SHARED_PICKER_STATE.open : localState.open,
  set: (val) => {
    if (isSharedMode.value)
      SHARED_PICKER_STATE.open = val
    else
      localState.open = val
  },
})

const isSharedHost = computed(() => isSharedMode.value && SHARED_PICKER_STATE.hostId === instanceId)

const activeProps = computed(() => {
  if (isSharedMode.value)
    return SHARED_PICKER_STATE.activeProps
  return {
    siteId: props.siteId,
    theme: props.theme,
    viewportMode: props.viewportMode,
    allowedTypes: props.allowedTypes,
    allowEventRegistration: props.allowEventRegistration,
    renderContext: props.renderContext,
  }
})

const themeId = computed(() => {
  const siteId = activeProps.value.siteId
  if (!siteId)
    return null
  const site = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites`]?.[siteId]
  return site?.theme || null
})

const activeSiteId = computed(() => activeProps.value.siteId || '')
const pickerTheme = computed(() => activeProps.value.theme || null)
const pickerViewport = computed(() => activeProps.value.viewportMode || 'auto')
const pickerRenderContext = computed(() => activeProps.value.renderContext || null)

const normalizePreviewType = (value) => {
  return value === 'dark' ? 'dark' : 'light'
}

const previewSurfaceClass = (value) => {
  return normalizePreviewType(value) === 'light'
    ? 'bg-white text-black'
    : 'bg-neutral-950 text-neutral-50'
}

const normalizeBlockTypes = (value, { fallbackToPage = true } = {}) => {
  const hasExplicitTypeValue = !(
    value === undefined
    || value === null
    || value === ''
    || (Array.isArray(value) && value.length === 0)
  )
  const rawTypes = Array.isArray(value) ? value : [value]
  const normalized = rawTypes
    .map((typeValue) => {
      if (typeValue && typeof typeValue === 'object') {
        const objectValue = typeValue.name ?? typeValue.value ?? typeValue.title ?? typeValue.label ?? ''
        return String(objectValue || '')
      }
      return String(typeValue || '')
    })
    .map(typeValue => typeValue.trim().toLowerCase())
    .map((typeValue) => {
      if (typeValue === 'page')
        return 'Page'
      if (typeValue === 'post')
        return 'Post'
      return ''
    })
    .filter(Boolean)

  const uniqueNormalized = [...new Set(normalized)]
  if (!uniqueNormalized.length && fallbackToPage && !hasExplicitTypeValue)
    return ['Page']
  return uniqueNormalized
}

const blockOverridePreviewType = computed(() => {
  const directPreviewType = normalizePreviewType(props.blockOverride?.previewType)
  if (props.blockOverride?.previewType === 'light' || props.blockOverride?.previewType === 'dark')
    return directPreviewType

  const blockId = String(props.blockOverride?.blockId || '').trim()
  if (!blockId)
    return 'light'

  const savedPreviewType = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[blockId]?.previewType
  return normalizePreviewType(savedPreviewType)
})

const blockOverrideIsOverrideBlock = computed(() => {
  if (Object.prototype.hasOwnProperty.call(props.blockOverride || {}, 'isOverrideBlock'))
    return props.blockOverride?.isOverrideBlock === true

  const blockId = String(props.blockOverride?.blockId || '').trim()
  if (!blockId)
    return false

  return edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]?.[blockId]?.isOverrideBlock === true
})

const blocks = computed(() => {
  let blocks = []
  if (edgeFirebase?.data?.[`${edgeGlobal.edgeState.organizationDocPath}/blocks`]) {
    blocks = Object.values(edgeFirebase.data[`${edgeGlobal.edgeState.organizationDocPath}/blocks`])
  }
  if (themeId.value) {
    blocks = blocks.filter(block => block.themes && block.themes.includes(themeId.value))
  }
  const allowedTypes = normalizeBlockTypes(activeProps.value.allowedTypes, { fallbackToPage: false })
  if (allowedTypes.length) {
    blocks = blocks.filter((block) => {
      const blockTypes = normalizeBlockTypes(block?.type)
      return blockTypes.some(type => allowedTypes.includes(type))
    })
  }
  return activeProps.value.allowEventRegistration ? [...blocks, createEventRegistrationBlock()] : blocks
})

const filteredBlocks = computed(() => {
  const selected = pickerState.value.selectedTags
  if (!selected.length)
    return blocks.value

  return blocks.value.filter((block) => {
    const blockTags = Array.isArray(block.tags) ? block.tags : []
    return selected.some(tag => blockTags.includes(tag))
  })
})

async function ensureBlocksSnapshot() {
  if (blocksSnapshotStarted)
    return
  blocksSnapshotStarted = true
  await edgeFirebase.startSnapshot(`${edgeGlobal.edgeState.organizationDocPath}/blocks`)
}

// --- Begin: auto-size buttons to visual (scaled) height ---
const btnRefs = {}
const innerRefs = {}
let ro

function ensureObserver() {
  if (!ro) {
    ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const id = entry.target.getAttribute('data-block-id')
        const h = entry.target.getBoundingClientRect().height
        const btn = btnRefs[id]
        if (btn)
          btn.style.height = `${Math.ceil(h)}px`
      }
    })
  }
}

function setBtnRef(id, el) {
  if (el)
    btnRefs[id] = el
  else delete btnRefs[id]
}

function setInnerRef(id, el) {
  if (el) {
    innerRefs[id] = el
    ensureObserver()
    el.setAttribute('data-block-id', id)
    ro.observe(el)
  }
  else if (innerRefs[id]) {
    ro?.unobserve(innerRefs[id])
    delete innerRefs[id]
  }
}

function syncAllHeights() {
  for (const id in innerRefs) {
    const el = innerRefs[id]
    const h = el.getBoundingClientRect().height
    const btn = btnRefs[id]
    if (btn)
      btn.style.height = `${Math.ceil(h)}px`
  }
}

onBeforeUnmount(() => {
  ro?.disconnect()
})
// --- End: auto-size buttons to visual (scaled) height ---

// Make object-literal-ish configs JSON-parseable (handles: title: "Main Header")

// --- End robust tag parsing ---

watch(sheetOpen, async (open) => {
  if (open) {
    await nextTick()
    syncAllHeights()
  }
})

onBeforeMount(async () => {
  await ensureBlocksSnapshot()
})

onMounted(() => {
  HANDLERS.set(instanceId, block => emit('pick', block))
  if (isSharedMode.value && !SHARED_PICKER_STATE.hostId)
    SHARED_PICKER_STATE.hostId = instanceId
})

onBeforeUnmount(() => {
  HANDLERS.delete(instanceId)
  if (SHARED_PICKER_STATE.hostId === instanceId) {
    const next = HANDLERS.keys().next().value || null
    SHARED_PICKER_STATE.hostId = next
    if (!next)
      SHARED_PICKER_STATE.open = false
  }
})

const openPicker = () => {
  if (isSharedMode.value) {
    SHARED_PICKER_STATE.activeInstance = instanceId
    SHARED_PICKER_STATE.activeProps = {
      siteId: props.siteId,
      theme: props.theme,
      viewportMode: props.viewportMode,
      allowedTypes: props.allowedTypes,
      allowEventRegistration: props.allowEventRegistration,
      renderContext: props.renderContext,
    }
    if (!SHARED_PICKER_STATE.hostId)
      SHARED_PICKER_STATE.hostId = instanceId
    sheetOpen.value = true
  }
  else {
    sheetOpen.value = true
  }
}

const chooseBlock = (block) => {
  let blockModelData = edgeGlobal.dupObject(block)

  if (blockModelData?.synced && activeSiteId.value) {
    console.log('Original block data:', blockModelData)
    const pages = edgeFirebase.data?.[`${edgeGlobal.edgeState.organizationDocPath}/sites/${activeSiteId.value}/pages`] || {}
    const pageEntries = Object.entries(pages)
    for (const [pageId, pageData] of pageEntries) {
      console.log('Checking page for synced block data:', pageId, pageData)
      if (pageData.content && Array.isArray(pageData.content)) {
        for (const pageBlock of pageData.content) {
          if (pageBlock.blockId === block.docId) {
            blockModelData = edgeGlobal.dupObject(pageBlock)
            break
          }
        }
      }
      if (pageData.postContent && Array.isArray(pageData.postContent)) {
        for (const pageBlock of pageData.postContent) {
          if (pageBlock.blockId === block.docId) {
            blockModelData = edgeGlobal.dupObject(pageBlock)
            break
          }
        }
      }
    }
  }
  if (isEventRegistrationPickerBlock(block))
    delete blockModelData.docId
  else
    applyLibraryBlockIdentity(blockModelData, block)
  delete blockModelData.previewType
  prepareCmsTemplateV2PickedBlock(blockModelData)
  console.log('Chosen block:', blockModelData)
  if (isSharedMode.value) {
    const handler = HANDLERS.get(SHARED_PICKER_STATE.activeInstance)
    handler?.(blockModelData)
    sheetOpen.value = false
  }
  else {
    emit('pick', blockModelData)
    sheetOpen.value = false
  }
}
const loadingRender = (content) => {
  content = content.replaceAll('{{loading}}', '')
  content = content.replaceAll('{{loaded}}', 'hidden')
  return content
}

const blockLoaded = (isLoading, index) => {
  if (!isLoading && !pickerState.value.blocksLoaded.includes(index)) {
    pickerState.value.blocksLoaded.push(index)
  }
}

// Quick Picks first (the picker opens on it); with an organization tag list,
// the listed tags blocks carry, in list order.
const blockTagList = useCmsBlockTagList()
const getTagsFromBlocks = computed(() => {
  const tags = pickerTagOptions(blockTagList.value, blocks.value)
  if (activeProps.value.allowEventRegistration && !tags.some(tag => tag.name === EVENT_REGISTRATION_BLOCK_TAG))
    return [...tags, { name: EVENT_REGISTRATION_BLOCK_TAG, title: EVENT_REGISTRATION_BLOCK_TAG }]
  return tags
})

const hasActiveFilters = computed(() => pickerState.value.selectedTags.length > 0)

watch(getTagsFromBlocks, (tags) => {
  const available = new Set(tags.map(tag => tag.name))
  const filtered = pickerState.value.selectedTags.filter(tag => available.has(tag))
  if (filtered.length !== pickerState.value.selectedTags.length)
    pickerState.value.selectedTags = filtered
})

const toggleTag = (tag) => {
  pickerState.value.selectedTags = []
  pickerState.value.selectedTags.push(tag)
}

const clearTagFilters = () => {
  pickerState.value.selectedTags = []
}
</script>

<template>
  <div v-if="props.blockOverride" class="pointer-events-none relative" :class="previewSurfaceClass(blockOverridePreviewType)">
    <edge-cms-override-block-badge :is-override-block="blockOverrideIsOverrideBlock" />
    <edge-cms-block-api
      :content="props.blockOverride.content"
      :template-version="props.blockOverride.templateVersion"
      :template="props.blockOverride.template"
      :schema="props.blockOverride.schema"
      :data-sources="props.blockOverride.dataSources"
      :values="props.blockOverride.values"
      :meta="props.blockOverride.meta"
      :theme="pickerTheme"
      :site-id="activeSiteId"
      :viewport-mode="pickerViewport"
      :render-context="pickerRenderContext"
      :standalone-preview="true"
      @pending="blockLoaded($event, 'block')"
    />
      <edge-cms-block-render
        v-if="!pickerState.blocksLoaded.includes('block')"
        :content="loadingRender(props.blockOverride.content)"
        :template-version="props.blockOverride.templateVersion"
        :template="props.blockOverride.template"
        :schema="props.blockOverride.schema"
        :data-sources="props.blockOverride.dataSources"
        :values="props.blockOverride.values"
        :meta="props.blockOverride.meta"
        :theme="pickerTheme"
        :site-id="activeSiteId"
        :viewport-mode="pickerViewport"
        :render-context="pickerRenderContext"
        :standalone-preview="true"
      />
  </div>
  <div v-else-if="props.listOnly" class="p-6 h-[calc(100vh-50px)] overflow-hidden flex flex-col gap-4">
    <div v-if="getTagsFromBlocks.length" class="flex flex-wrap items-center gap-2 text-sm">
      <button
        v-for="tagOption in getTagsFromBlocks"
        :key="tagOption.name"
        type="button"
        class="px-3 py-1 rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-slate-300/70 dark:focus-visible:ring-offset-slate-950"
        :class="pickerState.selectedTags.includes(tagOption.name)
          ? 'border-slate-700 bg-slate-800 text-white shadow-sm dark:border-slate-200 dark:bg-slate-100 dark:text-slate-900'
          : 'border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-300 dark:hover:bg-slate-800'"
        @click="toggleTag(tagOption.name)"
      >
        {{ tagOption.title }}
      </button>
      <button
        v-if="hasActiveFilters"
        type="button"
        class="ml-auto rounded-full border border-transparent px-3 py-1 text-xs font-medium uppercase tracking-wide text-slate-500 transition-colors hover:border-slate-400/60 hover:text-slate-700 dark:text-slate-400 dark:hover:border-slate-500/60 dark:hover:text-slate-200"
        @click="clearTagFilters"
      >
        Clear filters
      </button>
    </div>
    <div class="space-y-4 overflow-y-auto pr-1">
      <template v-if="filteredBlocks.length">
        <template v-for="block in filteredBlocks" :key="block.docId">
          <button
            :ref="el => setBtnRef(block.docId, el)"
            type="button"
            class="p-0 text-left text-slate-500 border border-dashed border-border/70 hover:border-primary hover:ring-1 hover:ring-primary/40 cursor-pointer w-full overflow-hidden relative transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <edge-cms-override-block-badge :is-override-block="block.isOverrideBlock === true" />
            <div class="scale-wrapper">
              <div
                :ref="el => setInnerRef(block.docId, el)"
                class="scale-inner scale p-4 pointer-events-none"
                :class="previewSurfaceClass(block.previewType)"
                :data-block-id="block.docId"
              >
                <div class="text-4xl relative text-inherit text-center">
                  {{ block.name }}
                </div>
                <edge-cms-block-api :site-id="activeSiteId" :content="block.content" :template-version="block.templateVersion" :template="block.template" :schema="block.schema" :data-sources="block.dataSources" :theme="pickerTheme" :values="block.values" :meta="block.meta" :viewport-mode="pickerViewport" :render-context="pickerRenderContext" :standalone-preview="true" @pending="blockLoaded($event, block.docId)" />
                <edge-cms-block-render
                  v-if="!pickerState.blocksLoaded.includes(block.docId)"
                  :content="loadingRender(block.content)"
                  :template-version="block.templateVersion"
                  :template="block.template"
                  :schema="block.schema"
                  :data-sources="block.dataSources"
                  :values="block.values"
                  :meta="block.meta"
                  :theme="pickerTheme"
                  :viewport-mode="pickerViewport"
                  :render-context="pickerRenderContext"
                  :standalone-preview="true"
                />
              </div>
            </div>
          </button>
        </template>
      </template>
      <p v-else class="text-sm text-muted-foreground">
        No blocks match the selected tags yet.
      </p>
    </div>
  </div>
  <div v-else>
    <div class="flex justify-center items-center">
      <edge-shad-button
        class="!my-1  px-2 h-[24px] bg-secondary text-secondary-foreground hover:text-white"
        @click="openPicker"
      >
        <Plus class="w-4 h-4" />
      </edge-shad-button>
    </div>
    <Sheet v-if="!isSharedMode || isSharedHost" v-model:open="sheetOpen">
      <SheetContent side="left" class="w-full md:w-1/2 max-w-none sm:max-w-none max-w-2xl">
        <SheetHeader>
          <SheetTitle>Pick a Block</SheetTitle>
          <SheetDescription />
        </SheetHeader>

        <edge-shad-form>
          <div class="p-6 h-[calc(100vh-50px)] overflow-hidden flex flex-col gap-4">
            <span class="text-xs text-muted-foreground">Block Filter</span>
            <div v-if="getTagsFromBlocks.length" class="flex flex-wrap items-center gap-2 text-sm">
              <button
                v-for="tagOption in getTagsFromBlocks"
                :key="tagOption.name"
                type="button"
                class="px-3 py-1 rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-slate-300/70 dark:focus-visible:ring-offset-slate-950"
                :class="pickerState.selectedTags.includes(tagOption.name)
                  ? 'border-slate-700 bg-slate-800 text-white shadow-sm dark:border-slate-200 dark:bg-slate-100 dark:text-slate-900'
                  : 'border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-300 dark:hover:bg-slate-800'"
                @click="toggleTag(tagOption.name)"
              >
                {{ tagOption.title }}
              </button>
              <button
                v-if="hasActiveFilters"
                type="button"
                class="ml-auto rounded-full border border-transparent px-3 py-1 text-xs font-medium uppercase tracking-wide text-slate-500 transition-colors hover:border-slate-400/60 hover:text-slate-700 dark:text-slate-400 dark:hover:border-slate-500/60 dark:hover:text-slate-200"
                @click="clearTagFilters"
              >
                Clear filters
              </button>
            </div>
            <div class="space-y-4 overflow-y-auto pr-1">
              <template v-if="filteredBlocks.length">
                <template v-for="block in filteredBlocks" :key="block.docId">
                  <button
                    :ref="el => setBtnRef(block.docId, el)"
                    type="button"
                    class="p-0 text-left text-slate-500 border border-dashed border-border/70 hover:border-primary hover:ring-1 hover:ring-primary/40 cursor-pointer w-full overflow-hidden relative transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    @click="chooseBlock(block)"
                  >
                    <edge-cms-override-block-badge :is-override-block="block.isOverrideBlock === true" />
                    <div class="scale-wrapper">
                      <div
                :ref="el => setInnerRef(block.docId, el)"
                class="scale-inner scale p-4 pointer-events-none"
                :class="previewSurfaceClass(block.previewType)"
                :data-block-id="block.docId"
              >
                <div class="text-4xl relative text-inherit text-center">
                  {{ block.name }}
                </div>
                <edge-cms-block-api :site-id="activeSiteId" :content="block.content" :template-version="block.templateVersion" :template="block.template" :schema="block.schema" :data-sources="block.dataSources" :theme="pickerTheme" :values="block.values" :meta="block.meta" :viewport-mode="pickerViewport" :render-context="pickerRenderContext" :standalone-preview="true" @pending="blockLoaded($event, block.docId)" />
                <edge-cms-block-render
                  v-if="!pickerState.blocksLoaded.includes(block.docId)"
                  :content="loadingRender(block.content)"
                  :template-version="block.templateVersion"
                  :template="block.template"
                  :schema="block.schema"
                  :data-sources="block.dataSources"
                  :values="block.values"
                  :meta="block.meta"
                  :theme="pickerTheme"
                  :viewport-mode="pickerViewport"
                  :render-context="pickerRenderContext"
                  :standalone-preview="true"
                />
              </div>
            </div>
          </button>
                </template>
              </template>
              <p v-else class="text-sm text-muted-foreground">
                No blocks match the selected tags yet.
              </p>
            </div>
          </div>
        </edge-shad-form>
      </SheetContent>
    </Sheet>
  </div>
</template>

<style lang="scss">
.scale-wrapper {
  width: 100%;
  overflow: hidden;
  position: relative;
}
.scale-inner {
  transform-origin: top left;
  display: inline-block;
}
.scale {
  transform: scale(0.5);
  width: 200%; /* 100 / 0.25 */
}
</style>
