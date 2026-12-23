// 音质详情接口（参考 lx-x / Miquio fork 的 tx quality_detail）
import { httpFetch } from '../../request'
import { sizeFormate } from '@common/utils/common'
import getMusicInfo from './musicInfo'

type QualityMap = Partial<Record<LX.Quality, { size: string | null }>>

interface QualityDetailResult {
  types: LX.Music.MusicQualityType[]
  _types: QualityMap
}

const pushType = (types: LX.Music.MusicQualityType[], _types: QualityMap, type: LX.Quality, size: number | string | null | undefined) => {
  const num = Number(size)
  if (!num || type in _types) return
  const formatted = sizeFormate(num)
  types.push({ type, size: formatted })
  _types[type] = { size: formatted }
}

const parseTrackFile = (file: any): QualityDetailResult => {
  const types: LX.Music.MusicQualityType[] = []
  const _types: QualityMap = {}
  if (!file) return { types, _types }
  pushType(types, _types, '128k', file.size_128mp3)
  pushType(types, _types, '320k', file.size_320mp3)
  pushType(types, _types, 'flac', file.size_flac)
  pushType(types, _types, 'hires', file.size_hires)
  if (Array.isArray(file.size_new)) {
    // size_new[0]=master [1]=atmos [2]=atmos_plus
    pushType(types, _types, 'master', file.size_new[0])
    pushType(types, _types, 'atmos', file.size_new[1])
    pushType(types, _types, 'atmos_plus', file.size_new[2])
  }
  return { types, _types }
}

export const getQualityDetail = async(songInfo: any): Promise<QualityDetailResult> => {
  let id = songInfo.songId
  if (!id) {
    const info: any = await getMusicInfo(songInfo.songmid).catch(() => null)
    if (!info?.songId) throw new Error('获取音质信息失败')
    id = info.songId
  }
  const requestObj = httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)',
    },
    body: {
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        module: 'music.trackInfo.UniformRuleCtrl',
        method: 'CgiGetTrackInfo',
        param: { types: [1], ids: [id], ctx: 0 },
      },
    },
  } as any) as any

  return requestObj.promise.then(({ statusCode, body }: any) => {
    if (statusCode != 200 || body?.code != 0) throw new Error('获取音质信息失败')
    const file = body.req?.data?.tracks?.[0]?.file
    if (!file) throw new Error('获取音质信息失败')
    return parseTrackFile(file)
  })
}

const fetchBatch = async(songIds: Array<string | number>): Promise<Record<string, QualityDetailResult>> => {
  const requestObj = httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)',
    },
    body: {
      comm: { ct: '19', cv: '1859', uin: '0' },
      req: {
        module: 'music.trackInfo.UniformRuleCtrl',
        method: 'CgiGetTrackInfo',
        param: { types: Array(songIds.length).fill(1), ids: songIds, ctx: 0 },
      },
    },
  } as any) as any

  return requestObj.promise.then(({ statusCode, body }: any) => {
    const map: Record<string, QualityDetailResult> = {}
    if (statusCode != 200 || body?.code != 0) return map
    for (const track of body.req?.data?.tracks ?? []) {
      if (!track?.file) continue
      const detail = parseTrackFile(track.file)
      if (detail.types.length) map[String(track.id)] = detail
    }
    return map
  }).catch(() => ({}))
}

/**
 * 批量获取歌单歌曲的音质详情，返回 { [songId]: { types, _types } }
 */
export const getBatchMusicQualityInfo = async(rawList: any[]): Promise<Record<string, QualityDetailResult>> => {
  const ids = (rawList || []).filter(item => item?.id != null).map(item => item.id)
  if (!ids.length) return {}
  const chunks: Array<Array<string | number>> = []
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100))
  const maps = await Promise.all(chunks.map(fetchBatch))
  const result: Record<string, QualityDetailResult> = {}
  for (const map of maps) Object.assign(result, map)
  return result
}

const TX_QUALITY_RANK: LX.Quality[] = ['master', 'atmos_plus', 'atmos', 'hires', 'flac', '320k', '128k']

const mergeTxQualityDetail = (item: any, detail: QualityDetailResult) => {
  if (!detail?.types?.length) return false
  if (!item._types) item._types = {}
  if (!Array.isArray(item.types)) item.types = []
  let changed = false
  for (const quality of detail.types) {
    if (!item._types[quality.type]) {
      item._types[quality.type] = detail._types[quality.type] ?? { size: quality.size ?? null }
      changed = true
    }
  }
  if (!changed) return false
  const existingTypes = new Map<string, any>()
  for (const type of item.types) {
    if (type?.type) existingTypes.set(type.type, type)
  }
  const types: any[] = []
  for (const type of TX_QUALITY_RANK) {
    const quality = item._types[type]
    if (!quality) continue
    types.push(existingTypes.get(type) ?? { type, size: quality.size ?? null })
  }
  item.types = types
  return true
}

/**
 * 为搜索、歌手、榜单等列表项补齐 QQ 音乐 master / atmos 等音质档位。
 * 部分列表接口不返回 file.size_new，只能通过 CgiGetTrackInfo 批量获取。
 */
export const patchTxQualityList = async(list: any[], maxCount = 1000): Promise<any[]> => {
  if (!Array.isArray(list) || !list.length) return list
  const targets = list.filter(item => item?.songId != null && !item?._types?.master && !item?._types?.atmos_plus).slice(0, maxCount)
  if (!targets.length) return list

  try {
    const qualityMap = await getBatchMusicQualityInfo(targets.map(item => ({ id: item.songId })))
    for (const item of targets) {
      const detail = qualityMap[String(item.songId)]
      if (!detail?.types?.length) continue
      mergeTxQualityDetail(item, detail)
    }
  } catch (err) {
    console.warn('tx list patch quality failed', err)
  }
  return list
}
