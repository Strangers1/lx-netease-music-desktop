import { toOldMusicInfo } from '@common/utils/tools'
import {
  getQualityRank,
  hasQuality,
  isQualitySupportedByList,
  mergeQualityDetail,
} from '@common/utils/quality'
import { qualityList } from '@renderer/store'
import musicSdk from '@renderer/utils/musicSdk'
import { getMusicQualityCache, saveMusicQualityCache } from '@renderer/utils/ipc'
import { registerMemoryCache } from '@renderer/utils/memoryCacheRegistry'

const qualityDetailFetched = new Set<string>()
const qualityDetailFetching = new Map<string, Promise<boolean>>()
const qualityDetailFailedAt = new Map<string, number>()
const FAILED_COOLDOWN = 60_000
let qualityCacheVersion = 0

const persistentQualityCache = new Map<string, LX.Music.MusicQualityType[]>()
const persistentQualityLoaded = new Set<string>()
const persistentLoading = new Map<string, Promise<void>>()

export const clearMusicQualityMemoryCache = () => {
  qualityCacheVersion++
  qualityDetailFetched.clear()
  qualityDetailFetching.clear()
  qualityDetailFailedAt.clear()
  persistentQualityCache.clear()
  persistentQualityLoaded.clear()
  persistentLoading.clear()
  prefetchQueue = []
  prefetchQueuedIds.clear()
  prefetchScheduled = false
}

registerMemoryCache('music-quality-detail', {
  clear: clearMusicQualityMemoryCache,
})

const loadPersistentQualityCache = async(ids: string[]) => {
  const missingIds = Array.from(new Set(ids.filter(id => id && !persistentQualityLoaded.has(id))))
  if (!missingIds.length) return
  await Promise.all(missingIds
    .filter(id => !persistentLoading.has(id))
    .map(id => {
      const task = getMusicQualityCache([id])
        .then((result) => {
          const types = result?.[id]
          if (Array.isArray(types) && types.length) persistentQualityCache.set(id, types)
        })
        .catch(() => {})
        .then(() => {
          persistentQualityLoaded.add(id)
          persistentLoading.delete(id)
        })
      persistentLoading.set(id, task)
      return task
    }))
  await Promise.all(missingIds
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    .map(id => persistentLoading.get(id)).filter(Boolean))
}

const fetchQualityTypes = async(musicInfo: LX.Music.MusicInfoOnline): Promise<LX.Music.MusicQualityType[]> => {
  const getQualityDetail = (musicSdk as any)[musicInfo.source]?.getQualityDetail
  if (!getQualityDetail) return []
  const result = await getQualityDetail(toOldMusicInfo(musicInfo))
  return Array.isArray(result?.types) ? result.types : []
}

export const ensureMusicQualityDetail = async(
  musicInfo: LX.Music.MusicInfoOnline,
  preferredQuality: LX.Quality,
): Promise<boolean> => {
  if (!musicInfo?.meta || !preferredQuality) return false
  // 现有元数据没有目标档位时，优先读取本地持久化缓存，再按需向平台补全详情（失败不影响播放）
  if (hasQuality(musicInfo.meta._qualitys, preferredQuality)) return false
  const preferredRank = getQualityRank(preferredQuality)
  if (preferredRank <= getQualityRank('128k')) return false
  if (!isQualitySupportedByList(preferredQuality, qualityList.value?.[musicInfo.source])) return false
  const key = musicInfo.id
  if (!key) return false

  await loadPersistentQualityCache([key])
  const cachedTypes = persistentQualityCache.get(key)
  if (cachedTypes?.length) {
    qualityDetailFetched.add(key)
    return mergeQualityDetail(musicInfo, cachedTypes)
  }
  if (qualityDetailFetched.has(key)) return false
  const failedAt = qualityDetailFailedAt.get(key)
  if (failedAt && Date.now() - failedAt < FAILED_COOLDOWN) return false

  let task = qualityDetailFetching.get(key)
  if (!task) {
    const requestVersion = qualityCacheVersion
    task = Promise.resolve()
      // eslint-disable-next-line @typescript-eslint/promise-function-async
      .then(() => fetchQualityTypes(musicInfo))
      .then(async(types) => {
        if (requestVersion !== qualityCacheVersion) return false
        if (!types.length) {
          qualityDetailFetched.add(key)
          return false
        }
        qualityDetailFetched.add(key)
        qualityDetailFailedAt.delete(key)
        persistentQualityCache.set(key, types)
        persistentQualityLoaded.add(key)
        void saveMusicQualityCache(key, types).catch(() => {})
        return mergeQualityDetail(musicInfo, types)
      })
      .catch((err: any) => {
        if (requestVersion === qualityCacheVersion) qualityDetailFailedAt.set(key, Date.now())
        console.debug(`${musicInfo.source} quality detail enrich failed:`, err)
        return false
      })
      .finally(() => {
        if (qualityDetailFetching.get(key) === task) qualityDetailFetching.delete(key)
      })
    qualityDetailFetching.set(key, task)
  }
  return task
}

