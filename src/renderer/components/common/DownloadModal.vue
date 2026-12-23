<template>
  <material-modal :show="show" :bg-close="bgClose" :teleport="teleport" @close="handleClose">
    <main :class="$style.main">
      <h2>{{ info.name }}<br>{{ info.singer }}</h2>
      <base-btn v-for="quality in qualitys" :key="quality.type" :class="$style.btn" @click="handleClick(quality.type)">
        {{ getTypeName(quality.type) }}{{ quality.size && ` - ${quality.size.toUpperCase()}` }}
      </base-btn>
    </main>
  </material-modal>
</template>

<script>
import { qualityList } from '@renderer/store'
import { createDownloadTasks } from '@renderer/store/download/action'
import { updateListMusics } from '@renderer/store/list/action'
import { playInfo } from '@renderer/store/player/state'
import { appSetting } from '@renderer/store/setting'
import musicSdk from '@renderer/utils/musicSdk'
import { toOldMusicInfo } from '@common/utils/tools'
import { getQualityDisplayName } from '@renderer/utils/quality'
import { isQualitySupportedByList, mergeQualityDetail } from '@common/utils/quality'

// 下载弹层展示的可选档位（从高到低）；实际下载时若不支持会自动降级
const DOWNLOAD_QUALITYS = ['master', 'atmos_plus', 'atmos', 'hires', 'flac', '320k', '128k']
const detailFetchTasks = new Map()

export default {
  props: {
    show: {
      type: Boolean,
      default: false,
    },
    musicInfo: {
      type: [Object, null],
      required: true,
    },
    listId: {
      type: String,
      default: '',
    },
    bgClose: {
      type: Boolean,
      default: true,
    },
    teleport: {
      type: String,
      default: '#root',
    },
  },
  emits: ['update:show'],
  setup() {
    return {
      qualityList,
    }
  },
  data() {
    return {
      detailSizes: {},
      detailFetchedKey: '',
      detailFetchingKey: '',
    }
  },
  computed: {
    info() {
      return this.musicInfo || {}
    },
    musicKey() {
      return this.musicInfo ? `${this.musicInfo.source}_${this.musicInfo.id}` : ''
    },
    sourceQualityList() {
      if (!this.musicInfo) return []
      return this.qualityList?.[this.musicInfo.source] || []
    },
    qualitys() {
      const songQualitys = this.info.meta?._qualitys || {}
      const supported = DOWNLOAD_QUALITYS.filter(quality => this.checkSource(quality))
      return supported.map(quality => {
        const alias = quality == 'hires' ? 'flac24bit' : quality == 'flac24bit' ? 'hires' : null
        return {
          type: quality,
          size: songQualitys[quality]?.size || (alias && songQualitys[alias]?.size) || this.detailSizes[quality] || (alias && this.detailSizes[alias]) || '',
        }
      })
    },
  },
  watch: {
    musicKey() {
      this.detailSizes = {}
      this.detailFetchedKey = ''
      this.detailFetchingKey = ''
    },
    show: {
      immediate: false,
      handler(show) {
        if (show) void this.fetchQualityDetail()
      },
    },
  },
  methods: {
    async fetchQualityDetail() {
      const musicInfo = this.musicInfo
      const key = this.musicKey
      if (!musicInfo || !key) return
      if (this.detailFetchedKey === key) return
      if (this.detailFetchingKey === key) return detailFetchTasks.get(key)
      const getQualityDetail = musicSdk[musicInfo.source]?.getQualityDetail
      if (!getQualityDetail) return
      this.detailSizes = {}
      this.detailFetchingKey = key
      const task = Promise.resolve()
        .then(() => getQualityDetail(toOldMusicInfo(musicInfo)))
        .then(({ types }) => {
          const sizes = {}
          for (const item of types ?? []) {
            if (item.size) sizes[item.type] = item.size
          }
          if (this.musicKey === key) this.detailSizes = sizes
          const changed = mergeQualityDetail(musicInfo, types)
          if (changed) {
            const listId = this.listId || (playInfo.playerListId && playInfo.playerListId != 'download' ? playInfo.playerListId : '')
            if (listId) void updateListMusics([{ id: listId, musicInfo }])
          }
          if (this.musicKey === key) this.detailFetchedKey = key
        })
        .catch(err => {
          console.debug('get download quality detail failed:', err)
        })
        .finally(() => {
          detailFetchTasks.delete(key)
          if (this.detailFetchingKey === key) this.detailFetchingKey = ''
        })
      detailFetchTasks.set(key, task)
      return task
    },
    async handleClick(quality) {
      await this.fetchQualityDetail()
      void createDownloadTasks([this.musicInfo], quality, this.listId)
      this.handleClose()
    },
    handleClose() {
      this.$emit('update:show', false)
    },
    getTypeName(quality) {
      return getQualityDisplayName(quality)
    },
    checkSource(quality) {
      // wy 带 cookie 时任何档位都可尝试（服务端会按账号权限返回实际可下载的档位）
      if (this.musicInfo?.source == 'wy' && appSetting['common.wy_cookie'].trim()) return true
      // 音源未声明支持列表时按全档位兜底，下载时会自动降级；
      // 仅声明最高档位的聚合音源也会被视为支持其下所有档位
      return isQualitySupportedByList(quality, this.sourceQualityList)
    },
  },
}
</script>


<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.main {
  padding: 15px;
  max-width: 400px;
  min-width: 200px;
  display: flex;
  flex-flow: column nowrap;
  justify-content: center;
  h2 {
    font-size: 13px;
    color: var(--color-font);
    line-height: 1.3;
    text-align: center;
    margin-bottom: 15px;
  }
}

.btn {
  display: block;
  margin-bottom: 15px;
  &:last-child {
    margin-bottom: 0;
  }
}

</style>
