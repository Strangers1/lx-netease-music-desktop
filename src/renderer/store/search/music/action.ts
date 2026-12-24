import { markRaw } from '@common/utils/vueTools'
import music from '@renderer/utils/musicSdk'
import { deduplicationList, toNewMusicInfo } from '@renderer/utils'
import { sortInsert, similar } from '@common/utils/common'
import { createTtlCache, createCancelError, isCancelError, raceWithAbort } from '@renderer/utils/requestCache'
import { registerMemoryCache } from '@renderer/utils/memoryCacheRegistry'

import { sources, maxPages, listInfos } from './state'

interface SearchResult {
  list: LX.Music.MusicInfo[]
  allPage: number
  limit: number
  total: number
  source: LX.OnlineSource
}

const searchCache = createTtlCache<SearchResult>(8 * 60_000, 120)
let activeSearchController: AbortController | null = null

const cancelActiveSearch = () => {
  activeSearchController?.abort()
  activeSearchController = null
}

registerMemoryCache('search-music', {
  clear: () => {
    cancelActiveSearch()
    searchCache.clear()
  },
  getSize: () => searchCache.size,
})

const getSearchCacheKey = (source: LX.OnlineSource, text: string, page: number, limit: number) => {
  return `${source}__${page}__${limit}__${text}`
}

const searchSource = async(source: LX.OnlineSource, text: string, page: number, limit: number, signal: AbortSignal): Promise<SearchResult> => {
  const cacheKey = getSearchCacheKey(source, text, page, limit)
  const cached = searchCache.get(cacheKey)
  if (cached) return cached
  const searchFn = music[source]?.musicSearch?.search
  if (!searchFn) throw new Error('source not found: ' + source)
  const data = await raceWithAbort(Promise.resolve(searchFn.call(music[source].musicSearch, text, page, limit)), signal) as SearchResult
  if (signal.aborted) throw createCancelError()
  searchCache.set(cacheKey, data)
  return data
}


/**
 * 按搜索关键词重新排序列表
 * @param list 歌曲列表
 * @param keyword 搜索关键词
 * @returns 排序后的列表
 */
const handleSortList = (list: LX.Music.MusicInfo[], keyword: string) => {
  let arr: any[] = []
  for (const item of list) {
    sortInsert(arr, {
      num: similar(keyword, `${item.name} ${item.singer}`),
      data: item,
    })
  }
  return arr.map(item => item.data).reverse()
}

const normalizeCoverKeyText = (value?: string) => (value ?? '')
  .toLowerCase()
  .replace(/\s+/g, '')
  .replace(/[·•・.,，。\-—_()（）【】[\]「」『』《》]/g, '')

const getCoverKey = (item: { name?: string, singer?: string }) => `${normalizeCoverKeyText(item.name)}|${normalizeCoverKeyText(item.singer)}`

