<template lang="pug">
dd
  h3 {{ $t('setting__sync_webdav') }}
  div
    .p
      base-checkbox(id="setting_sync_webdav_auto_sync" :model-value="isAutoSync" :label="$t('setting__sync_webdav_enable')" @update:model-value="handleUpdateAutoSync")

    .p(:class="$style.frequencyRow")
      span(:class="$style.frequencyLabel") {{ $t('setting__sync_webdav_frequency') }}
      base-selection(:model-value="appSetting['sync.webdav.autoSyncFrequency']" :list="frequencyList" item-key="value" item-name="label" @change="updateSetting({ 'sync.webdav.autoSyncFrequency': $event.value })")

    div(:class="$style.syncOptions")
      base-checkbox(v-for="option in syncOptionList" :id="`setting_sync_webdav_${option.key.replace(/\\./g, '_')}`" :key="option.key" :class="$style.syncOption" :model-value="appSetting[option.key]" :label="$t(option.label)" @update:model-value="updateSetting({ [option.key]: $event })")

    .p.gap-top
      .p.small {{ $t('setting__sync_webdav_url') }}
      div
        base-input(:class="$style.input" :model-value="appSetting['sync.webdav.url']" placeholder="https://example.com/webdav" @update:model-value="setWebDAVSetting('sync.webdav.url', $event)")

    .p
      .p.small {{ $t('setting__sync_webdav_username') }}
      div
        base-input(:class="$style.input" :model-value="appSetting['sync.webdav.username']" :placeholder="$t('setting__sync_webdav_username_tip')" @update:model-value="setWebDAVSetting('sync.webdav.username', $event)")

    .p
      .p.small {{ $t('setting__sync_webdav_password') }}
      div
        base-input(:class="$style.input" type="password" :model-value="appSetting['sync.webdav.password']" :placeholder="$t('setting__sync_webdav_password_tip')" @update:model-value="setWebDAVSetting('sync.webdav.password', $event)")

    .p
      .p.small {{ $t('setting__sync_webdav_path') }}
      div
        base-input(:class="$style.input" :model-value="appSetting['sync.webdav.path']" placeholder="/LX_Music/" @update:model-value="setWebDAVSetting('sync.webdav.path', $event)")

    .p.gap-top
      base-btn.btn(min :disabled="!hasUrl || isTesting" @click="handleTestConnection") {{ isTesting ? $t('setting__sync_webdav_testing') : $t('setting__sync_webdav_test') }}
      base-btn.btn(min :disabled="!hasUrl || isUploading" @click="handleUploadSelected") {{ isUploading ? $t('setting__sync_webdav_uploading') : $t('setting__sync_webdav_upload_selected') }}
      base-btn.btn(min :disabled="!hasUrl || isDownloading" @click="handleDownloadSelected") {{ isDownloading ? $t('setting__sync_webdav_downloading') : $t('setting__sync_webdav_download_selected') }}

    .p.small {{ $t('setting__sync_webdav_last_sync', { time: lastSyncTimeListsStr }) }}
</template>

<script>
import { computed, ref } from '@common/utils/vueTools'
import { dateFormat } from '@common/utils/common'
import { appSetting, updateSetting } from '@renderer/store/setting'
import { getUserApiList, sendSyncAction } from '@renderer/utils/ipc'
import { showToast } from '@renderer/utils/showToast'
import { dialog } from '@renderer/plugins/Dialog'
import { userApi } from '@renderer/store'

