import { updateListMusics } from '@renderer/store/list/action'
import { appSetting } from '@renderer/store/setting'
import { qualityList } from '@renderer/store'
import { playInfo } from '@renderer/store/player/state'
import { toOldMusicInfo } from '@common/utils/tools'
import { getQualityRank, hasQuality, isQualitySupportedByList, mergeQualityDetail } from '@common/utils/quality'
import {
  saveLyric,
  saveMusicUrl,
  getMusicUrl as getStoreMusicUrl,
  registerNeteaseCookieMusicUrl,
} from '@renderer/utils/ipc'
import {
  buildLyricInfo,
  getPlayQuality,
  getPlayQualityBySource,
  handleGetOnlineLyricInfo,
  handleGetOnlineMusicUrl,
  handleGetOnlinePicUrl,
  getCachedLyricInfo,
} from './utils'
import musicSdk from '@renderer/utils/musicSdk'
import { wyVipType } from '@renderer/store/user/state'

const qualityDetailFetched = new Set<string>()
const qualityDetailFetching = new Map<string, Promise<void>>()

const enrichMusicQuality = async(musicInfo: LX.Music.MusicInfoOnline, preferredQuality: LX.Quality) => {
  if (!musicInfo?.meta || !preferredQuality) return
  // 现有元数据没有目标档位时，按需向平台补全详情（失败不影响播放）
  if (hasQuality(musicInfo.meta._qualitys, preferredQuality)) return
  const preferredRank = getQualityRank(preferredQuality)
  if (preferredRank <= getQualityRank('128k')) return
  if (!isQualitySupportedByList(preferredQuality, qualityList.value?.[musicInfo.source])) return
  const key = musicInfo.id
  if (qualityDetailFetched.has(key)) return
  let task = qualityDetailFetching.get(key)
  if (!task) {
    const getQualityDetail = (musicSdk as any)[musicInfo.source]?.getQualityDetail
    if (!getQualityDetail) return
    task = Promise.resolve()
      .then(() => getQualityDetail(toOldMusicInfo(musicInfo)))
      .then(({ types }: { types?: LX.Music.MusicQualityType[] }) => {
        if (types?.length) qualityDetailFetched.add(key)
        const changed = mergeQualityDetail(musicInfo, types)
        if (changed) {
          const listId = playInfo.playerListId
          if (listId && listId != 'download') void updateListMusics([{ id: listId, musicInfo }])
        }
      })
      .catch((err: any) => {
        console.debug(`${musicInfo.source} quality detail enrich failed:`, err)
      })
      .finally(() => {
        qualityDetailFetching.delete(key)
      })
    qualityDetailFetching.set(key, task)
  }
  await task
}

const neteaseCookieMusicUrls = new Set<string>()

export const isNeteaseCookieMusicUrl = (url: string | null | undefined): boolean => {
  return !!url && neteaseCookieMusicUrls.has(url)
}

const markNeteaseCookieMusicUrl = (url: string) => {
  neteaseCookieMusicUrls.add(url)
  registerNeteaseCookieMusicUrl(url)
  setTimeout(() => {
    neteaseCookieMusicUrls.delete(url)
  }, 15 * 60_000)
}

/* export const setMusicUrl = ({ musicInfo, type, url }: {
  musicInfo: LX.Music.MusicInfo
  type: LX.Quality
  url: string
}) => {
  saveMusicUrl(musicInfo, type, url)
}

export const setPic = (datas: {
  listId: string
  musicInfo: LX.Music.MusicInfo
  url: string
}) => {
  datas.musicInfo.img = datas.url
  updateMusicInfo({
    listId: datas.listId,
    id: datas.musicInfo.songmid,
    data: { img: datas.url },
    musicInfo: datas.musicInfo,
  })
}
 */


