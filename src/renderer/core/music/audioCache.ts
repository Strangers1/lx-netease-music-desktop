import { cacheAudioFile, getAudioCacheUrl, invalidateAudioCache } from '@renderer/utils/ipc'

interface PendingAudioCacheTask {
  id: string
  quality: LX.Quality
  url: string
  isNeteaseCookie?: boolean
}

let pendingTask: PendingAudioCacheTask | null = null

export const setPendingAudioCacheTask = (task: PendingAudioCacheTask | null) => {
  if (!task?.id || !task.quality || !task.url || task.url.startsWith('lx-audio://')) {
    pendingTask = null
    return
  }
  pendingTask = task
}

export const clearPendingAudioCacheTask = () => {
  pendingTask = null
}

/**
 * 当前歌曲开始播放后，把已解析的远程音频地址交给主进程后台写入本地缓存。
 */
export const flushPendingAudioCacheTask = () => {
  const task = pendingTask
  pendingTask = null
  if (!task) return
  void cacheAudioFile(task.id, task.quality, task.url, task.isNeteaseCookie).catch((err) => {
    console.debug('cache audio file request failed:', err)
  })
}

export const getPlayableAudioCacheUrl = async(id: string, quality: LX.Quality): Promise<string> => {
  if (!id || !quality) return ''
  try {
    return (await getAudioCacheUrl(id, quality)) || ''
  } catch {
    return ''
  }
}

export const invalidatePlayableAudioCache = async(id: string, quality?: LX.Quality) => {
  if (!id) return
  try {
    await invalidateAudioCache(id, quality)
  } catch (err) {
    console.debug('invalidate audio cache failed:', err)
  }
}
