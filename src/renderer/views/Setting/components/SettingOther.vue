<template lang="pug">
dt#other {{ $t('setting__other') }}
dd
  div
    .gap-top
      base-checkbox(id="setting_transparent_window" :model-value="appSetting['common.transparentWindow']" :label="$t('setting__other_transparent_window')" @update:model-value="updateSetting({'common.transparentWindow': $event})")
      svg-icon(class="help-icon" name="help-circle-outline" :aria-label="$t('setting__other_transparent_window_tip')")

dd
  h3#other_tray_theme {{ $t('setting__other_tray_theme') }}
  div
    base-checkbox.gap-left(
      v-for="item in trayThemeList" :id="'setting_tray_theme_' + item.id" :key="item.id" :model-value="appSetting['tray.themeId']" name="setting_tray_theme"
      need :label="item.label" :value="item.id" @update:model-value="updateSetting({'tray.themeId': $event})")
dd
  h3#other_resource_cache
    | {{ $t('setting__other_resource_cache') }}
    svg-icon(class="help-icon" name="help-circle-outline" :aria-label="$t('setting__other_resource_cache_tip')")
  div
    .p
      | {{ $t('setting__other_web_cache_label') }}
      span.auto-hidden {{ webCacheSize }}
    .p
      | {{ $t('setting__other_audio_cache_label') }}
      span.auto-hidden {{ audioCacheSize }}
    .p
      | {{ $t('setting__other_audio_cache_limit_label') }}
      span.auto-hidden
        base-selection(
          :list="audioCacheLimitList"
          :model-value="appSetting['common.audioCacheLimit']"
          item-key="value"
          item-name="label"
          style="--selection-width: 150px;"
          @update:model-value="handleAudioCacheLimitChange")
    .p
      base-btn.btn(min :disabled="isDisabledWebCacheClear" @click="handleClearWebCache") {{ $t('setting__other_web_cache_clear_btn') }}
      base-btn.btn(min :disabled="isDisabledAudioCacheClear" @click="handleClearAudioCache") {{ $t('setting__other_audio_cache_clear_btn') }}

dd
  h3#other_other_source {{ $t('setting__other_other_cache') }}
  div
    .p
      | {{ $t('setting__other_other_source_label') }}
      span.auto-hidden {{ otherSourceCount }}
    .p
      | {{ $t('setting__other_music_url_label') }}
      span.auto-hidden {{ musicUrlCount }}
    .p
      | {{ $t('setting__other_lyric_raw_label') }}
      span.auto-hidden {{ lyricRawCount }}
    .p
      | {{ $t('setting__other_music_quality_label') }}
      span.auto-hidden {{ musicQualityCount }}
    .p
      | {{ $t('setting__other_memory_cache_label') }}
      span.auto-hidden {{ memoryCacheCount }}
    .p
      base-btn.btn(min :disabled="isDisabledOtherSourceCacheClear" @click="handleClearOtherSourceCache") {{ $t('setting__other_other_source_clear_btn') }}
      base-btn.btn(min :disabled="isDisabledMusicUrlCacheClear" @click="handleClearMusicUrlCache") {{ $t('setting__other_music_url_clear_btn') }}
      base-btn.btn(min :disabled="isDisabledLyricRawCacheClear" @click="handleClearLyricRawCache") {{ $t('setting__other_lyric_raw_clear_btn') }}
    .p
      base-btn.btn(min :disabled="isDisabledMusicQualityCacheClear" @click="handleClearMusicQualityCache") {{ $t('setting__other_music_quality_clear_btn') }}
      base-btn.btn(min :disabled="isDisabledMemoryCacheClear" @click="handleClearMemoryCache") {{ $t('setting__other_memory_cache_clear_btn') }}

dd
  h3#other_lyric_edited {{ $t('setting__other_dislike_list') }}
  div
    .p
      | {{ $t('setting__other_dislike_list_label') }}
      span.auto-hidden {{ dislikeRuleCount }}
    .p
      base-btn.btn(min @click="isShowDislikeList = true") {{ $t('setting__other_dislike_list_show_btn') }}
  DislikeListModal(v-model="isShowDislikeList")

dd
  h3#other_lyric_edited {{ $t('setting__other_lyric_edited_cache') }}
  div
    .p
      | {{ $t('setting__other_lyric_edited_label') }}
      span.auto-hidden {{ lyricEditedCount }}
    .p
      base-btn.btn(min :disabled="isDisabledLyricEditedCacheClear" @click="handleClearLyricEditedCache") {{ $t('setting__other_lyric_edited_clear_btn') }}

dd
  h3#other_lyric_edited {{ $t('setting__other_listdata') }}
  div
    .p
      base-btn.btn(min @click="handleClearListData") {{ $t('setting__other_listdata_clear_btn') }}

</template>

