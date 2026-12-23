import { filterMusicInfoItem, signedMusicuRequest } from './artist'
import { patchTxQualityList } from './quality_detail'

const coverUrl = (albumMid) => albumMid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` : ''

export default {
  async getAlbumInfo(id) {
    if (!id) throw new Error('专辑ID不能为空')
    const data = await signedMusicuRequest({
      module: 'music.musichallAlbum.AlbumInfoServer',
      method: 'GetAlbumDetail',
      param: {
        albumMId: String(id),
      },
    })
    const basicInfo = data?.basicInfo || {}
    const rawSingers = data?.singer?.singerList || data?.singers || []
    const artists = rawSingers.map(item => ({
      id: String(item.mid || item.singerMid || item.singerID || ''),
      name: item.name || item.singerName || '',
    })).filter(item => item.name)
    const albumMid = basicInfo.albumMid || String(id)
    return {
      id: albumMid,
      mid: albumMid,
      name: basicInfo.albumName || basicInfo.name || '',
      picUrl: coverUrl(albumMid),
      artists,
      description: basicInfo.desc || basicInfo.description || '',
      publishTime: basicInfo.publishDate || basicInfo.time_public || '',
      source: 'tx',
    }
  },

  async getAlbum(id) {
    if (!id) throw new Error('专辑ID不能为空')
    const albumMid = String(id)
    const pageSize = 100
    const rawSongs = []
    const seen = new Set()
    let totalNum = 0
    let begin = 0
    let hasMore = true
    for (let page = 0; page < 30 && hasMore; page++) {
      const data = await signedMusicuRequest({
        module: 'music.musichallAlbum.AlbumSongList',
        method: 'GetAlbumSongList',
        param: {
          albumMid,
          begin,
          num: pageSize,
        },
      })
      const pageList = data?.songList || data?.list || []
      totalNum = Number(data?.totalNum ?? data?.total_num ?? totalNum) || totalNum
      if (!pageList.length) break
      let added = 0
      for (const item of pageList) {
        const songInfo = item.songInfo || item
        const key = songInfo.mid || songInfo.id || `${page}-${added}`
        if (seen.has(key)) continue
        seen.add(key)
        rawSongs.push(songInfo)
        added++
      }
      begin += pageList.length
      if (!added) break
      hasMore = totalNum ? rawSongs.length < totalNum : pageList.length >= pageSize
    }
    rawSongs.sort((a, b) => {
      const ai = a.index_album ?? a.index_cd ?? a.id ?? Infinity
      const bi = b.index_album ?? b.index_cd ?? b.id ?? Infinity
      return ai - bi
    })
    const list = rawSongs
      .filter(item => item?.file?.media_mid)
      .map(item => filterMusicInfoItem(item))
    try {
      await patchTxQualityList(list)
    } catch (err) {
      console.log('tx album songs quality patch failed', err)
    }
    const info = await this.getAlbumInfo(albumMid).catch(() => ({
      id: albumMid,
      mid: albumMid,
      name: '',
      picUrl: coverUrl(albumMid),
      artists: [],
      description: '',
      publishTime: '',
      source: 'tx',
    }))
    info.size = totalNum || list.length
    return {
      list,
      info,
    }
  },
}
