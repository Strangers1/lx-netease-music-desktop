import { computed, ref, watch } from '@common/utils/vueTools'
import { useI18n } from '@renderer/plugins/i18n'
import { qualityList } from '@renderer/store'
import { appSetting, updateSetting } from '@renderer/store/setting'
import { isPlay, playInfo, playMusicInfo, playedMusicQuality } from '@renderer/store/player/state'
import { setAllStatus } from '@renderer/store/player/action'
import { updateListMusics } from '@renderer/store/list/action'
import { getMusicUrl } from '@renderer/core/music'
import { getPlayQuality, getPlayQualityBySource } from '@renderer/core/music/utils'
import { getCurrentTime, setCurrentTime, setPlay, setResource } from '@renderer/plugins/player'
import musicSdk from '@renderer/utils/musicSdk'
import { toOldMusicInfo } from '@common/utils/tools'
import { hasQuality, isQualitySupportedByList, mergeQualityDetail } from '@common/utils/quality'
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

// 当前歌曲实际播放资源的音质记录在 playedMusicQuality，仅切换成功后更新；
// 换歌后旧记录不匹配 id，回落到全局/按源设置，与实际播放目标一致。
const isSwitching = ref(false)
// 音质详情懒取的版本号：拉取完成后自增，触发选项列表重算
const qualityDetailVersion = ref(0)
const qualityDetailFetching = new Set()
const qualityDetailFetched = new Set()
let settingQualityWatchInstalled = false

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
  return isQualitySupportedByList(quality, list)
}

export default () => {
  const currentQuality = computed(() => {
    const musicInfo = playMusicInfo.musicInfo
    if (!isSwitchable(musicInfo)) return ''
    const played = playedMusicQuality.value
    if (played && played.id == musicInfo.id) return played.quality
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
        const changed = mergeQualityDetail(musicInfo, types)
        if (changed) {
          const listId = playInfo.playerListId
          if (listId && listId != 'download') updateListMusics([{ id: listId, musicInfo }])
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
  const switchQuality = async(quality, { persistSetting = true } = {}) => {
    const musicInfo = playMusicInfo.musicInfo
    if (!isSwitchable(musicInfo) || isSwitching.value) return
    if (isSameQuality(quality, currentQuality.value)) return

    isSwitching.value = true
    const seekTime = getCurrentTime()
    const wasPlaying = isPlay.value

    try {
      setAllStatus(typeof t === 'function' ? t('player__loading') : '')

      let resolvedQuality = quality
      const onQuality = actualQuality => {
        if (actualQuality) resolvedQuality = actualQuality
      }
      // 先尝试命中缓存链接，未命中再强制刷新样式
      let url = await getMusicUrl({ musicInfo, quality, isRefresh: false, allowToggleSource: false, onQuality })
      if (!url) url = await getMusicUrl({ musicInfo, quality, isRefresh: true, allowToggleSource: false, onQuality })
      if (!url) throw new Error('empty url')

      playedMusicQuality.value = { id: musicInfo.id, quality: resolvedQuality }
      setResource(url)
      if (seekTime > 0) setCurrentTime(seekTime)
      if (wasPlaying) setPlay()

      if (persistSetting) {
        if (appSetting['player.playQualityMode'] === 'platform') {
          const bySource = { ...(appSetting['player.playQualityBySource'] ?? {}) }
          bySource[musicInfo.source] = quality
          updateSetting({ 'player.playQualityBySource': bySource })
        } else {
          updateSetting({ 'player.playQuality': quality })
        }
      }
    } catch (err) {
      // 切换失败时保持原来的播放资源与音质显示
      if (wasPlaying) setPlay()
      setAllStatus('')
      console.error('switch play quality failed', err)
    } finally {
      isSwitching.value = false
    }
  }

  // 设置页修改“优先播放的音质”或按音源音质时，正在播放的歌曲同步重新加载到新音质，
  // 避免播放栏显示新档位但实际音频仍是旧档位。
  if (!settingQualityWatchInstalled) {
    settingQualityWatchInstalled = true
    watch(
      () => [
        appSetting['player.playQuality'],
        appSetting['player.playQualityMode'],
        appSetting['player.playQualityBySource'],
      ],
      () => {
        const musicInfo = playMusicInfo.musicInfo
        if (!isSwitchable(musicInfo) || window.lx.isPlayedStop) return
        const played = playedMusicQuality.value
        if (!played || played.id != musicInfo.id) return
        const desiredQuality = getPlayQuality(getPlayQualityBySource(musicInfo), musicInfo)
        if (isSameQuality(desiredQuality, played.quality)) return
        switchQuality(desiredQuality, { persistSetting: false }).catch(err => {
          console.error('sync play quality with setting failed', err)
        })
      },
      { deep: true },
    )
  }

  return {
    currentQuality,
    qualityOptions,
    isSwitching,
    ensureQualityDetail,
    switchQuality,
  }
}
