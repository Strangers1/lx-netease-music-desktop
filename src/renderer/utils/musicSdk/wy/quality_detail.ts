// 音质详情接口（参考 lx-x / Miquio fork 的 wy quality_detail）
// https://music.163.com/api/song/music/detail/get
// 该接口返回 l/m/h/sq/hr/jm/je 等档位字段，是获取「母带(jm)」「臻音(je)」和 Hi-Res(hr) 的途径
import { httpFetch } from '../../request'
import { sizeFormate } from '@common/utils/common'

type QualityMap = Partial<Record<LX.Quality, { size: string | null, hash?: string }>>

interface QualityDetailResult {
  types: LX.Music.MusicQualityType[]
  _types: QualityMap
}

const qualityMap: Array<[string, LX.Quality]> = [
  ['l', '128k'],
  ['m', '128k'],
  ['h', '320k'],
  ['sq', 'flac'],
  ['hr', 'hires'],
  ['jm', 'master'],
  ['je', 'atmos'],
]

const fetchQualityDetail = async(songId: string | number): Promise<QualityDetailResult> => {
  const requestObj = httpFetch(`https://music.163.com/api/song/music/detail/get?songId=${songId}`, {
    method: 'get',
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
      Referer: 'https://music.163.com/',
    },
  } as any) as any

  return requestObj.promise.then(({ statusCode, body }: any) => {
    if (statusCode != 200 || body?.code != 200) throw new Error('获取音质信息失败')

    const data = body.data || {}
    const types: LX.Music.MusicQualityType[] = []
    const _types: QualityMap = {}
    for (const [field, type] of qualityMap) {
      const size = data[field]?.size
      if (size == null || type in _types) continue
      const formatted = sizeFormate(size)
      types.push({ type, size: formatted })
      _types[type] = { size: formatted }
    }

    return { types, _types }
  })
}

export const getQualityDetail = async(songInfo: any) => fetchQualityDetail(songInfo.songmid ?? songInfo.id)

/**
 * 批量获取音质详情，返回 { [songId]: { types, _types } }
 * 限制并发，避免歌单一次加载大量歌曲时瞬间发出过多请求
 */
export const getBatchQualityList = async(songIds: Array<string | number>): Promise<Record<string, QualityDetailResult>> => {
  const ids = Array.from(new Set((songIds || []).filter(id => id != null)))
  if (!ids.length) return {}

  const map: Record<string, QualityDetailResult> = {}
  for (let i = 0; i < ids.length; i += 20) {
    const chunk = ids.slice(i, i + 20)
    const results = await Promise.all(chunk.map(async id => fetchQualityDetail(id).catch(() => null)))
    chunk.forEach((id, index) => {
      const result = results[index]
      if (result) map[String(id)] = result
    })
  }
  return map
}

const WY_QUALITY_RANK: LX.Quality[] = ['master', 'atmos_plus', 'atmos', 'hires', 'flac', '320k', '128k']

/**
 * 为歌单/专辑/榜单等列表项补齐网易云 master / atmos 等音质档位。
 * 这些档位通常不会出现在 playlist/detail、album 等接口返回的 privilege.maxBrLevel 中，
 * 只能通过 song/music/detail/get 获取。
 */
export const patchWyQualityList = async(list: any[], maxCount = 1000): Promise<any[]> => {
  if (!Array.isArray(list) || !list.length) return list
  const targets = list.filter(item => item?.songmid && !item?._types?.master && !item?._types?.atmos_plus).slice(0, maxCount)
  if (!targets.length) return list

  try {
    const qualityMap = await getBatchQualityList(targets.map(item => item.songmid))
    for (const item of targets) {
      const detail = qualityMap[String(item.songmid)]
      if (!detail?.types?.length) continue
      const merged = { ...(item._types ?? {}), ...detail._types }
      const types: LX.Music.MusicQualityType[] = []
      for (const type of WY_QUALITY_RANK) {
        const quality = merged[type]
        if (!quality) continue
        const qualityItem: LX.Music.MusicQualityType = {
          type,
          size: quality.size ?? null,
          ...(quality.hash ? { hash: quality.hash } : {}),
        }
        types.push(qualityItem)
      }
      item._types = merged
      item.types = types
    }
  } catch (err) {
    console.warn('wy playlist patch quality failed', err)
  }
  return list
}
