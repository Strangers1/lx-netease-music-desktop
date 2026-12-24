import { onBeforeUnmount, watch } from '@common/utils/vueTools'
import { onTimeupdate, getCurrentTime } from '@renderer/plugins/player'
import { playProgress } from '@renderer/store/player/playProgress'
import { musicInfo, playInfo, playMusicInfo, tempPlayList } from '@renderer/store/player/state'
import { getNextPlayMusicInfo, resetRandomNextMusicInfo } from '@renderer/core/player'
import { getMusicUrl } from '@renderer/core/music'
import { appSetting } from '@renderer/store/setting'
import { getPlayQualityBySource } from '@renderer/core/music/utils'
import { getQualityRank } from '@common/utils/quality'
import { invalidatePlayableAudioCache } from '@renderer/core/music/audioCache'
import { invalidateNeteaseCookieMusicUrl } from '@renderer/core/music/online'

const RETRY_DELAY = 500
const FAILURE_COOLDOWN = 10_000
const CHECK_TIMEOUT = 15_000

let audio: HTMLAudioElement
const initAudio = () => {
  if (audio) return
  audio = new Audio()
  audio.controls = false
  audio.preload = 'auto'
  audio.crossOrigin = 'anonymous'
  audio.muted = true
  audio.volume = 0
  audio.autoplay = true
  audio.addEventListener('playing', () => {
    audio.pause()
  })
}

const getPreloadThreshold = (info: LX.Music.MusicInfoOnline, duration: number): number => {
  const preferredQuality = getPlayQualityBySource(info)
  const rank = getQualityRank(preferredQuality)
  let threshold: number
  if (rank <= getQualityRank('flac')) {
    threshold = 45
  } else if (rank <= getQualityRank('320k')) {
    threshold = 20
  } else {
    threshold = 15
  }
  // 短歌曲按比例提前，避免刚开始播放就触发预热
  return Math.min(threshold, Math.max(8, duration * 0.35))
}

const stopAudio = () => {
  if (!audio) return
  audio.pause()
  audio.removeAttribute('src')
  audio.load()
}

// eslint-disable-next-line @typescript-eslint/promise-function-async
const checkMusicUrl = (url: string, signal: AbortSignal): Promise<boolean> => {
  initAudio()
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    let timeout: NodeJS.Timeout | null = null
    const clear = () => {
      audio.removeEventListener('error', handleErr)
      audio.removeEventListener('canplay', handlePlay)
      signal.removeEventListener('abort', handleAbort)
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
    }
    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      clear()
      stopAudio()
      resolve(result)
    }
    const handleErr = () => {
      finish(false)
    }
    const handlePlay = () => {
      finish(true)
    }
    const handleAbort = () => {
      finish(false)
    }
    audio.addEventListener('error', handleErr)
    audio.addEventListener('canplay', handlePlay)
    signal.addEventListener('abort', handleAbort, { once: true })
    timeout = setTimeout(() => {
      finish(false)
    }, CHECK_TIMEOUT)
    audio.src = url
  })
}

// eslint-disable-next-line @typescript-eslint/promise-function-async
const waitAbortable = (ms: number, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', handleAbort)
      resolve()
    }, ms)
    const handleAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', handleAbort, { once: true })
  })
}

const preloadMusicInfo = {
  isLoading: false,
  preProgress: 0,
  info: null as LX.Player.PlayMusicInfo | null,
}
let generation = 0
let controller: AbortController | null = null
let nextRetryAt = 0
let lastTriggerTime = -1

const cancelPreload = () => {
  generation++
  if (controller) {
    controller.abort()
    controller = null
  }
  stopAudio()
  preloadMusicInfo.isLoading = false
}

const resetPreloadInfo = () => {
  cancelPreload()
  preloadMusicInfo.preProgress = 0
  preloadMusicInfo.info = null
  nextRetryAt = 0
  lastTriggerTime = -1
}

