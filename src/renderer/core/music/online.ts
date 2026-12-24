import { updateListMusics } from '@renderer/store/list/action'
import { appSetting } from '@renderer/store/setting'
import { playInfo } from '@renderer/store/player/state'
import {
  saveLyric,
  saveMusicUrl,
  getMusicUrl as getStoreMusicUrl,
  registerNeteaseCookieMusicUrl,
} from '@renderer/utils/ipc'
import { requestMsg } from '@renderer/utils/message'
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
import { ensureMusicQualityDetail } from './qualityDetail'
import {
  getPlayableAudioCacheUrl,
} from './audioCache'
import { registerMemoryCache } from '@renderer/utils/memoryCacheRegistry'

const NETEASE_COOKIE_URL_TTL = 10 * 60_000
const neteaseCookieMusicUrls = new Set<string>()

interface NeteaseCookieMusicUrlEntry {
  url: string
  expiresAt: number
  cookie: string
}
const neteaseCookieUrlCache = new Map<string, NeteaseCookieMusicUrlEntry>()

const getNeteaseCookieCacheKey = (id: string, quality: LX.Quality) => `${id}|${quality}`

const createAbortError = () => new Error(requestMsg.cancelRequest)

const throwIfAborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw createAbortError()
}

// eslint-disable-next-line @typescript-eslint/promise-function-async
const awaitWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> => {
  if (!signal) return promise
  if (signal.aborted) {
    onAbort?.()
    promise.catch(() => {})
    return Promise.reject(createAbortError())
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      onAbort?.()
      reject(createAbortError())
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(value => {
      signal.removeEventListener('abort', handleAbort)
      if (signal.aborted) {
        reject(createAbortError())
        return
      }
      resolve(value)
    }, err => {
      signal.removeEventListener('abort', handleAbort)
      reject(err)
    })
  })
}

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

export const clearNeteaseCookieUrlCache = () => {
  neteaseCookieUrlCache.clear()
}

registerMemoryCache('netease-cookie-url', {
  clear: clearNeteaseCookieUrlCache,
  getSize: () => neteaseCookieUrlCache.size,
})

export const invalidateNeteaseCookieMusicUrl = (id: string) => {
  if (!id) return
  const prefix = `${id}|`
  for (const key of neteaseCookieUrlCache.keys()) {
    if (key.startsWith(prefix)) neteaseCookieUrlCache.delete(key)
  }
}

const getCachedNeteaseCookieMusicUrl = (id: string, quality: LX.Quality, cookie: string): string | null => {
  const key = getNeteaseCookieCacheKey(id, quality)
  const entry = neteaseCookieUrlCache.get(key)
  if (!entry) return null
  if (Date.now() >= entry.expiresAt || entry.cookie !== cookie) {
    neteaseCookieUrlCache.delete(key)
    return null
  }
  markNeteaseCookieMusicUrl(entry.url)
  return entry.url
}

const setCachedNeteaseCookieMusicUrl = (id: string, quality: LX.Quality, url: string, cookie: string) => {
  neteaseCookieUrlCache.set(getNeteaseCookieCacheKey(id, quality), {
    url,
    expiresAt: Date.now() + NETEASE_COOKIE_URL_TTL,
    cookie,
  })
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


export const getMusicUrl = async({ musicInfo, quality, isRefresh, allowToggleSource = true, onToggleSource = () => {}, onQuality, signal }: {
  musicInfo: LX.Music.MusicInfoOnline
  quality?: LX.Quality
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
  onQuality?: (quality: LX.Quality) => void
  signal?: AbortSignal
}): Promise<string> => {
  throwIfAborted(signal)
  const preferredQuality = quality ?? getPlayQualityBySource(musicInfo)
  if (!quality) {
    const changed = await ensureMusicQualityDetail(musicInfo, preferredQuality)
    if (changed) {
      const listId = playInfo.playerListId
      if (listId && listId != 'download') void updateListMusics([{ id: listId, musicInfo }])
    }
  }
  throwIfAborted(signal)
  const targetQuality = quality ?? getPlayQuality(preferredQuality, musicInfo)
  const hasWyCookie = musicInfo.source == 'wy' && !!appSetting['common.wy_cookie'].trim()
  const wyCookie = hasWyCookie ? appSetting['common.wy_cookie'].trim() : ''

  // 已写入本地缓存的歌曲直接通过自定义协议读取，跳过 URL 解析与平台接口
  if (!isRefresh) {
    const cachedAudioUrl = await getPlayableAudioCacheUrl(musicInfo.id, targetQuality)
    throwIfAborted(signal)
    if (cachedAudioUrl) {
      onQuality?.(targetQuality)
      return cachedAudioUrl
    }
  }

  const cachedUrl = await getStoreMusicUrl(musicInfo, targetQuality)
  if (cachedUrl && !isRefresh && !hasWyCookie) {
    onQuality?.(targetQuality)
    return cachedUrl
  }

  // 网易云 Cookie URL 短时内存缓存（10 分钟），播放报错刷新时自动失效
  if (hasWyCookie) {
    if (isRefresh) {
      invalidateNeteaseCookieMusicUrl(musicInfo.id)
    } else {
      const cachedCookieUrl = getCachedNeteaseCookieMusicUrl(musicInfo.id, targetQuality, wyCookie)
      if (cachedCookieUrl) {
        onQuality?.(targetQuality)
        return cachedCookieUrl
      }
    }
  }

  const getOnlineUrl = async() => {
    return handleGetOnlineMusicUrl({ musicInfo, quality: targetQuality, onToggleSource, isRefresh, allowToggleSource, signal })
      .then(({ url, quality: resolvedQuality, musicInfo: targetMusicInfo, isFromCache }) => {
        throwIfAborted(signal)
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
      throwIfAborted(signal)
      const requestObj: any = musicSdk.wy.cookie.getMusicUrl(musicInfo, targetQuality)
      const { url } = await awaitWithAbort<{ url?: string }>(
        requestObj.promise,
        signal,
        () => {
          requestObj?.canceleFn?.()
          requestObj?.cancelHttp?.()
        },
      )
      throwIfAborted(signal)
      if (url) {
        markNeteaseCookieMusicUrl(url)
        setCachedNeteaseCookieMusicUrl(musicInfo.id, targetQuality, url, wyCookie)
        void saveMusicUrl(musicInfo, targetQuality, url)
        onQuality?.(targetQuality)
        return url
      }
    } catch (err) {
      if (signal?.aborted) throw createAbortError()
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
