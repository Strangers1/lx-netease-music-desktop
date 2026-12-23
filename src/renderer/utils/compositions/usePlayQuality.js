import { computed, ref } from '@common/utils/vueTools'
import { useI18n } from '@renderer/plugins/i18n'
import { qualityList } from '@renderer/store'
import { appSetting, updateSetting } from '@renderer/store/setting'
import { isPlay, playMusicInfo } from '@renderer/store/player/state'
import { setAllStatus } from '@renderer/store/player/action'
import { getMusicUrl } from '@renderer/core/music'
import { getPlayQuality, getPlayQualityBySource } from '@renderer/core/music/utils'
import { getCurrentTime, setCurrentTime, setPlay, setResource } from '@renderer/plugins/player'
import musicSdk from '@renderer/utils/musicSdk'
import { toOldMusicInfo } from '@common/utils/tools'
import { hasQuality } from '@common/utils/quality'
import { getQualityBadge, getQualityLabel } from '@renderer/utils/quality'

// 音质档位从高到低（切换弹层按此顺序展示）
const QUALITYS_DESC = ['master', 'atmos_plus', 'atmos', 'hires', 'flac', 'wav', 'ape', '320k', '192k', '128k']

// 播放栏按钮与菜单共用的配色 class
export const QUALITY_BADGE_CLASS = {
  master: 'badgeMaster',
  atmos_plus: 'badgeAtmosPlus',
  atmos: 'badgeAtmos',
  hires: 'badgeHires',
  flac24bit: 'badgeHires',
  flac: 'badgeSq',
  wav: 'badgeSq',
  ape: 'badgeSq',
  '320k': 'badgeHq',
  '192k': 'badgeNormal',
  '128k': 'badgeNormal',
}

// 当前歌曲的音质覆盖，仅在当前歌曲生效；换歌后回落到全局设置
const qualityOverride = ref(null)
const isSwitching = ref(false)
// 音质详情懒取的版本号：拉取完成后自增，触发选项列表重算
const qualityDetailVersion = ref(0)
const qualityDetailFetching = new Set()
const qualityDetailFetched = new Set()

const aliasOf = quality => quality == 'hires' ? 'flac24bit' : quality == 'flac24bit' ? 'hires' : null
const isSameQuality = (a, b) => a == b || (!!a && aliasOf(a) == b)

const getQualityDetailOf = (qualitys, quality) => {
  if (!qualitys) return null
  const alias = aliasOf(quality)
  return qualitys[quality] ?? (alias ? qualitys[alias] : null) ?? null
}

const isSwitchable = musicInfo => !!musicInfo && !('progress' in musicInfo) && musicInfo.source != 'local'

const isSupportedBySource = (source, quality) => {
  const list = qualityList.value?.[source]
  if (!list?.length) return true
  const alias = aliasOf(quality)
  return list.includes(quality) || (!!alias && list.includes(alias))
}

