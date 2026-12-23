import { httpFetch } from '../../request'
import { decodeName, formatPlayTime } from '../../index'
import { formatSinger, objStr2JSON } from './util'

// let requestObj_list
export default {
  limit_list: 36,
  limit_song: 1000,
  filterListDetail(rawList, albumName, albumId, albumArtists = []) {
    // console.log(rawList)
    // console.log(rawList.length, rawList2.length)
    return rawList.map((item, inedx) => {
      let formats = (item.formats || '').split('|')
      let types = []
      let _types = {}
      if (formats.includes('MP3128')) {
        types.push({ type: '128k', size: null })
        _types['128k'] = {
          size: null,
        }
      }
      // if (formats.includes('MP3192')) {
      //   types.push({ type: '192k', size: null })
      //   _types['192k'] = {
      //     size: null,
      //   }
      // }
      if (formats.includes('MP3H')) {
        types.push({ type: '320k', size: null })
        _types['320k'] = {
          size: null,
        }
      }
      // if (formats.includes('AL')) {
      //   types.push({ type: 'ape', size: null })
      //   _types.ape = {
      //     size: null,
      //   }
      // }
      if (formats.includes('ALFLAC')) {
        types.push({ type: 'flac', size: null })
        _types.flac = {
          size: null,
        }
      }
      if (formats.includes('HIRFLAC')) {
        types.push({ type: 'hires', size: null })
        _types.hires = {
          size: null,
        }
      }
      if (formats.includes('ZPLY')) {
        types.push({ type: 'master', size: null })
        _types.master = {
          size: null,
        }
      }
      if (formats.includes('ZPGA501')) {
        types.push({ type: 'atmos_plus', size: null })
        _types.atmos_plus = {
          size: null,
        }
      }
      if (formats.includes('ZPGA201')) {
        types.push({ type: 'atmos', size: null })
        _types.atmos = {
          size: null,
        }
      }
      // types.reverse()
      const artistNames = formatSinger(decodeName(item.artist || '')).split(/[&、]/).map(name => name.trim()).filter(Boolean)
      const artistIds = String(item.allartistid || item.artistid || '').split(/[&,]/).map(id => id.trim()).filter(Boolean)
      let img = item.img || item.pic || ''
      if (!img && item.web_albumpic_short) {
        img = 'https://img1.kuwo.cn/star/albumcover/' + String(item.web_albumpic_short).replace(/^120\//, '500/')
      } else if (!img && item.pic120) {
        img = String(item.pic120).replace(/\/star\/albumcover\/120\//, '/star/albumcover/500/')
      }
      img = String(img || '').replace(/^http:\/\//, 'https://')
      return {
        singer: formatSinger(decodeName(item.artist)),
        artists: artistNames.map((name, index) => ({
          id: artistIds[index] || (artistNames.length === 1 ? artistIds[0] || '' : ''),
          name,
        })),
        name: decodeName(item.name),
        albumName,
        albumId,
        songmid: item.id,
        source: 'kw',
        interval: item.duration ? formatPlayTime(parseInt(item.duration)) : null,
        img,
        lrc: null,
        otherSource: null,
        types,
        _types,
        typeUrl: {},
      }
    })
  },
  /**
   * 格式化播放数量
   * @param {*} num
   */
  formatPlayCount(num) {
    if (num > 100000000) return parseInt(num / 10000000) / 10 + '亿'
    if (num > 10000) return parseInt(num / 1000) / 10 + '万'
    return num
  },
  getAlbumListDetail(id, page, retryNum = 0) {
    if (retryNum > 2) return Promise.reject(new Error('try max num'))
    const requestObj_listDetail = httpFetch(`http://search.kuwo.cn/r.s?pn=${page - 1}&rn=${this.limit_song}&stype=albuminfo&albumid=${id}&show_copyright_off=0&encoding=utf&vipver=MUSIC_9.1.0`)
    return requestObj_listDetail.promise.then(({ statusCode, body }) => {
      if (statusCode !== 200) return this.getAlbumListDetail(id, page, ++retryNum)
      body = objStr2JSON(body)
      // console.log(body)
      if (!body.musiclist) return this.getAlbumListDetail(id, page, ++retryNum)
      body.name = decodeName(body.name)
      const artistNames = decodeName(body.artist || '').split(/[&、]/).map(name => name.trim()).filter(Boolean)
      const artistIds = String(body.artistid || '').split(/[&,]/).map(id => id.trim()).filter(Boolean)
      const artists = artistNames.map((name, index) => ({
        id: artistIds[index] || (artistNames.length === 1 ? artistIds[0] || '' : ''),
        name,
      }))
      const img = String(body.img || body.hts_img || '').replace(/^http:\/\//, 'https://')
      return {
        list: this.filterListDetail(body.musiclist, body.name, body.albumid, artists),
        page,
        limit: this.limit_song,
        total: parseInt(body.songnum),
        source: 'kw',
        info: {
          name: body.name,
          img,
          desc: decodeName(body.info),
          author: decodeName(body.artist),
          artists,
          publishTime: body.pub || body.publish_time || body.pubdate || '',
          // play_count: this.formatPlayCount(body.playnum),
        },
      }
    })
  },
  async getAlbum(id) {
    const all = []
    let total = 0
    let info = null
    let page = 1
    while (page <= 20) {
      const data = await this.getAlbumListDetail(id, page)
      if (page === 1) info = data.info
      total = Number(data.total) || total
      const list = data.list || []
      if (!list.length) break
      all.push(...list)
      if (total > 0 ? all.length >= total : list.length < this.limit_song) break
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
        source: 'kw',
        size: total || all.length,
      },
    }
  },
  // getAlbumListDetail(id, page, retryNum = 0) {
  //   if (retryNum > 2) return Promise.reject(new Error('try max num'))
  //   return tokenRequest(`http://www.kuwo.cn/api/www/album/albumInfo?albumId=${id}&pn=${page}&rn=${this.limit_song}&httpsStatus=1`).then((resp) => {
  //     return resp.promise.then(({ statusCode, body }) => {
  //       console.log(body)
  //       return Promise.reject(new Error('failed'))
  //       // if (statusCode !== 200) return this.getAlbumListDetail(id, page, ++retryNum)
  //       // const data = body.data
  //       // console.log(data)
  //       // if (!data.musicList) return this.getAlbumListDetail(id, page, ++retryNum)
  //       // return {
  //       //   list: this.filterListDetail(data.musiclist),
  //       //   page,
  //       //   limit: this.limit_song,
  //       //   total: data.total,
  //       //   source: 'kw',
  //       //   info: {
  //       //     name: data.album,
  //       //     img: data.pic,
  //       //     desc: data.albuminfo,
  //       //     author: data.artist,
  //       //     play_count: this.formatPlayCount(data.playCnt),
  //       //   },
  //       // }
  //     })
  //   })
  // },
}