export const getMusicUrl = async({ musicInfo, quality, isRefresh, allowToggleSource = true, onToggleSource = () => {}, onQuality }: {
  musicInfo: LX.Music.MusicInfoOnline
  quality?: LX.Quality
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  onQuality?: (quality: LX.Quality) => void
}): Promise<string> => {
  // if (!musicInfo._types[type]) {
  //   // 兼容旧版酷我源搜索列表过滤128k音质的bug
  //   if (!(musicInfo.source == 'kw' && type == '128k')) throw new Error('该歌曲没有可播放的音频')

  //   // return Promise.reject(new Error('该歌曲没有可播放的音频'))
  // }
  const preferredQuality = quality ?? getPlayQualityBySource(musicInfo)
  if (!quality) await enrichMusicQuality(musicInfo, preferredQuality)
  const targetQuality = quality ?? getPlayQuality(preferredQuality, musicInfo)
  const hasWyCookie = musicInfo.source == 'wy' && !!appSetting['common.wy_cookie'].trim()
  const cachedUrl = await getStoreMusicUrl(musicInfo, targetQuality)
  if (cachedUrl && !isRefresh && !hasWyCookie) {
    onQuality?.(targetQuality)
    return cachedUrl
  }

  const getOnlineUrl = async() => {
    return handleGetOnlineMusicUrl({ musicInfo, quality: targetQuality, onToggleSource, isRefresh, allowToggleSource })
      .then(({ url, quality: resolvedQuality, musicInfo: targetMusicInfo, isFromCache }) => {
        if (targetMusicInfo.id != musicInfo.id && !isFromCache) void saveMusicUrl(targetMusicInfo, resolvedQuality, url)
        void saveMusicUrl(musicInfo, resolvedQuality, url)
        onQuality?.(resolvedQuality)
        return url
      })
  }

  if (hasWyCookie) {
    const isHighQuality = targetQuality == 'flac' || targetQuality == 'flac24bit' || targetQuality == 'hires' || targetQuality == 'master' || targetQuality == 'atmos' || targetQuality == 'atmos_plus'
    const isVipSong = musicInfo.meta.fee === 1 || musicInfo.meta.fee === 4
    const shouldPreferApi = wyVipType.value == 0 && (isHighQuality || isVipSong)

    if (shouldPreferApi) return getOnlineUrl()

    try {
      const { url } = await musicSdk.wy.cookie.getMusicUrl(musicInfo, targetQuality).promise
      if (url) {
        markNeteaseCookieMusicUrl(url)
        void saveMusicUrl(musicInfo, targetQuality, url)
        onQuality?.(targetQuality)
        return url
      }
    } catch (err) {
      console.log('Get wy music url with cookie failed, fallback to api', err)
    }
  }

  return getOnlineUrl()
}

export const getPicUrl = async({ musicInfo, listId, isRefresh, allowToggleSource = true, onToggleSource = () => {} }: {
  musicInfo: LX.Music.MusicInfoOnline
  listId?: string | null
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<string> => {
  if (musicInfo.meta.picUrl && !isRefresh) return musicInfo.meta.picUrl
  return handleGetOnlinePicUrl({ musicInfo, onToggleSource, isRefresh, allowToggleSource }).then(({ url, musicInfo: targetMusicInfo, isFromCache }) => {
    // picRequest = null
    if (listId) {
      musicInfo.meta.picUrl = url
      void updateListMusics([{ id: listId, musicInfo }])
    }
    // savePic({ musicInfo, url, listId })
    return url
  })
}
export const getLyricInfo = async({ musicInfo, isRefresh, allowToggleSource = true, onToggleSource = () => {} }: {
  musicInfo: LX.Music.MusicInfoOnline
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<LX.Player.LyricInfo> => {
  if (!isRefresh) {
    const lyricInfo = await getCachedLyricInfo(musicInfo)
    if (lyricInfo) return buildLyricInfo(lyricInfo)
  }

  // lrcRequest = music[musicInfo.source].getLyric(musicInfo)
  return handleGetOnlineLyricInfo({ musicInfo, onToggleSource, isRefresh, allowToggleSource }).then(async({ lyricInfo, musicInfo: targetMusicInfo, isFromCache }) => {
    // lrcRequest = null
    if (isFromCache) return buildLyricInfo(lyricInfo)
    if (targetMusicInfo.id == musicInfo.id) void saveLyric(musicInfo, lyricInfo)
    else void saveLyric(targetMusicInfo, lyricInfo)

    return buildLyricInfo(lyricInfo)
  })
}