export default () => {
  const currentQuality = computed(() => {
    const musicInfo = playMusicInfo.musicInfo
    if (!isSwitchable(musicInfo)) return ''
    const override = qualityOverride.value
    if (override && override.id == musicInfo.id) return override.quality
    return getPlayQuality(getPlayQualityBySource(musicInfo), musicInfo)
  })

  const makeOption = (quality, active, size = '') => ({
    value: quality,
    label: getQualityLabel(quality),
    badge: getQualityBadge(quality),
    badgeClass: QUALITY_BADGE_CLASS[quality] ?? 'badgeNormal',
    size: size || '',
    active,
  })

  const qualityOptions = computed(() => {
    // 依赖版本号，音质详情拉取完成后重新计算选项
    const detailVersion = qualityDetailVersion.value
    const musicInfo = playMusicInfo.musicInfo
    if (!isSwitchable(musicInfo)) return []

    const current = currentQuality.value
    const songQualitys = musicInfo.meta?._qualitys
    const hasSongQualitys = !!songQualitys && Object.keys(songQualitys).length > 0

    // 缺少音质元数据时只展示当前档位，不把不存在的音质列给用户
    if (!hasSongQualitys) {
      return current ? [makeOption(current, true)] : []
    }

    const options = QUALITYS_DESC
      .filter(quality => detailVersion >= 0 && (isSameQuality(quality, current) || hasQuality(songQualitys, quality)) && isSupportedBySource(musicInfo.source, quality))
      .map(quality => {
        const detail = getQualityDetailOf(songQualitys, quality)
        return makeOption(quality, isSameQuality(quality, current), detail?.size)
      })
    if (current && !options.some(option => isSameQuality(option.value, current))) {
      const detail = getQualityDetailOf(songQualitys, current)
      options.unshift(makeOption(current, true, detail?.size))
    }
    return options
  })

  // 打开菜单时后台补全歌曲的高音质元数据
  const ensureQualityDetail = async() => {
    const musicInfo = playMusicInfo.musicInfo
    if (!isSwitchable(musicInfo)) return
    if (qualityDetailFetched.has(musicInfo.id) || qualityDetailFetching.has(musicInfo.id)) return
    const getQualityDetail = musicSdk[musicInfo.source]?.getQualityDetail
    if (!getQualityDetail) return
    qualityDetailFetching.add(musicInfo.id)
    try {
      const { types } = await getQualityDetail(toOldMusicInfo(musicInfo))
      if (types?.length) {
        qualityDetailFetched.add(musicInfo.id)
        const meta = musicInfo.meta
        if (!meta._qualitys) meta._qualitys = {}
        if (!Array.isArray(meta.qualitys)) meta.qualitys = []
        for (const item of types) {
          if (!item?.type) continue
          const alias = aliasOf(item.type)
          if (alias && !meta._qualitys[alias]) meta._qualitys[alias] = item
          if (hasQuality(meta._qualitys, item.type)) {
            // 已有档位但缺少 hash/size 时用详情补全
            if (!meta._qualitys[item.type]) meta._qualitys[item.type] = item
            continue
          }
          meta._qualitys[item.type] = item
          if (!meta.qualitys.some(quality => quality.type == item.type)) {
            meta.qualitys.push(item)
          }
        }
      }
    } catch (err) {
      // 拉取失败不阻塞菜单，下次打开再试
      console.debug('get quality detail failed:', err)
    } finally {
      qualityDetailFetching.delete(musicInfo.id)
      qualityDetailVersion.value++
    }
  }

  const t = useI18n()
  const switchQuality = async quality => {
    const musicInfo = playMusicInfo.musicInfo
    if (!isSwitchable(musicInfo) || isSwitching.value) return
    if (isSameQuality(quality, currentQuality.value)) return

    isSwitching.value = true
    const prevOverride = qualityOverride.value
    const seekTime = getCurrentTime()
    const wasPlaying = isPlay.value

    try {
      setAllStatus(typeof t === 'function' ? t('player__loading') : '')

      // 先尝试命中缓存链接，未命中再强制刷新样式
      let url = await getMusicUrl({ musicInfo, quality, isRefresh: false, allowToggleSource: false })
      if (!url) url = await getMusicUrl({ musicInfo, quality, isRefresh: true, allowToggleSource: false })
      if (!url) throw new Error('empty url')

      qualityOverride.value = { id: musicInfo.id, quality }
      setResource(url)
      if (seekTime > 0) setCurrentTime(seekTime)
      if (wasPlaying) setPlay()

      updateSetting({ 'player.playQuality': quality })
      // 同步音源优先音质，避免下次切歌又回到旧档位
      const bySource = { ...(appSetting['player.playQualityBySource'] ?? {}) }
      bySource[musicInfo.source] = quality
      updateSetting({ 'player.playQualityBySource': bySource })
    } catch (err) {
      qualityOverride.value = prevOverride
      if (wasPlaying) setPlay()
      setAllStatus('')
      console.error('switch play quality failed', err)
    } finally {
      isSwitching.value = false
    }
  }

  return {
    currentQuality,
    qualityOptions,
    isSwitching,
    ensureQualityDetail,
    switchQuality,
  }
}
