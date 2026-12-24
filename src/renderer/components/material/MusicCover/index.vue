<template>
  <img
    v-if="displaySrc"
    :src="displaySrc"
    :alt="alt"
    loading="lazy"
    decoding="async"
    :class="[ { [$style.loaded]: loaded }, $style.coverImg ]"
    @load="handleLoad"
    @error="handleError"
  >
  <span v-else :class="$style.placeholder" aria-hidden="true">♪</span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from '@common/utils/vueTools'
import { getMusicCoverThumbnail } from '@renderer/utils/cover'

const props = withDefaults(defineProps<{
  src?: string
  source?: string
  alt?: string
  size?: number
}>(), {
  src: '',
  source: '',
  alt: '',
  size: 160,
})

const failed = ref(false)
const useOriginal = ref(false)
const loaded = ref(false)

const originalSrc = computed(() => props.src || '')
const thumbnailSrc = computed(() => getMusicCoverThumbnail(originalSrc.value, props.source, props.size))
const displaySrc = computed(() => {
  if (!originalSrc.value || failed.value) return ''
  return useOriginal.value ? originalSrc.value : thumbnailSrc.value
})

watch(() => props.src, () => {
  failed.value = false
  useOriginal.value = false
  loaded.value = false
})

const handleLoad = () => {
  loaded.value = true
}

const handleError = () => {
  if (!useOriginal.value && thumbnailSrc.value && thumbnailSrc.value != originalSrc.value) {
    useOriginal.value = true
    loaded.value = false
    return
  }
  failed.value = true
}
</script>

<style lang="less" module>
.coverImg {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity .16s ease;
}

.loaded {
  opacity: 1;
}

.placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  background: var(--color-primary-alpha-900);
  color: var(--color-font-label);
  font-size: 1.4em;
  line-height: 1;
  user-select: none;
}
</style>
