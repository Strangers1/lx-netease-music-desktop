// 音质详情接口（参考 lx-x / Miquio fork 的 kg quality_detail）
// https://gateway.kugou.com/goodsmstore/v1/get_res_privilege
import { httpFetch } from '../../request'
import { sizeFormate } from '@common/utils/common'

type QualityMap = Partial<Record<LX.Quality, { size: string | null, hash?: string }>>

const qualityMap: Record<string, LX.Quality> = {
  128: '128k',
  320: '320k',
  flac: 'flac',
  high: 'hires',
  viper_atmos: 'atmos',
  viper_tape: 'atmos_plus',
  viper_clear: 'master',
}

const parseGoods = (goods: any[]) => {
  const types: LX.Music.MusicQualityTypeKg[] = []
  const _types: QualityMap = {}
  for (const item of goods || []) {
    const type = qualityMap[item?.quality]
    const size = item?.info?.filesize
    if (!type || !size || _types[type]) continue
    const formatted = sizeFormate(size)
    const info: { size: string | null, hash?: string } = { size: formatted }
    if (item.hash) info.hash = item.hash
    _types[type] = info
    const qualityInfo: LX.Music.MusicQualityTypeKg = { type, size: formatted, hash: item.hash ?? '' }
    types.push(qualityInfo)
  }
  return { types, _types }
}

export const getQualityDetail = async(songInfo: any): Promise<{ types: LX.Music.MusicQualityTypeKg[], _types: QualityMap }> => {
  const requestObj = httpFetch(
    `https://gateway.kugou.com/goodsmstore/v1/get_res_privilege?appid=1005&clientver=20049&clienttime=${Date.now()}&mid=NeZha`,
    {
      method: 'post',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/89.0.4389.82 Safari/537.36',
      },
      body: {
        behavior: 'play',
        clientver: '20049',
        resource: [{ id: 0, type: 'audio', hash: songInfo.hash }],
        area_code: '1',
        quality: '128',
        qualities: ['128', '320', 'flac', 'high', 'dolby', 'viper_atmos', 'viper_tape', 'viper_clear'],
      },
    } as any,
  ) as any

  return requestObj.promise.then(({ statusCode, body }: any) => {
    if (statusCode != 200 || body?.error_code != 0) throw new Error('获取音质信息失败')
    const songData = body.data?.[0]
    return parseGoods(songData?.relate_goods)
  })
}

interface BatchQualityResult {
  types: LX.Music.MusicQualityTypeKg[]
  _types: QualityMap
}

// 批量版：一次请求补多首歌的档位，避免逐首请求导致搜索加载变慢
export const getBatchQualityList = async(hashList: string[]): Promise<Record<string, BatchQualityResult>> => {
  const hashes = (hashList || []).filter(Boolean)
  if (!hashes.length) return {}
  const requestObj = httpFetch(
    `https://gateway.kugou.com/goodsmstore/v1/get_res_privilege?appid=1005&clientver=20049&clienttime=${Date.now()}&mid=NeZha`,
    {
      method: 'post',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/89.0.4389.82 Safari/537.36',
      },
      body: {
        behavior: 'play',
        clientver: '20049',
        resource: hashes.map(hash => ({ id: 0, type: 'audio', hash })),
        area_code: '1',
        quality: '128',
        qualities: ['128', '320', 'flac', 'high', 'dolby', 'viper_atmos', 'viper_tape', 'viper_clear'],
      },
    } as any,
  ) as any

  return requestObj.promise.then(({ statusCode, body }: any) => {
    const map: Record<string, BatchQualityResult> = {}
    if (statusCode != 200 || body?.error_code != 0) return map
    ;(body.data ?? []).forEach((songData: any, index: number) => {
      const hash = hashes[index]
      if (!hash) return
      const { types, _types } = parseGoods(songData?.relate_goods)
      if (types.length) map[hash] = { types, _types }
    })
    return map
  }).catch(() => ({}))
}