const getHighestSupportedQuality = (source: LX.OnlineSource): LX.Quality => {
  const list = qualityList.value?.[source]
  if (!Array.isArray(list) || !list.length) return 'master'
  let best: LX.Quality = list[0]
  let bestRank = getQualityRank(best)
  if (bestRank < 0) bestRank = Number.MAX_SAFE_INTEGER
  for (const quality of list) {
    const rank = getQualityRank(quality)
    if (rank >= 0 && rank < bestRank) {
      best = quality
      bestRank = rank
    }
  }
  return best
}

export const needsMusicQualityEnrichment = (musicInfo: LX.Music.MusicInfoOnline, preferredQuality?: LX.Quality): boolean => {
  if (!musicInfo?.meta || (musicInfo as any).source == 'local') return false
  const quality = preferredQuality ?? getHighestSupportedQuality(musicInfo.source)
  if (!quality || hasQuality(musicInfo.meta._qualitys, quality)) return false
  if (getQualityRank(quality) <= getQualityRank('128k')) return false
  if (!isQualitySupportedByList(quality, qualityList.value?.[musicInfo.source])) return false
  const id = musicInfo.id
  if (!id) return false
  if (qualityDetailFetched.has(id)) return false
  if (persistentQualityLoaded.has(id) && persistentQualityCache.has(id)) return true
  const failedAt = qualityDetailFailedAt.get(id)
  if (failedAt && Date.now() - failedAt < FAILED_COOLDOWN) return false
  return !!(musicSdk as any)[musicInfo.source]?.getQualityDetail
}

type IdleCallback = (callback: () => void) => void
const scheduleIdle: IdleCallback = (callback) => {
  const idle = (window as any).requestIdleCallback
  if (typeof idle == 'function') {
    idle(() => { callback() }, { timeout: 500 })
    return
  }
  window.setTimeout(callback, 80)
}

const PREFETCH_CONCURRENCY = 2
let prefetchQueue: LX.Music.MusicInfoOnline[] = []
let prefetchQueuedIds = new Set<string>()
let prefetchProcessing = 0
let prefetchScheduled = false

const drainPrefetchQueue = () => {
  prefetchScheduled = false
  while (prefetchProcessing < PREFETCH_CONCURRENCY && prefetchQueue.length) {
    const item = prefetchQueue.shift()!
    prefetchQueuedIds.delete(item.id)
    prefetchProcessing++
    const preferredQuality = getHighestSupportedQuality(item.source)
    void ensureMusicQualityDetail(item, preferredQuality)
      .then(changed => {
        if (changed) prefetchUpdatedCallback?.(item)
      })
      .catch(() => {})
      .finally(() => {
        prefetchProcessing--
        schedulePrefetchDrain()
      })
  }
}

let prefetchUpdatedCallback: ((item: LX.Music.MusicInfoOnline) => void) | null = null

const schedulePrefetchDrain = () => {
  if (prefetchScheduled || !prefetchQueue.length || prefetchProcessing >= PREFETCH_CONCURRENCY) return
  prefetchScheduled = true
  scheduleIdle(drainPrefetchQueue)
}

/**
 * 列表可见行空闲时后台补查音质，最多并发 2 个，结果写入持久化缓存。
 * 每次可见范围变化会丢弃尚未开始的旧队列任务，正在进行的请求保留并复用结果。
 */
export const prefetchVisibleMusicQuality = (
  list: Array<LX.Music.MusicInfo | LX.Music.MusicInfoOnline>,
  onUpdated?: (item: LX.Music.MusicInfoOnline) => void,
) => {
  prefetchUpdatedCallback = onUpdated ?? null
  const nextQueue: LX.Music.MusicInfoOnline[] = []
  const nextIds = new Set<string>()
  for (const item of list || []) {
    if (!item || item.source == 'local') continue
    const onlineItem = item as LX.Music.MusicInfoOnline
    if (nextIds.has(onlineItem.id)) continue
    if (!needsMusicQualityEnrichment(onlineItem)) continue
    nextIds.add(onlineItem.id)
    nextQueue.push(onlineItem)
  }
  prefetchQueue = nextQueue
  prefetchQueuedIds = nextIds
  schedulePrefetchDrain()
}

export const getMusicQualityDebugState = () => ({
  fetched: qualityDetailFetched.size,
  persistent: persistentQualityCache.size,
  queue: prefetchQueue.length,
  processing: prefetchProcessing,
  queued: prefetchQueuedIds.size,
})
