import { createHttpFetch } from './utils'
import { filterMusicInfoList } from './musicInfo'
import { formatPlayCount } from '../../index'

const splitArtists = (singer, singerId, fallbackImage = '') => {
  const names = String(singer || '').split(/[|、]/).map(name => name.trim()).filter(Boolean)
  const ids = String(singerId || '').split(/[|,]/).map(id => id.trim()).filter(Boolean)
  return names.map((name, index) => ({
    id: ids[index] || (names.length === 1 ? ids[0] || '' : ''),
    name,
  }))
}

const attachArtists = (list, artists) => {
  if (!artists?.length) return list
  const map = new Map(artists.map(item => [item.name, item.id]))
  return list.map(item => ({
    ...item,
    artists: String(item.singer || '').split(/[、]/).map(name => name.trim()).filter(Boolean).map(name => ({
      id: map.get(name) || '',
      name,
    })),
  }))
}

export default {
  /**
   * 通过AlbumId获取专辑
   * @param {*} id
   * @param {*} page
   */
  async getAlbumDetail(id, page = 1) {
    const data = await createHttpFetch(`http://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/queryAlbumSong?albumId=${id}&pageNo=${page}`)
    if (!data?.songList) return Promise.reject(new Error('Get album list error.'))

    const rawList = data.songList
    let songList = filterMusicInfoList(rawList)
    const listInfo = await this.getAlbumInfo(id)
    const generalArtists = splitArtists(listInfo.author, listInfo.singerId)
    songList = attachArtists(songList, generalArtists)
    // 保留歌曲自身的歌手 ID（若接口返回）
    songList = songList.map((item, index) => {
      const raw = rawList[index] || {}
      const ownArtists = splitArtists(raw.singer || raw.artist || '', raw.singerId || '')
      return ownArtists.length ? { ...item, artists: ownArtists } : item
    })

    return {
      list: songList || [],
      page,
      limit: rawList.length,
      total: Number(data.totalCount) || listInfo.total || rawList.length,
      source: 'mg',
      info: {
        name: listInfo.name,
        img: listInfo.image,
        desc: listInfo.desc,
        author: listInfo.author,
        artists: generalArtists,
        publishTime: listInfo.publishTime || '',
        play_count: listInfo.play_count,
      },
    }
  },
  /**
   * 通过AlbumId获取专辑信息
   * @param {*} id
   */
  async getAlbumInfo(id) {
    const info = await createHttpFetch(`https://app.c.nf.migu.cn/MIGUM3.0/resource/album/v2.0?albumId=${id}`)
    if (!info) return Promise.reject(new Error('Get album info error.'))

    return {
      name: info.title,
      image: info.imgItems?.length ? info.imgItems[0].img : null,
      desc: info.summary,
      author: info.singer,
      singerId: info.singerId || '',
      publishTime: info.publishTime || info.publishDate || '',
      play_count: formatPlayCount(info.opNumItem?.playNum ?? 0),
      total: Number(info.totalCount) || 0,
    }
  },
  async getAlbum(id) {
    const all = []
    let total = 0
    let info = null
    let page = 1
    while (page <= 20) {
      const data = await this.getAlbumDetail(id, page)
      if (page === 1) info = data.info
      total = Number(data.total) || total
      const list = data.list || []
      if (!list.length) break
      all.push(...list)
      if (total > 0 ? all.length >= total : list.length < 50) break
      page++
    }
    return {
      list: all,
      info: {
        id: String(id),
        name: info?.name || '',
        picUrl: info?.img || '',
        description: info?.desc || '',
        artists: info?.artists || [],
        publishTime: info?.publishTime || '',
        source: 'mg',
        size: total || all.length,
      },
    }
  },
}