export default {
  name: 'SettingSyncWebDAV',
  setup() {
    const isTesting = ref(false)
    const isUploading = ref(false)
    const isDownloading = ref(false)

    const isAutoSync = computed(() => !!appSetting['sync.webdav.autoSync'])
    const hasUrl = computed(() => !!appSetting['sync.webdav.url'])

    const frequencyList = [
      { value: 'realtime', label: window.i18n.t('setting__sync_webdav_frequency_realtime') },
      { value: 'startup', label: window.i18n.t('setting__sync_webdav_frequency_startup') },
      { value: 'daily', label: window.i18n.t('setting__sync_webdav_frequency_daily') },
      { value: 'weekly', label: window.i18n.t('setting__sync_webdav_frequency_weekly') },
    ]

    const syncOptionList = [
      { key: 'sync.webdav.syncLists', label: 'setting__sync_webdav_sync_lists' },
      { key: 'sync.webdav.syncPlayStats', label: 'setting__sync_webdav_sync_play_stats' },
      { key: 'sync.webdav.syncDownloadTasks', label: 'setting__sync_webdav_sync_download_tasks' },
      { key: 'sync.webdav.syncSettings', label: 'setting__sync_webdav_sync_settings' },
      { key: 'sync.webdav.syncThemes', label: 'setting__sync_webdav_sync_themes' },
      { key: 'sync.webdav.syncImages', label: 'setting__sync_webdav_sync_images' },
      { key: 'sync.webdav.syncCookies', label: 'setting__sync_webdav_sync_cookies' },
    ]

    const lastSyncTimeListsStr = computed(() => {
      return appSetting['sync.webdav.lastSyncTimeLists']
        ? dateFormat(appSetting['sync.webdav.lastSyncTimeLists'])
        : window.i18n.t('setting__sync_webdav_never')
    })

    const setWebDAVSetting = (key, value) => {
      updateSetting({ [key]: value.trim() })
    }

    const handleUpdateAutoSync = (enabled) => {
      updateSetting({
        'sync.webdav.autoSync': enabled,
        'sync.webdav.enable': enabled,
      })
    }

    const hasSelected = () => {
      return !!(
        appSetting['sync.webdav.syncLists'] ||
        appSetting['sync.webdav.syncPlayStats'] ||
        appSetting['sync.webdav.syncDownloadTasks'] ||
        appSetting['sync.webdav.syncSettings'] ||
        appSetting['sync.webdav.syncThemes'] ||
        appSetting['sync.webdav.syncImages'] ||
        appSetting['sync.webdav.syncCookies']
      )
    }

    const runAction = async(action, loadingRef, successText) => {
      if (loadingRef.value) return
      loadingRef.value = true
      try {
        await sendSyncAction({ action })
        if (action == 'webdav_download_selected') userApi.list = await getUserApiList()
        showToast(successText)
      } catch (err) {
        showToast(`${window.i18n.t('setting__sync_webdav_failed')}: ${err?.message || err}`, 4000)
      } finally {
        loadingRef.value = false
      }
    }

    const confirmAction = async(message, action, loadingRef, successText) => {
      if (!hasSelected()) {
        showToast(window.i18n.t('setting__sync_webdav_no_selection'), 3000)
        return
      }
      const confirm = await dialog.confirm({
        message,
        confirmButtonText: window.i18n.t('confirm_button_text'),
      })
      if (!confirm) return
      await runAction(action, loadingRef, successText)
    }

    return {
      appSetting,
      updateSetting,
      isAutoSync,
      hasUrl,
      isTesting,
      isUploading,
      isDownloading,
      frequencyList,
      syncOptionList,
      lastSyncTimeListsStr,
      setWebDAVSetting,
      handleUpdateAutoSync,
      handleTestConnection() {
        void runAction('webdav_test_connection', isTesting, window.i18n.t('setting__sync_webdav_test_success'))
      },
      handleUploadSelected() {
        void confirmAction(window.i18n.t('setting__sync_webdav_upload_selected_confirm'), 'webdav_upload_selected', isUploading, window.i18n.t('setting__sync_webdav_upload_success'))
      },
      handleDownloadSelected() {
        void confirmAction(window.i18n.t('setting__sync_webdav_download_selected_confirm'), 'webdav_download_selected', isDownloading, window.i18n.t('setting__sync_webdav_download_success'))
      },
    }
  },
}
</script>

<style lang="less" module>
.input {
  min-width: 380px;
}

.frequencyRow {
  display: flex;
  align-items: center;
}

.frequencyLabel {
  margin-right: 12px;
  font-size: 12px;
  opacity: .8;
}

.syncOptions {
  display: grid;
  grid-template-columns: repeat(2, minmax(180px, max-content));
  column-gap: 32px;
  row-gap: 6px;
  margin: 8px 0 12px 10px;
}

.syncOption {
  min-height: 24px;
}
</style>
