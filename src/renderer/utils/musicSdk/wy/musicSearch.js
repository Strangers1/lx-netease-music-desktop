import { sizeFormate, formatPlayTime } from '@common/utils/common'
import { eapiRequest } from './utils/index'
import { getBatchQualityList } from './quality_detail'
import { QUALITYS } from '@common/constants'

// 搜索结果接口返回的 simpleSongData 不含 master/atmos 元数据（jm/je 字段只有
// song/music/detail/get 才有），故列表页需要按需批量补齐。
const MAX_QUALITY_PATCH = 30
const QUALITY_RANK = QUALITYS.filter(q => q != 'flac24bit' && q != 'wav' && q != 'ape')

const buildQualityData = (qualityMap) => {
  const types = []
  const _types = {}
  for (const type of QUALITY_RANK) {
    const item = qualityMap[type]
    if (!item) continue
    types.push({ type, size: item.size ?? null, ...(item.hash ? { hash: item.hash } : {}) })
    _types[type] = item
  }
  return { types, _types }
}

export default {
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,
  musicSearch(str, page, limit) {
    const searchRequest = eapiRequest('/api/search/song/list/page', {
      keyword: str,
      needCorrect: '1',
      channel: 'typing',
      offset: limit * (page - 1),
      scene: 'normal',
      total: page == 1,
      limit,
    })
    return searchRequest.promise.then(({ body }) => body)
  },
  getSinger(singers) {
    const arr = []
    for (const singer of singers || []) arr.push(singer.name)
    return arr.join('、')
  },
  normalizeSong(item) {
    // 兼容新搜索接口 simpleSongData 与旧 cloudsearch 返回的歌曲结构
    if (item?.baseInfo?.simpleSongData) item = item.baseInfo.simpleSongData
    if (item?.album && item?.duration != null && !item.ar) {
      return {
        ...item,
        ar: item.artists || [],
        al: item.album || {},
        dt: item.duration,
        alia: item.alias || [],
        privilege: item.privilege || item.privileges?.[0] || {},
      }
    }
    return item
  },
  handleResult(rawList) {
    if (!rawList) return []
    return rawList.map(rawItem => {
      const item = this.normalizeSong(rawItem)
      const qualityMap = {}
      const privilege = item.privilege || {}

      const addQuality = (type, rawSize) => {
        if (rawSize == null) return
        qualityMap[type] = { size: sizeFormate(rawSize) }
      }

      // 新搜索接口直接返回的高音质体积字段
      if (item.hr?.size != null) addQuality('hires', item.hr.size)
      if (item.jm?.size != null) addQuality('master', item.jm.size)
      if (item.je?.size != null) addQuality('atmos', item.je.size)

      switch (privilege.maxbr) {
        case 999000:
          if (item.sq?.size != null) addQuality('flac', item.sq.size)
          // falls through
        case 320000:
          if (item.h?.size != null) addQuality('320k', item.h.size)
          // falls through
        case 192000:
        case 128000:
          if (item.l?.size != null) addQuality('128k', item.l.size)
          break
      }
      if (!Object.keys(qualityMap).length) {
        if (item.hr) addQuality('hires', item.hr.size)
        if (item.sq) addQuality('flac', item.sq.size)
        if (item.h) addQuality('320k', item.h.size)
        if (item.l) addQuality('128k', item.l.size)
      }

      const { types, _types } = buildQualityData(qualityMap)
      return {
        singer: this.getSinger(item.ar),
        name: item.name,
        alias: item.alia?.join(' / ') || '',
        albumName: item.al?.name || '',
        albumId: item.al?.id,
        artists: item.ar,
        fee: item.fee,
        originCoverType: item.originCoverType,
        mv: item.mv,
        privilege,
        source: 'wy',
        interval: formatPlayTime((item.dt || 0) / 1000),
        songmid: item.id,
        img: item.al?.picUrl || '',
        lrc: null,
        types,
        _types,
        typeUrl: {},
      }
    })
  },
  async search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    if (limit == null) limit = this.limit
    try {
      const result = await this.musicSearch(str, page, limit)
      if (result?.code === 200) {
        let list = this.handleResult(result.data?.resources || [])
        if (!list.length && result.data?.totalCount) list = []
        this.total = result.data?.totalCount || 0
        this.page = page
        this.allPage = Math.ceil(this.total / this.limit)
        await this.patchQualityList(list)
        return { list, allPage: this.allPage, limit: this.limit, total: this.total, source: 'wy' }
      }
    } catch (err) {
      console.warn('wy new search api failed, fallback to cloudsearch', err)
    }
    return this.searchLegacy(str, page, limit)
  },
  // 新接口异常时回退到旧云搜索接口（歌单/歌手等仍使用该接口）
  async searchLegacy(str, page = 1, limit) {
    if (limit == null) limit = this.limit
    const searchRequest = eapiRequest('/api/cloudsearch/pc', {
      s: str,
      type: 1,
      limit,
      total: page == 1,
      offset: limit * (page - 1),
    })
    return searchRequest.promise.then(async({ body: result }) => {
      if (!result || result.code !== 200) throw new Error('search failed')
      const songs = result.result?.songs || []
      const privileges = result.result?.privileges || songs.map(song => song.privilege || {})
      const list = this.handleResult(songs.map((song, index) => ({ ...song, privilege: privileges[index] ?? song.privilege })))
      const total = result.result?.songCount || 0
      await this.patchQualityList(list)
      return {
        list,
        allPage: Math.ceil(total / limit),
        limit,
        total,
        source: 'wy',
      }
    })
  },
  /**
   * 为搜索结果批量补齐音质档位（master / atmos 等只有 song/music/detail/get 才返回）
   */
  async patchQualityList(list) {
    if (!list || !list.length) return list
    const targets = list.slice(0, MAX_QUALITY_PATCH)
    try {
      const qualityMap = await getBatchQualityList(targets.map(item => item.songmid))
      for (const item of targets) {
        const detail = qualityMap[String(item.songmid)]
        if (!detail?.types?.length) continue
        const merged = { ...item._types, ...detail._types }
        item._types = merged
        const data = buildQualityData(merged)
        item.types = data.types
        item._types = data._types
      }
    } catch (err) {
      console.warn('wy search patch quality failed', err)
    }
    return list
  },
  searchSinger(str, page = 1, limit = 20, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    const searchRequest = eapiRequest('/api/cloudsearch/pc', {
      s: str,
      type: 100,
      limit,
      total: page == 1,
      offset: limit * (page - 1),
    })
    return searchRequest.promise.then(({ body: result }) => {
      if (!result || result.code !== 200) return this.searchSinger(str, page, limit, retryNum)
      const list = this.handleSingerResult(result.result?.artists)
      const total = result.result?.artistCount || 0
      return {
        list,
        allPage: Math.ceil(total / limit),
        limit,
        total,
        source: 'wy',
      }
    })
  },
  searchAlbum(str, page = 1, limit = 20, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    const searchRequest = eapiRequest('/api/cloudsearch/pc', {
      s: str,
      type: 10,
      limit,
      total: page == 1,
      offset: limit * (page - 1),
    })
    return searchRequest.promise.then(({ body: result }) => {
      if (!result || result.code !== 200) return this.searchAlbum(str, page, limit, retryNum)
      const list = this.handleAlbumResult(result.result?.albums)
      const total = result.result?.albumCount || 0
      return {
        list,
        allPage: Math.ceil(total / limit),
        limit,
        total,
        source: 'wy',
      }
    })
  },
  handleSingerResult(rawList) {
    if (!rawList) return []
    return rawList.map(item => ({
      id: item.id,
      name: item.name,
      picUrl: item.picUrl || item.img1v1Url,
      alias: item.alias || [],
      albumSize: item.albumSize,
      musicSize: item.musicSize,
      source: 'wy',
    }))
  },
  handleAlbumResult(rawList) {
    if (!rawList) return []
    return rawList.map(item => ({
      id: item.id,
      name: item.name,
      picUrl: item.picUrl || item.blurPicUrl,
      artistName: item.artist?.name || '',
      artistId: item.artist?.id,
      size: item.size,
      publishTime: item.publishTime,
      source: 'wy',
    }))
  },
}