const preloadNextMusicUrl = async(curTime: number) => {
  if (preloadMusicInfo.isLoading || curTime - lastTriggerTime < 2) return
  if (Date.now() < nextRetryAt) return
  lastTriggerTime = curTime
  preloadMusicInfo.isLoading = true
  preloadMusicInfo.preProgress = curTime
  const runId = ++generation
  const taskController = new AbortController()
  controller = taskController
  const { signal } = taskController
  const isCurrent = () => runId === generation && !signal.aborted

  console.log('preload next music url')
  let info: LX.Player.PlayMusicInfo | null = null
  try {
    info = await getNextPlayMusicInfo()
    if (!isCurrent()) return
    if (!info) {
      preloadMusicInfo.isLoading = false
      return
    }
    preloadMusicInfo.info = info

    const resolveUrl = async(isRefresh: boolean): Promise<string> => {
      let lastError: any
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!isCurrent()) return ''
        try {
          const url = await getMusicUrl({
            musicInfo: info!.musicInfo,
            isRefresh: isRefresh || attempt > 0,
            signal,
          })
          if (!isCurrent()) return ''
          if (url) return url
        } catch (err) {
          if (!isCurrent()) return ''
          lastError = err
        }
        if (attempt === 0) await waitAbortable(RETRY_DELAY, signal)
      }
      if (lastError) console.debug('preload resolve url failed:', lastError)
      return ''
    }

    let url = await resolveUrl(false)
    if (!isCurrent()) return
    for (let attempt = 0; attempt < 2 && url; attempt++) {
      const ok = await checkMusicUrl(url, signal)
      if (!isCurrent()) return
      if (ok) {
        console.log('preload url success', url.startsWith('lx-audio://') ? 'cached' : 'remote')
        return
      }
      console.log('preload url check failed, refresh and retry')
      const musicId = info.musicInfo.id
      if (musicId) {
        void invalidatePlayableAudioCache(musicId)
        if (!('progress' in info.musicInfo) && info.musicInfo.source == 'wy') invalidateNeteaseCookieMusicUrl(musicId)
      }
      if (attempt === 0) {
        await waitAbortable(RETRY_DELAY, signal)
        if (!isCurrent()) return
        url = await resolveUrl(true)
        if (!isCurrent()) return
      } else {
        url = ''
      }
    }
    if (!isCurrent()) return
    // 最终仍未成功，释放预热占位，冷却后允许自动重试
    preloadMusicInfo.info = null
    preloadMusicInfo.preProgress = curTime
    // eslint-disable-next-line require-atomic-updates
    nextRetryAt = Date.now() + FAILURE_COOLDOWN
  } catch (err) {
    if (isCurrent()) {
      console.debug('preload next music failed:', err)
      preloadMusicInfo.info = null
      // eslint-disable-next-line require-atomic-updates
      nextRetryAt = Date.now() + FAILURE_COOLDOWN
    }
  } finally {
    if (runId === generation) {
      preloadMusicInfo.isLoading = false
      if (controller === taskController) controller = null
    }
  }
}

export default () => {
  const handleSetPlayInfo = () => {
    resetPreloadInfo()
  }

  const handleQueueChanged = () => {
    const curTime = getCurrentTime()
    cancelPreload()
    preloadMusicInfo.info = null
    preloadMusicInfo.preProgress = curTime
    nextRetryAt = 0
    lastTriggerTime = -1
  }

  let lastQueueKey = ''
  const stopQueueWatch = watch(() => [playInfo.playerListId, playInfo.playIndex, tempPlayList.length], () => {
    const key = `${playInfo.playerListId}|${playInfo.playIndex}|${tempPlayList.length}`
    if (key === lastQueueKey) return
    lastQueueKey = key
    handleQueueChanged()
  })

  watch(() => appSetting['player.togglePlayMethod'], () => {
    cancelPreload()
    resetRandomNextMusicInfo()
    preloadMusicInfo.info = null
    preloadMusicInfo.preProgress = playProgress.nowPlayTime
    nextRetryAt = 0
    lastTriggerTime = -1
  })

  window.app_event.on('musicToggled', handleSetPlayInfo)
  window.app_event.on('myListUpdate', handleQueueChanged)
  window.app_event.on('downloadListUpdate', handleQueueChanged)

  const rOnTimeupdate = onTimeupdate(() => {
    if (preloadMusicInfo.isLoading || preloadMusicInfo.info) return
    const time = getCurrentTime()
    const duration = playProgress.maxPlayTime
    if (duration <= 10 || !musicInfo.id) return
    const currentInfo = playMusicInfo.musicInfo
    if (!currentInfo || 'progress' in currentInfo || currentInfo.source == 'local') return
    const threshold = getPreloadThreshold(currentInfo as LX.Music.MusicInfoOnline, duration)
    const remaining = duration - time
    if (remaining > 0 && remaining <= threshold) {
      void preloadNextMusicUrl(time)
    }
  })

  onBeforeUnmount(() => {
    rOnTimeupdate()
    stopQueueWatch()
    cancelPreload()
    window.app_event.off('musicToggled', handleSetPlayInfo)
    window.app_event.off('myListUpdate', handleQueueChanged)
    window.app_event.off('downloadListUpdate', handleQueueChanged)
  })
}
