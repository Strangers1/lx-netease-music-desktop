import { markRawList } from '@common/utils/vueTools'
import music from '@renderer/utils/musicSdk'
import { sortInsert, similar } from '@common/utils/common'
import { createTtlCache, createCancelError, isCancelError, raceWithAbort } from '@renderer/utils/requestCache'
import { registerMemoryCache } from '@renderer/utils/memoryCacheRegistry'

import type { ListInfoItem } from './state'
import { sources, maxPages, listInfos } from './state'

interface SearchResult {
  list: ListInfoItem[]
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

registerMemoryCache('search-songlist', {
  clear: () => {
    cancelActiveSearch()
    searchCache.clear()
  },
  getSize: () => searchCache.size,
})

const searchSource = async(source: LX.OnlineSource, text: string, page: number, limit: number, signal: AbortSignal): Promise<SearchResult> => {
  const cacheKey = `${source}__${page}__${limit}__${text}`
  const cached = searchCache.get(cacheKey)
  if (cached) return cached
  const searchObject = music[source]?.songList
  const searchFn = searchObject?.search
  if (!searchFn) throw new Error('source not found: ' + source)
  const data = await raceWithAbort(Promise.resolve(searchFn.call(searchObject, text, page, limit)), signal) as SearchResult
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
const handleSortList = (list: ListInfoItem[], keyword: string) => {
  let arr: any[] = []
  for (const item of list) {
    sortInsert(arr, {
      num: similar(keyword, item.name),
      data: item,
    })
  }
  return arr.map(item => item.data).reverse()
}


let maxTotals: Partial<Record<LX.OnlineSource, number>> = {

}
const setLists = (results: SearchResult[], page: number, text: string): ListInfoItem[] => {
  let totals = []
  let limit = 0
  let list = []
  for (const source of results) {
    list.push(...source.list)
    totals.push(source.total)
    maxTotals[source.source] = source.total
    maxPages[source.source] = Math.ceil(source.total / source.limit)
    limit = Math.max(source.limit, limit)
  }
  markRawList(list)

  let listInfo = listInfos.all
  const total = Math.max(0, ...totals)
  if (page == 1 || (total && list.length)) listInfo.total = total
  else listInfo.total = limit * page
  listInfo.page = page
  listInfo.list = handleSortList(list, text)
  if (text && !list.length && page == 1) listInfo.noItemLabel = window.i18n.t('no_item')
  else listInfo.noItemLabel = ''
  return listInfo.list
}

const setList = (datas: SearchResult, page: number, text: string): ListInfoItem[] => {
  // console.log(datas.source, datas.list)
  let listInfo = listInfos[datas.source]!
  listInfo.list = markRawList(datas.list)
  if (page == 1 || (datas.total && datas.list.length)) listInfo.total = datas.total
  else listInfo.total = datas.limit * page
  listInfo.page = page
  listInfo.limit = datas.limit
  if (text && !datas.list.length && page == 1) listInfo.noItemLabel = window.i18n.t('no_item')
  else listInfo.noItemLabel = ''
  return listInfo.list
}

export const resetListInfo = (sourceId: LX.OnlineSource | 'all'): [] => {
  let listInfo = listInfos[sourceId]
  if (!listInfo) return []
  listInfo.page = 1
  listInfo.limit = 20
  listInfo.total = 0
  listInfo.list = []
  listInfo.key = null
  listInfo.noItemLabel = ''
  listInfo.tagId = ''
  listInfo.sortId = ''
  return []
}

export const search = async(text: string, page: number, sourceId: LX.OnlineSource | 'all'): Promise<ListInfoItem[]> => {
  const listInfo = listInfos[sourceId]!
  if (!text) {
    cancelActiveSearch()
    return resetListInfo(sourceId)
  }
  const key = `${page}__${sourceId}__${text}`
  if (listInfo.key == key && listInfo.list.length) return listInfo.list

  cancelActiveSearch()
  const controller = new AbortController()
  activeSearchController = controller
  const { signal } = controller

  if (sourceId == 'all') {
    listInfo.noItemLabel = window.i18n.t('list__loading')
    listInfo.key = key
    const limit = listInfos.all.limit
    let task = []
    for (const source of sources) {
      if (source == 'all' || (page > 1 && page > (maxPages[source]!))) continue
      task.push(searchSource(source, text, page, limit, signal).catch((error: any) => {
        if (signal.aborted || isCancelError(error)) throw createCancelError()
        console.log(error)
        return {
          list: [],
          total: 0,
          limit,
          source,
        }
      }))
    }
    return Promise.all(task).then((results: SearchResult[]) => {
      if (signal.aborted || key != listInfo.key) return []
      return setLists(results, page, text)
    }).catch((error: any) => {
      if (signal.aborted || isCancelError(error) || key != listInfo.key) return []
      throw error
    }).finally(() => {
      if (activeSearchController === controller) activeSearchController = null
    })
  } else {
    listInfo.noItemLabel = window.i18n.t('list__loading')
    listInfo.key = key
    return searchSource(sourceId, text, page, listInfo.limit, signal).then((data: SearchResult) => {
      if (signal.aborted || key != listInfo.key) return []
      return setList(data, page, text)
    }).catch((error: any) => {
      if (signal.aborted || isCancelError(error) || key != listInfo.key) return []
      resetListInfo(sourceId)
      listInfo.noItemLabel = window.i18n.t('list__load_failed')
      console.log(error)
      throw error
    }).finally(() => {
      if (activeSearchController === controller) activeSearchController = null
    })
  }
}

