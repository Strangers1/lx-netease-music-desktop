import { getMusicInfosByList } from './musicInfo'
import { createHttpFetch } from './util'

const splitNames = (singer) => String(singer || '').split(/[、]/).map(name => name.trim()).filter(Boolean)

export default {
  /**
   * 获取歌手信息
   * @param {*} id
   */
  getInfo(id) {
    if (id == 0) throw new Error('歌手不存在') // kg源某些歌曲在歌手没被kg收录时返回的歌手id为0
    return createHttpFetch(`http://mobiles.kugou.com/api/v5/singer/info?singerid=${id}`).then(body => {
      if (!body) throw new Error('get singer info faild.')
      const avatar = String(body.imgurl || '').replace(/\{size\}/g, '480')
      return {
        source: 'kg',
        id: body.singerid || id,
        info: {
          name: body.singername || '',
          desc: body.intro || body.profile || '',
          avatar,
          cover: avatar,
          alias: body.alias ? String(body.alias).split(/[、,，]/).filter(Boolean) : [],
          gender: body.grade === 1 ? 'man' : 'woman',
        },
        count: {
          music: Number(body.songcount) || 0,
          album: Number(body.albumcount) || 0,
        },
      }
    })
  },
  /**
   * 获取歌手专辑列表
   * @param {*} id
   * @param {*} page
   * @param {*} limit
   */
  getAlbumList(id, page = 1, limit = 10) {
    if (id == 0) throw new Error('歌手不存在')
    return createHttpFetch(`http://mobiles.kugou.com/api/v5/singer/album?singerid=${id}&page=${page}&pagesize=${limit}`).then(body => {
      if (!body.info) throw new Error('get singer album list faild.')

      const list = this.filterAlbumList(body.info)
      return {
        source: 'kg',
        list,
        limit,
        page,
        total: body.total,
      }
    })
  },
  /**
   * 获取歌手歌曲列表
   * @param {*} id
   * @param {*} page
   * @param {*} limit
   */
  async getSongList(id, page = 1, limit = 100) {
    if (id == 0) throw new Error('歌手不存在')
    const [body, info] = await Promise.all([
      createHttpFetch(`http://mobiles.kugou.com/api/v5/singer/song?singerid=${id}&page=${page}&pagesize=${limit}`),
      this.getInfo(id).catch(() => null),
    ])
    if (!body.info) throw new Error('get singer song list faild.')

    const list = await getMusicInfosByList(body.info)
    const singerName = info?.info?.name || ''
    const singerId = String(id)
    for (const item of list) {
      const names = splitNames(item.singer)
      item.artists = names.map(name => ({
        id: name === singerName ? singerId : '',
        name,
      }))
    }
    return {
      source: 'kg',
      list,
      limit,
      page,
      total: body.total,
    }
  },
  filterAlbumList(raw) {
    return raw.map(item => {
      return {
        id: item.albumid,
        count: item.songcount,
        publishTime: item.publishtime || '',
        info: {
          name: item.albumname,
          author: item.singername,
          img: String(item.imgurl || '').replace(/\{size\}/g, '480'),
          desc: item.intro || '',
        },
      }
    })
  },
}
