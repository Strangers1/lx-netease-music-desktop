import { formatPlayTime, sizeFormate } from '../../index'
import { formatSingerName } from '../utils'
import { getMobileComm, signRequest } from './utils'
import { patchTxQualityList } from './quality_detail'

const successCode = 0

export const signedMusicuRequest = async(req, retryNum = 0) => {
  if (retryNum > 2) throw new Error('获取数据失败')
  let result
  try {
    result = await signRequest({
      comm: getMobileComm(),
      req,
    })
  } catch (err) {
    return signedMusicuRequest(req, ++retryNum)
  }
  const body = result.body
  if (!body || !body.req || body.code != successCode || body.req.code != successCode) {
    return signedMusicuRequest(req, ++retryNum)
  }
  return body.req.data
}

const getCover = (songInfo) => {
  const albumMid = songInfo.album?.mid || ''
  const singerMid = songInfo.singer?.find?.(s => s.mid)?.mid || ''
  if (albumMid && albumMid !== '空') return `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg`
  if (singerMid) return `https://y.gtimg.cn/music/photo_new/T001R500x500M000${singerMid}.jpg`
  return ''
}

export const filterMusicInfoItem = (songInfo) => {
  const types = []
  const _types = {}
  const file = songInfo.file || {}
  if (file.size_128mp3 && file.size_128mp3 != 0) {
    let size = sizeFormate(file.size_128mp3)
    types.push({ type: '128k', size })
    _types['128k'] = { size }
  }
  if (file.size_320mp3 && file.size_320mp3 !== 0) {
    let size = sizeFormate(file.size_320mp3)
    types.push({ type: '320k', size })
    _types['320k'] = { size }
  }
  if (file.size_flac && file.size_flac != 0) {
    let size = sizeFormate(file.size_flac)
    types.push({ type: 'flac', size })
    _types.flac = { size }
  }
  if (file.size_hires) {
    let size = sizeFormate(file.size_hires)
    types.push({ type: 'hires', size })
    _types.hires = { size }
  }
  if (Array.isArray(file.size_new)) {
    if (file.size_new[0]) {
      let size = sizeFormate(file.size_new[0])
      types.push({ type: 'master', size })
      _types.master = { size }
    }
    if (file.size_new[1]) {
      let size = sizeFormate(file.size_new[1])
      types.push({ type: 'atmos', size })
      _types.atmos = { size }
    }
    if (file.size_new[2]) {
      let size = sizeFormate(file.size_new[2])
      types.push({ type: 'atmos_plus', size })
      _types.atmos_plus = { size }
    }
  }

  const albumMid = songInfo.album?.mid ?? ''
  const albumName = songInfo.album?.name ?? ''
  const artists = (songInfo.singer || []).map(s => ({
    id: String(s.mid || s.id || ''),
    name: s.name || '',
  })).filter(s => s.name)

  return {
    source: 'tx',
    singer: formatSingerName(songInfo.singer, 'name'),
    artists,
    name: songInfo.title || songInfo.name || '',
    albumName,
    albumId: albumMid || songInfo.album?.id || '',
    albumMid,
    interval: formatPlayTime(songInfo.interval),
    songId: songInfo.id,
    songmid: songInfo.mid || songInfo.id,
    strMediaMid: file.media_mid,
    img: getCover(songInfo),
    types,
    _types,
    typeUrl: {},
  }
}

const formatCover = (url) => {
  if (!url) return ''
  return url.replace(/^http:\/\//, 'https://')
}

export default {
  async getInfo(id) {
    if (!id) throw new Error('歌手ID不能为空')
    const [singerData, albumData, songData] = await Promise.all([
      signedMusicuRequest({
        module: 'music.musichallSinger.SingerInfoInter',
        method: 'GetSingerDetail',
        param: {
          singer_mids: [String(id)],
          group_singer: 1,
          wiki_singer: 1,
          ex_singer: 1,
          pic: 1,
          photos: 1,
        },
      }),
      signedMusicuRequest({
        module: 'music.musichallAlbum.AlbumListServer',
        method: 'GetAlbumList',
        param: {
          singerMid: String(id),
          begin: 0,
          num: 1,
          order: 0,
          songNumTag: 0,
        },
      }).catch(() => null),
      signedMusicuRequest({
        module: 'musichall.song_list_server',
        method: 'GetSingerSongList',
        param: {
          singerMid: String(id),
          begin: 0,
          num: 1,
          order: 1,
        },
      }).catch(() => null),
    ])
    const singer = singerData?.singer_list?.[0] || {}
    const basic = singer.basic_info || {}
    const ex = singer.ex_info || {}
    let desc = ex.desc || ''
    if (!desc && singer.wiki) {
      const matched = String(singer.wiki).match(/<desc><!\[CDATA\[([\s\S]*?)\]\]><\/desc>/)
      if (matched) desc = matched[1].trim()
    }
    const avatar = formatCover(singer.pic?.pic || singer.pic?.big_white || '')
    return {
      source: 'tx',
      id: basic.singer_mid || id,
      info: {
        name: basic.name || '',
        avatar,
        cover: avatar,
        alias: [],
        desc,
      },
      count: {
        music: Number(songData?.totalNum) || 0,
        album: Number(albumData?.total) || 0,
      },
    }
  },

  async getAlbumList(id, page = 1, limit = 100) {
    if (!id) throw new Error('歌手ID不能为空')
    const begin = (page - 1) * limit
    const data = await signedMusicuRequest({
      module: 'music.musichallAlbum.AlbumListServer',
      method: 'GetAlbumList',
      param: {
        singerMid: String(id),
        begin,
        num: limit,
        order: 0,
        songNumTag: 0,
      },
    })
    const rawList = data?.albumList || data?.list || []
    const list = rawList.map(item => {
      const mid = item.albumMid || item.mid || ''
      return {
        id: mid || item.albumID || item.id,
        mid,
        count: item.totalNum ?? item.total_num ?? 0,
        publishTime: item.publishDate || item.time_public || '',
        info: {
          name: item.albumName || item.name || '',
          author: item.singerName || item.singer_name || '',
          img: mid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${mid}.jpg` : '',
          desc: item.desc || '',
        },
      }
    })
    return {
      source: 'tx',
      list,
      page,
      limit,
      total: Number(data?.total ?? data?.totalNum ?? data?.total_num ?? list.length) || list.length,
    }
  },

  async getSongList(id, page = 1, limit = 100, sort = 'hot') {
    if (!id) throw new Error('歌手ID不能为空')
    const begin = (page - 1) * limit
    const data = await signedMusicuRequest({
      module: 'musichall.song_list_server',
      method: 'GetSingerSongList',
      param: {
        singerMid: String(id),
        begin,
        num: limit,
        order: sort === 'hot' ? 1 : 0,
      },
    })
    const rawList = data?.songList || data?.list || []
    const list = rawList
      .map(item => item.songInfo || item)
      .filter(item => item?.file?.media_mid)
      .map(item => filterMusicInfoItem(item))
    try {
      await patchTxQualityList(list)
    } catch (err) {
      console.log('tx singer songs quality patch failed', err)
    }
    return {
      source: 'tx',
      list,
      page,
      limit,
      total: Number(data?.totalNum ?? data?.total_num ?? list.length) || list.length,
    }
  },
}
