import { httpFetch } from '../../request'
import { decodeName, formatPlayTime } from '../../index'
import { formatSinger, objStr2JSON } from './util'
import musicSearch from './musicSearch'
import { kwWebApi } from './webApi'

const parseBody = (body) => {
  if (typeof body !== 'string') return body
  try {
    return JSON.parse(body)
  } catch (err) {
    return objStr2JSON(body)
  }
}

const fixImageUrl = (url, type = 'album') => {
  if (!url) return ''
  if (/^https?:\/\//.test(url)) return url.replace(/^http:\/\//, 'https://')
  if (url.startsWith('//')) return 'https:' + url
  if (type === 'artist') return `https://img4.kuwo.cn/star/starheads/240/${url.replace(/^120\//, '')}`
  return `https://img1.kuwo.cn/star/albumcover/${url.replace(/^120\//, '500/')}`
}

const buildArtists = (artistNames, artistIds = []) => {
  const names = String(artistNames || '').split(/[&、]/).map(name => decodeName(name).trim()).filter(Boolean)
  const ids = String(artistIds || '').split(/[&,]/).map(id => id.trim()).filter(Boolean)
  return names.map((name, index) => ({
    id: ids[index] || (names.length === 1 ? ids[0] || '' : ''),
    name,
  }))
}

const normalizeArtistCover = (url) => {
  if (!url) return ''
  let result = String(url).replace(/^http:\/\//, 'https://')
  if (result.startsWith('//')) result = 'https:' + result
  return result.replace(/\/star\/albumcover\/120\//, '/star/albumcover/500/')
}

const buildTypesByLossless = (hasLossless) => {
  const _types = {
    '128k': { size: null },
    '320k': { size: null },
  }
  const types = [{ type: '128k', size: null }, { type: '320k', size: null }]
  if (hasLossless) {
    types.push({ type: 'flac', size: null })
    _types.flac = { size: null }
  }
  return { types, _types }
}

const filterArtistSongs = (rawList = []) => rawList.map((item) => {
  const { types, _types } = buildTypesByLossless(item.hasLossless)
  const artistId = item.artistid == null ? '' : String(item.artistid)
  return {
    name: decodeName(item.name || ''),
    singer: formatSinger(decodeName(item.artist || '')),
    artists: buildArtists(item.artist || '', [artistId]),
    source: 'kw',
    songmid: String(item.rid || String(item.musicrid || '').replace('MUSIC_', '')),
    albumId: String(item.albumid || ''),
    interval: formatPlayTime(parseInt(item.duration) || 0),
    albumName: decodeName(item.album || ''),
    lrc: null,
    img: normalizeArtistCover(item.albumpic || item.pic || item.pic120 || ''),
    otherSource: null,
    types,
    _types,
    typeUrl: {},
  }
})

export default {
  async getInfo(id) {
    if (!id) throw new Error('歌手ID不能为空')
    const url = `http://search.kuwo.cn/r.s?stype=artistinfo&artistid=${id}&encoding=utf&vipver=MUSIC_9.1.0`
    const { body, statusCode } = await httpFetch(url).promise
    if (statusCode !== 200) throw new Error('获取歌手信息失败')
    const data = parseBody(body)
    if (!data || !data.name) throw new Error('获取歌手信息失败')
    const avatar = fixImageUrl(data.hts_pic || data.pic || '', 'artist')
    return {
      source: 'kw',
      id: String(data.id || id),
      info: {
        name: decodeName(data.name || ''),
        avatar,
        cover: avatar,
        alias: data.aartist ? [decodeName(data.aartist)] : [],
        desc: decodeName(data.desc || ''),
        gender: data.gender,
      },
      count: {
        music: Number(data.musicnum) || 0,
        album: Number(data.albumnum) || 0,
      },
    }
  },

  async getAlbumList(id, page = 1, limit = 100) {
    if (!id) throw new Error('歌手ID不能为空')
    try {
      const data = await kwWebApi('/api/www/artist/artistAlbum', {
        artistid: String(id),
        pn: String(page),
        rn: String(limit),
      })
      const list = (data?.albumList || []).map(item => ({
        id: String(item.albumid || item.id || ''),
        count: Number(item.songnum || item.songcount) || 0,
        publishTime: item.releaseDate || item.pub || item.publish_time || '',
        info: {
          name: decodeName(item.album || item.name || ''),
          author: decodeName(item.artist || ''),
          img: fixImageUrl(item.pic || item.img || '', 'album'),
          desc: decodeName(item.albuminfo || item.info || ''),
        },
      }))
      return {
        source: 'kw',
        list,
        page,
        limit,
        total: Number(data?.total) || list.length,
      }
    } catch (err) {
      console.log('kw artist album web api failed, fallback to legacy', err)
    }
    const url = `http://search.kuwo.cn/r.s?stype=albumlist&artistid=${id}&pn=${page - 1}&rn=${limit}&encoding=utf&vipver=MUSIC_9.1.0&rformat=json`
    const { body, statusCode } = await httpFetch(url).promise
    if (statusCode !== 200) throw new Error('获取歌手专辑失败')
    const data = parseBody(body)
    const rawList = data?.albumlist || []
    const list = rawList.map(item => ({
      id: String(item.albumid || item.id || ''),
      count: Number(item.songnum || item.songcount) || 0,
      publishTime: item.pub || item.publish_time || '',
      info: {
        name: decodeName(item.name || ''),
        author: decodeName(item.artist || ''),
        img: fixImageUrl(item.pic || item.img || '', 'album'),
        desc: decodeName(item.info || ''),
      },
    }))
    const total = Number(data?.total ?? data?.TOTAL) || list.length
    return {
      source: 'kw',
      list,
      page,
      limit,
      total,
    }
  },

  async getSongList(id, page = 1, limit = 100) {
    if (!id) throw new Error('歌手ID不能为空')
    try {
      const data = await kwWebApi('/api/www/artist/artistMusic', {
        artistid: String(id),
        pn: String(page),
        rn: String(Math.min(limit, 100)),
      })
      const list = filterArtistSongs(data?.list || [])
      try {
        await musicSearch.patchMissingCovers(list)
      } catch (err) {
        console.log('kw singer songs cover patch failed', err)
      }
      return {
        source: 'kw',
        list,
        page,
        limit,
        total: Number(data?.total) || list.length,
      }
    } catch (err) {
      console.log('kw artist songs web api failed, fallback to legacy', err)
    }
    const url = `http://search.kuwo.cn/r.s?client=kt&stype=artistlist&artistid=${id}&pn=${page - 1}&rn=${limit}&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1`
    const { body, statusCode } = await httpFetch(url).promise
    if (statusCode !== 200) throw new Error('获取歌手歌曲失败')
    const data = parseBody(body)
    const rawList = data?.abslist || []
    const list = musicSearch.handleResult(rawList)
    try {
      await musicSearch.patchMissingCovers(list)
    } catch (err) {
      console.log('kw singer songs cover patch failed', err)
    }
    const total = Number(data?.TOTAL ?? data?.total) || list.length
    return {
      source: 'kw',
      list,
      page,
      limit,
      total,
    }
  },
}

export { buildArtists, fixImageUrl }