<script>
import { ref, computed } from '@common/utils/vueTools'
import {
  getWebCacheSize, clearWebCache,
  getAudioCacheSize, clearAudioCache, trimAudioCache,
  getOtherSourceCount, clearOtherSource,
  getMusicUrlCount, clearMusicUrl,
  getLyricRawCount, clearLyricRaw,
  getLyricEditedCount, clearLyricEdited,
  getMusicQualityCacheCount, clearMusicQualityCache,
} from '@renderer/utils/ipc'
import { clearMemoryCaches, clearMemoryCache, getMemoryCacheCount } from '@renderer/utils/memoryCacheRegistry'
import { sizeFormate } from '@common/utils/common'
import { dialog } from '@renderer/plugins/Dialog'
import { useI18n } from '@renderer/plugins/i18n'
import { appSetting, updateSetting } from '@renderer/store/setting'
import { overwriteListFull } from '@renderer/store/list/listManage'
import { dislikeRuleCount } from '@renderer/store/dislikeList'
import DislikeListModal from './DislikeListModal.vue'
import { TRAY_AUTO_ID } from '@common/constants'

export default {
  name: 'SettingOther',
  components: {
    DislikeListModal,
  },
  setup() {
    const t = useI18n()

    const trayThemeList = computed(() => {
      return [
        { id: 0, name: 'native', label: t('setting__other_tray_theme_native') },
        { id: 2, name: 'black', label: t('setting__other_tray_theme_black') },
        { id: 1, name: 'origin', label: t('setting__other_tray_theme_origin') },
        { id: TRAY_AUTO_ID, name: 'auto', label: t('setting__other_tray_theme_auto') },
      ]
    })

    const webCacheSize = ref('0 B')
    const isDisabledWebCacheClear = ref(false)
    const refreshWebCacheSize = () => {
      void getWebCacheSize().then(size => {
        webCacheSize.value = sizeFormate(size)
      }).catch(() => {})
    }
    const handleClearWebCache = async() => {
      if (!await dialog.confirm({
        message: t('setting__other_web_cache_clear_confirm'),
        cancelButtonText: t('cancel_button_text'),
        confirmButtonText: t('setting__other_resource_cache_confirm'),
      })) return
      isDisabledWebCacheClear.value = true
      try {
        await clearWebCache()
      } finally {
        isDisabledWebCacheClear.value = false
        refreshWebCacheSize()
      }
    }
    refreshWebCacheSize()

    const audioCacheSize = ref('0 B')
    const isDisabledAudioCacheClear = ref(false)
    const refreshAudioCacheSize = () => {
      void getAudioCacheSize().then(size => {
        audioCacheSize.value = sizeFormate(size)
      }).catch(() => {})
    }
    const handleClearAudioCache = async() => {
      if (!await dialog.confirm({
        message: t('setting__other_audio_cache_clear_confirm'),
        cancelButtonText: t('cancel_button_text'),
        confirmButtonText: t('setting__other_resource_cache_confirm'),
      })) return
      isDisabledAudioCacheClear.value = true
      try {
        const failed = await clearAudioCache()
        refreshAudioCacheSize()
        if (failed > 0) {
          void dialog({
            message: t('setting__other_audio_cache_clear_partial', { count: failed }),
            confirmButtonText: t('alert_button_text'),
          })
        }
      } finally {
        isDisabledAudioCacheClear.value = false
        refreshAudioCacheSize()
      }
    }
    refreshAudioCacheSize()

    const audioCacheLimitList = computed(() => [
      { value: 512, label: '512 MB' },
      { value: 1024, label: '1 GB' },
      { value: 2048, label: '2 GB' },
      { value: 4096, label: '4 GB' },
      { value: 8192, label: '8 GB' },
      { value: 10240, label: '10 GB' },
      { value: 0, label: t('setting__other_audio_cache_limit_unlimited') },
    ])
    let audioCacheLimitTaskId = 0
    const handleAudioCacheLimitChange = async(value) => {
      updateSetting({ 'common.audioCacheLimit': value })
      const taskId = ++audioCacheLimitTaskId
      isDisabledAudioCacheClear.value = true
      try {
        const result = await trimAudioCache(value)
        if (taskId !== audioCacheLimitTaskId) return
        refreshAudioCacheSize()
        const currentSize = await getAudioCacheSize().catch(() => 0)
        if (taskId !== audioCacheLimitTaskId) return
        const pendingProtected = value > 0 && currentSize > value * 1024 * 1024
        if (result.removedCount > 0 || pendingProtected) {
          let message = result.removedCount > 0
            ? t('setting__other_audio_cache_trim_result', { count: result.removedCount, size: sizeFormate(result.freedBytes) })
            : ''
          if (pendingProtected) {
            const pendingText = t('setting__other_audio_cache_trim_pending')
            message = message ? `${message} ${pendingText}` : pendingText
          }
          void dialog({
            message,
            confirmButtonText: t('alert_button_text'),
          })
        }
      } catch (err) {
        console.error('trim audio cache failed:', err)
      } finally {
        if (taskId === audioCacheLimitTaskId) {
          isDisabledAudioCacheClear.value = false
          refreshAudioCacheSize()
        }
      }
    }

    const otherSourceCount = ref(0)
    const isDisabledOtherSourceCacheClear = ref(false)
    const refreshOtherSourceCount = () => {
      void getOtherSourceCount().then(count => {
        otherSourceCount.value = count
      }).catch(() => {})
    }
    const handleClearOtherSourceCache = async() => {
      isDisabledOtherSourceCacheClear.value = true
      try {
        await clearOtherSource()
      } finally {
        isDisabledOtherSourceCacheClear.value = false
        refreshOtherSourceCount()
      }
    }
    refreshOtherSourceCount()


    const musicUrlCount = ref(0)
    const isDisabledMusicUrlCacheClear = ref(false)
    const memoryCacheCount = ref(0)
    const refreshMusicUrlCount = () => {
      void getMusicUrlCount().then(count => {
        musicUrlCount.value = count
      }).catch(() => {})
    }
    const refreshMemoryCacheCount = () => {
      memoryCacheCount.value = getMemoryCacheCount()
    }
    const handleClearMusicUrlCache = async() => {
      isDisabledMusicUrlCacheClear.value = true
      try {
        await clearMusicUrl()
        // 同步清理网易云 Cookie URL 短时缓存、搜索/详情等内存缓存
        clearMemoryCaches()
      } finally {
        isDisabledMusicUrlCacheClear.value = false
        refreshMusicUrlCount()
        refreshMemoryCacheCount()
      }
    }
    refreshMusicUrlCount()

    const musicQualityCount = ref(0)
    const isDisabledMusicQualityCacheClear = ref(false)
    const refreshMusicQualityCount = () => {
      void getMusicQualityCacheCount().then(count => {
        musicQualityCount.value = count
      }).catch(() => {})
    }
    const handleClearMusicQualityCache = async() => {
      isDisabledMusicQualityCacheClear.value = true
      try {
        await clearMusicQualityCache()
        clearMemoryCache('music-quality-detail')
      } finally {
        isDisabledMusicQualityCacheClear.value = false
        refreshMusicQualityCount()
        refreshMemoryCacheCount()
      }
    }
    refreshMusicQualityCount()

    const isDisabledMemoryCacheClear = ref(false)
    const handleClearMemoryCache = async() => {
      isDisabledMemoryCacheClear.value = true
      try {
        clearMemoryCaches()
      } finally {
        isDisabledMemoryCacheClear.value = false
        refreshMemoryCacheCount()
      }
    }
    refreshMemoryCacheCount()

    const isShowDislikeList = ref(false)

    const lyricRawCount = ref(0)
    const isDisabledLyricRawCacheClear = ref(false)
    const refreshLyricRawCount = () => {
      void getLyricRawCount().then(count => {
        lyricRawCount.value = count
      }).catch(() => {})
    }
    const handleClearLyricRawCache = async() => {
      isDisabledLyricRawCacheClear.value = true
      try {
        await clearLyricRaw()
      } finally {
        isDisabledLyricRawCacheClear.value = false
        refreshLyricRawCount()
      }
    }
    refreshLyricRawCount()


    const lyricEditedCount = ref(0)
    const isDisabledLyricEditedCacheClear = ref(false)
    const refreshLyricEditedCount = () => {
      void getLyricEditedCount().then(count => {
        lyricEditedCount.value = count
      }).catch(() => {})
    }
    const handleClearLyricEditedCache = async() => {
      if (!await dialog.confirm({
        message: t('setting__other_lyric_edited_clear_tip_confirm'),
        cancelButtonText: t('cancel_button_text'),
        confirmButtonText: t('setting__other_resource_cache_confirm'),
      })) return
      isDisabledLyricEditedCacheClear.value = true
      try {
        await clearLyricEdited()
      } finally {
        isDisabledLyricEditedCacheClear.value = false
        refreshLyricEditedCount()
      }
    }
    refreshLyricEditedCount()

    const handleClearListData = async() => {
      if (!await dialog.confirm({
        message: t('setting__other_listdata_clear_tip_confirm'),
        cancelButtonText: t('cancel_button_text'),
        confirmButtonText: t('setting__other_resource_cache_confirm'),
      })) return
      void overwriteListFull({
        defaultList: [],
        loveList: [],
        userList: [],
        tempList: [],
      })
    }

    return {
      appSetting,
      updateSetting,
      trayThemeList,

      webCacheSize,
      isDisabledWebCacheClear,
      handleClearWebCache,

      audioCacheSize,
      audioCacheLimitList,
      handleAudioCacheLimitChange,
      isDisabledAudioCacheClear,
      handleClearAudioCache,

      otherSourceCount,
      isDisabledOtherSourceCacheClear,
      handleClearOtherSourceCache,

      musicUrlCount,
      isDisabledMusicUrlCacheClear,
      handleClearMusicUrlCache,

      musicQualityCount,
      isDisabledMusicQualityCacheClear,
      handleClearMusicQualityCache,

      memoryCacheCount,
      isDisabledMemoryCacheClear,
      handleClearMemoryCache,

      dislikeRuleCount,
      isShowDislikeList,

      lyricRawCount,
      isDisabledLyricRawCacheClear,
      handleClearLyricRawCache,

      lyricEditedCount,
      isDisabledLyricEditedCacheClear,
      handleClearLyricEditedCache,

      handleClearListData,
    }
  },
}
</script>
