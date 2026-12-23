// https://github.com/Binaryify/NeteaseCloudMusicApi/blob/master/module/song_detail.js
import { httpFetch } from '../../request'
import { weapi } from './utils/crypto'

export default songmid => {
  const requestObj = httpFetch('https://music.163.com/weapi/v3/song/detail', {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
      Referer: 'https://music.163.com/song?id=' + songmid,
      origin: 'https://music.163.com',
    },
    form: weapi({
      c: `[{"id":${songmid}}]`,
      ids: `[${songmid}]`,
    }),
  })
  requestObj.promise = requestObj.promise.then(({ body }) => {
    // console.log(body)
    if (body.code !== 200 || !body.songs.length) return Promise.reject(new Error('获取歌曲信息失败'))
    return body.songs[0]
  })
  return requestObj
}

/**
 * 批量获取网易云歌曲详情，用于补齐历史歌单中缺失的歌手/专辑跳转信息。
 * 返回 { [songId]: { artists, albumId, albumName } }
 */
export const getBatchMusicInfo = async(songIds) => {
  const ids = Array.from(new Set((songIds || [])
    .map(id => Number(id))
    .filter(id => Number.isFinite(id) && id > 0)))
  const result = {}
  if (!ids.length) return result

  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const requestObj = httpFetch('https://music.163.com/weapi/v3/song/detail', {
      method: 'post',
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
        Referer: 'https://music.163.com/',
        origin: 'https://music.163.com',
      },
      form: weapi({
        c: JSON.stringify(chunk.map(id => ({ id }))),
        ids: JSON.stringify(chunk),
      }),
    })
    try {
      const { body } = await requestObj.promise
      if (body?.code !== 200 || !Array.isArray(body.songs)) continue
      for (const song of body.songs) {
        if (song?.id == null) continue
        result[String(song.id)] = {
          artists: (song.ar || []).map(artist => ({ id: artist.id, name: artist.name })),
          albumId: song.al?.id,
          albumName: song.al?.name,
        }
      }
    } catch (err) {
      console.warn('wy batch music info failed', err)
    }
  }
  return result
}

