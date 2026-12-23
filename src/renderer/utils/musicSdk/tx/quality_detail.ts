// 音质详情接口（参考 lx-x / Miquio fork 的 tx quality_detail）
import { httpFetch } from '../../request'
import { sizeFormate } from '@common/utils/common'
import getMusicInfo from './musicInfo'

type QualityMap = Partial<Record<LX.Quality, { size: string | null }>>

const qualityMap: Array<[string, LX.Quality]> = [
  ['size_128mp3', '128k'],
  ['size_320mp3', '320k'],
  ['size_flac', 'flac'],
  ['size_hires', 'hires'],
]

const pushType = (types: LX.Music.MusicQualityType[], _types: QualityMap, type: LX.Quality, size: number) => {
  if (!size || type in _types) return
  const formatted = sizeFormate(size)
  types.push({ type, size: formatted })
  _types[type] = { size: formatted }
}

export const getQualityDetail = async(songInfo: any): Promise<{ types: LX.Music.MusicQualityType[], _types: QualityMap }> => {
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

    const types: LX.Music.MusicQualityType[] = []
    const _types: QualityMap = {}
    for (const [field, type] of qualityMap) {
      pushType(types, _types, type, file[field])
    }
    if (Array.isArray(file.size_new)) {
      // size_new[0]=master [1]=atmos [2]=atmos_plus
      const map: Array<[number, LX.Quality]> = [
        [0, 'master'],
        [1, 'atmos'],
        [2, 'atmos_plus'],
      ]
      for (const [index, type] of map) {
        pushType(types, _types, type, file.size_new[index])
      }
    }
    return { types, _types }
  })
}
