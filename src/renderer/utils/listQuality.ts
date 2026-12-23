import { hasQuality, mergeQualityDetail } from '@common/utils/quality'
import { toOldMusicInfo } from '@common/utils/tools'
import { updateListMusics } from '@renderer/store/list/action'
import { getBatchQualityList as getWyBatchQualityList } from '@renderer/utils/musicSdk/wy/quality_detail'
import {
  getBatchMusicQualityInfo,
  getQualityDetail as getTxQualityDetail,
} from '@renderer/utils/musicSdk/tx/quality_detail'
import { getBatchQualityList as getKgBatchQualityList } from '@renderer/utils/musicSdk/kg/quality_detail'
import { getQualityDetail as getKwQualityDetail } from '@renderer/utils/musicSdk/kw/quality_detail'
import { getQualityDetail as getMgQualityDetail } from '@renderer/utils/musicSdk/mg/quality_detail'

type OnlineMusicInfo = LX.Music.MusicInfoOnline

// 各平台在列表中可展示的最高音质档位
const SOURCE_MAX_QUALITY: Partial<Record<LX.OnlineSource, LX.Quality>> = {
  wy: 'master',
  tx: 'master',
  kg: 'master',
  kw: 'master',
  mg: 'hires',
}

const attempted = new Set<string>()
const inFlightLists = new Set<string>()

const getAttemptKey = (listId: string, musicInfo: OnlineMusicInfo, target: LX.Quality) => `${listId}:${musicInfo.source}:${musicInfo.id}:${target}`

const isMissingTarget = (musicInfo: OnlineMusicInfo, target: LX.Quality) => {
  const meta = musicInfo.meta as any
  return !meta || !hasQuality(meta._qualitys, target)
}

const runWithConcurrency = async <T>(items: T[], limit: number, task: (item: T) => Promise<void>) => {
  let index = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async() => {
    while (index < items.length) {
      const current = items[index++]
      await task(current)
    }
  })
  await Promise.all(workers)
}

/**
 * 已保存的歌单、试听列表等历史数据可能只带有旧的 SQ/标准音质元数据，
 * 进入列表时后台补齐各平台最高音质档位并回写数据库，避免必须手动“更新歌单”才显示 Master。
 */
export const enrichListQuality = async(listId: string, list: LX.Music.MusicInfo[]): Promise<void> => {
  if (!listId || !Array.isArray(list) || !list.length) return
  if (inFlightLists.has(listId)) return
  inFlightLists.add(listId)

  const updated = new Map<string, LX.Music.MusicInfo>()

  const flush = async() => {
    if (!updated.size) return
    const batch = Array.from(updated.values())
    updated.clear()
    try {
      await updateListMusics(batch.map(musicInfo => ({ id: listId, musicInfo })))
    } catch (err) {
      console.warn('enrich list quality update failed', err)
    }
  }

  const applyDetail = (item: OnlineMusicInfo, types: LX.Music.MusicQualityType[] | null | undefined) => {
    if (!types?.length) return false
    if (!mergeQualityDetail(item, types)) return false
    updated.set(item.id, item)
    return true
  }

  const collect = (source: LX.OnlineSource) => {
    const target = SOURCE_MAX_QUALITY[source]
    if (!target) return []
    const result: Array<{ item: OnlineMusicInfo, key: string, target: LX.Quality }> = []
    for (const rawItem of list) {
      if (!rawItem || rawItem.source != source) continue
      const item = rawItem
      if (!isMissingTarget(item, target)) continue
      const key = getAttemptKey(listId, item, target)
      if (attempted.has(key)) continue
      result.push({ item, key, target })
    }
    return result
  }

  try {
    // 网易云：批量音质详情
    const wyItems = collect('wy').filter(({ item }) => (item.meta as any).songId != null)
    if (wyItems.length) {
      const qualityMap = await getWyBatchQualityList(wyItems.map(({ item }) => (item.meta as any).songId))
      for (const { item, key } of wyItems) {
        const detail = qualityMap[String((item.meta as any).songId)]
        if (!detail?.types?.length) continue
        attempted.add(key)
        applyDetail(item, detail.types)
      }
      await flush()
    }

    // QQ 音乐：批量音质详情（优先使用数字 songId；缺失时回退单曲详情）
    const txItems = collect('tx')
    if (txItems.length) {
      const batchItems = txItems.filter(({ item }) => (item.meta as any).id != null)
      const singleItems = txItems.filter(({ item }) => (item.meta as any).id == null && (item.meta as any).songId != null)
      if (batchItems.length) {
        const qualityMap = await getBatchMusicQualityInfo(batchItems.map(({ item }) => ({ id: (item.meta as any).id })))
        for (const { item, key } of batchItems) {
          const detail = qualityMap[String((item.meta as any).id)]
          if (!detail?.types?.length) continue
          attempted.add(key)
          applyDetail(item, detail.types)
        }
      }
      await runWithConcurrency(singleItems.slice(0, 80), 2, async({ item, key }) => {
        try {
          const detail = await getTxQualityDetail(toOldMusicInfo(item))
          if (!detail?.types?.length) return
          attempted.add(key)
          applyDetail(item, detail.types)
        } catch {}
      })
      await flush()
    }

    // 酷狗：批量音质详情
    const kgItems = collect('kg').filter(({ item }) => (item.meta as any).hash)
    if (kgItems.length) {
      const qualityMap = await getKgBatchQualityList(kgItems.map(({ item }) => (item.meta as any).hash))
      for (const { item, key } of kgItems) {
        const detail = qualityMap[(item.meta as any).hash]
        if (!detail?.types?.length) continue
        attempted.add(key)
        applyDetail(item, detail.types)
      }
      await flush()
    }

    // 酷我：逐首通过搜索匹配音质详情，限制并发与单次数量
    const kwItems = collect('kw')
    if (kwItems.length) {
      await runWithConcurrency(kwItems.slice(0, 120), 3, async({ item, key }) => {
        try {
          const detail = await getKwQualityDetail(toOldMusicInfo(item))
          if (!detail?.types?.length) return
          attempted.add(key)
          applyDetail(item, detail.types)
        } catch {}
      })
      await flush()
    }

    // 咪咕：逐首通过搜索匹配音质详情
    const mgItems = collect('mg')
    if (mgItems.length) {
      await runWithConcurrency(mgItems.slice(0, 80), 3, async({ item, key }) => {
        try {
          const detail = await getMgQualityDetail(toOldMusicInfo(item))
          if (!detail?.types?.length) return
          attempted.add(key)
          applyDetail(item, detail.types)
        } catch {}
      })
      await flush()
    }
  } catch (err) {
    console.warn('enrich list quality failed', err)
  } finally {
    await flush()
    inFlightLists.delete(listId)
  }
}