const isUsableCover = (url: unknown): url is string => {
  if (typeof url !== 'string') return false
  const value = url.trim()
  if (!/^https?:\/\//.test(value)) return false
  if (/music\/photo_new\/T00[12]R\d+x\d+M000\.jpg(?:$|\?)/.test(value)) return false
  if (/default_singer\.(?:jpg|jpeg|png|webp)/i.test(value)) return false
  return true
}

const normalizeCoverUrl = (url: string) => url.trim().replace(/^http:\/\//, 'https://')

const isSingerFallbackCover = (url: unknown): url is string => typeof url === 'string' && /\/T001R\d+x\d+M000/.test(url)

const collectCoverMap = (list: any[]) => {
  const map = new Map<string, string>()
  for (const item of list) {
    const picUrl = item.meta?.picUrl
    if (!isUsableCover(picUrl) || isSingerFallbackCover(picUrl)) continue
    const key = getCoverKey(item)
    if (!map.has(key)) map.set(key, normalizeCoverUrl(picUrl))
  }
  return map
}

const applyCoverMap = (list: any[], coverMap: Map<string, string>) => {
  let changed = false
  const result = list.map(item => {
    const current = item.meta?.picUrl
    const cover = coverMap.get(getCoverKey(item))
    if (isUsableCover(current)) {
      const normalized = normalizeCoverUrl(current)
      if (isSingerFallbackCover(current) && cover && cover !== normalized) {
        changed = true
        return { ...item, meta: { ...item.meta, picUrl: cover } }
      }
      if (normalized === current) return item
      changed = true
      return { ...item, meta: { ...item.meta, picUrl: normalized } }
    }
    if (!cover) {
      if (current) {
        changed = true
        return { ...item, meta: { ...item.meta, picUrl: '' } }
      }
      return item
    }
    changed = true
    return { ...item, meta: { ...item.meta, picUrl: cover } }
  })
  return changed ? result : list
}

const fillCoversFromList = (list: any[]) => {
  return applyCoverMap(list, collectCoverMap(list))
}

const loadFallbackCoverMap = async(text: string, sourceId: LX.OnlineSource, neededKeys: Set<string>, signal: AbortSignal) => {
  const fallbackSources: LX.OnlineSource[] = sourceId === 'kw' ? ['wy', 'tx'] : ['kw', 'wy']
  const map = new Map<string, string>()
  for (const source of fallbackSources) {
    if (source === sourceId) continue
    if (signal.aborted) throw createCancelError()
    try {
      const searchPromise = Promise.resolve(music[source]?.musicSearch.search(text, 1, 30))
      const result = await raceWithAbort(searchPromise, signal)
      const items = (result?.list ?? []) as Array<{ img?: string, name?: string, singer?: string }>
      for (const item of items) {
        if (!isUsableCover(item.img)) continue
        const key = getCoverKey(item)
        if (!neededKeys.has(key) || map.has(key)) continue
        map.set(key, normalizeCoverUrl(item.img))
      }
      if ([...neededKeys].every(key => map.has(key))) break
    } catch (error) {
      if (signal.aborted || isCancelError(error)) throw createCancelError()
      console.log(error)
    }
  }
  return map
}


const setLists = (results: SearchResult[], page: number, text: string): LX.Music.MusicInfo[] => {
  let pages = []
  let totals = []
  let limit = 0
  let list = []
  for (const source of results) {
    maxPages[source.source] = source.allPage
    limit = Math.max(source.limit, limit)
    if (source.allPage < page) continue
    list.push(...source.list)
    pages.push(source.allPage)
    totals.push(source.total)
  }
  list = deduplicationList(list.map(s => toNewMusicInfo(s)))
  list = fillCoversFromList(list).map(s => markRaw(s))
  let listInfo = listInfos.all
  listInfo.maxPage = Math.max(0, ...pages)
  const total = Math.max(0, ...totals)
  if (page == 1 || (total && list.length)) listInfo.total = total
  else listInfo.total = limit * page
  // listInfo.limit = limit
  listInfo.page = page
  listInfo.list = handleSortList(list, text)
  if (text && !list.length && page == 1) listInfo.noItemLabel = window.i18n.t('no_item')
  else listInfo.noItemLabel = ''
  return listInfo.list
}

const setList = (datas: SearchResult, page: number, text: string): LX.Music.MusicInfo[] => {
  // console.log(datas.source, datas.list)
  let listInfo = listInfos[datas.source]!
  listInfo.list = deduplicationList(datas.list.map(s => markRaw(toNewMusicInfo(s))))
  if (page == 1 || (datas.total && datas.list.length)) listInfo.total = datas.total
  else listInfo.total = datas.limit * page
  listInfo.maxPage = datas.allPage
  listInfo.page = page
  listInfo.limit = datas.limit
  if (text && !datas.list.length && page == 1) listInfo.noItemLabel = window.i18n.t('no_item')
  else listInfo.noItemLabel = ''
  return listInfo.list
}

export const resetListInfo = (sourceId: LX.OnlineSource | 'all'): [] => {
  let listInfo = listInfos[sourceId]
  if (!listInfo) return []
  listInfo.list = []
  listInfo.page = 0
  listInfo.maxPage = 0
  listInfo.total = 0
  listInfo.noItemLabel = ''
  return []
}

export const search = async(text: string, page: number, sourceId: LX.OnlineSource | 'all'): Promise<LX.Music.MusicInfo[]> => {
  const listInfo = listInfos[sourceId]
  if (!text) {
    cancelActiveSearch()
    return resetListInfo(sourceId)
  }
  const key = `${page}__${text}`
  if (sourceId == 'all') {
    if (listInfo?.key == key && listInfo?.list.length) return listInfo.list
  } else {
    if (listInfo?.key == key && listInfo?.list.length) return listInfo.list
  }

  cancelActiveSearch()
  const controller = new AbortController()
  activeSearchController = controller
  const { signal } = controller

  if (sourceId == 'all') {
    listInfo!.noItemLabel = window.i18n.t('list__loading')
    listInfo!.key = key
    const limit = listInfos.all.limit
    let task = []
    for (const source of sources) {
      if (source == 'all') continue
      task.push(searchSource(source, text, page, limit, signal).catch((error: any) => {
        if (signal.aborted || isCancelError(error)) throw createCancelError()
        console.log(error)
        return {
          allPage: 1,
          limit: 30,
          list: [],
          source,
          total: 0,
        }
      }))
    }
    return Promise.all(task).then((results: SearchResult[]) => {
      if (signal.aborted || key != listInfo!.key) return []
      return setLists(results, page, text)
    }).catch((error: any) => {
      if (signal.aborted || isCancelError(error) || key != listInfo!.key) return []
      throw error
    }).finally(() => {
      if (activeSearchController === controller) activeSearchController = null
    })
  } else {
    listInfo!.noItemLabel = window.i18n.t('list__loading')
    listInfo!.key = key
    return searchSource(sourceId, text, page, listInfo!.limit, signal).then(async(data: SearchResult) => {
      if (signal.aborted || key != listInfo!.key) return []
      let list = setList(data, page, text)
      const localCoverMap = collectCoverMap(list)
      const filledList = applyCoverMap(list, localCoverMap)
      if (filledList !== list) {
        list = filledList.map(s => markRaw(s))
        listInfo!.list = list
      }
      if (!list.some(item => !isUsableCover(item.meta?.picUrl))) return list
      const missingKeys = new Set(list
        .filter(item => !isUsableCover(item.meta?.picUrl) || isSingerFallbackCover(item.meta?.picUrl))
        .map(item => getCoverKey(item)))
      const fallbackCoverMap = await loadFallbackCoverMap(text, sourceId, missingKeys, signal)
      if (signal.aborted || key != listInfo!.key) return []
      const coveredList = applyCoverMap(list, fallbackCoverMap)
      if (coveredList !== list) {
        list = coveredList.map(s => markRaw(s))
        listInfo!.list = list
      }
      return list
    }).catch((error: any) => {
      if (signal.aborted || isCancelError(error) || key != listInfo!.key) return []
      resetListInfo(sourceId)
      listInfo!.noItemLabel = window.i18n.t('list__load_failed')
      console.log(error)
      throw error
    }).finally(() => {
      if (activeSearchController === controller) activeSearchController = null
    })
  }
}

