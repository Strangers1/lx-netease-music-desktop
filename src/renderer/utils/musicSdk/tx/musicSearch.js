import { formatPlayTime, sizeFormate } from '../../index'
import { formatSingerName } from '../utils'
import { signRequest } from './utils'
import { patchTxQualityList } from './quality_detail'

export default {
  limit: 50,
  total: 0,
  page: 0,
  allPage: 1,
  successCode: 0,
  async musicSearch(str, page, limit, retryNum = 0) {
    try {
      return await this.musicSearchMobile(str, page, limit, retryNum)
    } catch (err) {
      // 移动端接口被风控/改版拦截时退回 PC 搜索接口
      console.log('tx mobile search failed, fallback to desktop:', err?.message ?? err)
      return this.musicSearchDesktop(str, page, limit, 0)
    }
  },
  getSearchId() {
    let guid = ''
    for (let i = 0; i < 32; i++) guid += Math.floor(Math.random() * 16).toString(16)
    return guid.toUpperCase() + String(Math.floor(Math.random() * 100000)).padStart(5, '0')
  },
  musicSearchDesktop(str, page, limit, retryNum = 0) {
    if (retryNum > 2) return Promise.reject(new Error('搜索失败'))
    const searchRequest = signRequest({
      comm: {
        _channelid: '0',
        _os_version: '6.2.9200-2',
        ct: '19',
        cv: '2151',
        guid: '1F70E520B2EAA7D25E11760783C53CA9',
        patch: '118',
        psrf_access_token_expiresAt: 0,
        psrf_qqaccess_token: '',
        psrf_qqopenid: '',
        psrf_qqunionid: '',
        tmeAppID: 'qqmusic',
        tmeLoginType: 0,
        uin: '0',
        wid: '7223299733393904640',
      },
      'music.search.SearchCgiService': {
        module: 'music.search.SearchCgiService',
        method: 'DoSearchForQQMusicDesktop',
        param: {
          grp: 1,
          num_per_page: limit,
          page_num: page,
          query: str,
          remoteplace: 'txt.newclient.top',
          search_type: 0,
          searchid: this.getSearchId(),
        },
      },
    })
    return searchRequest.then(({ body }) => {
      const req = body?.['music.search.SearchCgiService'] ?? body?.req
      if (!req || body.code != this.successCode || req.code != this.successCode) {
        return this.musicSearchDesktop(str, page, limit, ++retryNum)
      }
      return req.data
    })
  },
  musicSearchMobile(str, page, limit, retryNum = 0) {
    if (retryNum > 5) return Promise.reject(new Error('搜索失败'))
    const searchRequest = signRequest({
      comm: {
        ct: '11',
        cv: '14090508',
        v: '14090508',
        tmeAppID: 'qqmusic',
        phonetype: 'EBG-AN10',
        deviceScore: '553.47',
        devicelevel: '50',
        newdevicelevel: '20',
        rom: 'HuaWei/EMOTION/EmotionUI_14.2.0',
        os_ver: '12',
        OpenUDID: '0',
        OpenUDID2: '0',
        QIMEI36: '0',
        udid: '0',
        chid: '0',
        aid: '0',
        oaid: '0',
        taid: '0',
        tid: '0',
        wid: '0',
        uid: '0',
        sid: '0',
        modeSwitch: '6',
        teenMode: '0',
        ui_mode: '2',
        nettype: '1020',
        v4ip: '',
      },
      req: {
        module: 'music.search.SearchCgiService',
        method: 'DoSearchForQQMusicMobile',
        param: {
          search_type: 0,
          searchid: Math.random().toString().slice(2),
          query: str,
          page_num: page,
          num_per_page: limit,
          highlight: 0,
          nqc_flag: 0,
          multi_zhida: 0,
          cat: 2,
          grp: 1,
          sin: 0,
          sem: 0,
        },
      },
    })
    return searchRequest.then(({ body }) => {
      // console.log(body)
      if (!body || !body.req || body.code != this.successCode || body.req.code != this.successCode) {
        return this.musicSearchMobile(str, page, limit, ++retryNum)
      }
      return body.req.data
    })
  },
  // randomInt(min, max) {
  //   return Math.floor(Math.random() * (max - min + 1)) + min
  // },
  // getSearchId() {
  //   const e = BigInt(this.randomInt(1, 20))
  //   const t = e * 18014398509481984n
  //   const n = BigInt(this.randomInt(0, 4194304)) * 4294967296n
  //   const a = BigInt(Date.now())
  //   const r = (a * 1000n) % (24n * 60n * 60n * 1000n)
  //   return String(t + n + r)
  // },
  handleResult(rawList) {
    // console.log(rawList)
    if (!rawList || !Array.isArray(rawList)) return []
    const list = []
    rawList.forEach(item => {
      if (!item.file?.media_mid) return

      let types = []
      let _types = {}
      const file = item.file
      if (file.size_128mp3 != 0) {
        let size = sizeFormate(file.size_128mp3)
        types.push({ type: '128k', size })
        _types['128k'] = {
          size,
        }
      }
      if (file.size_320mp3 !== 0) {
        let size = sizeFormate(file.size_320mp3)
        types.push({ type: '320k', size })
        _types['320k'] = {
          size,
        }
      }
      if (file.size_flac !== 0) {
        let size = sizeFormate(file.size_flac)
        types.push({ type: 'flac', size })
        _types.flac = {
          size,
        }
      }
      if (file.size_hires) {
        let size = sizeFormate(file.size_hires)
        types.push({ type: 'hires', size })
        _types.hires = {
          size,
        }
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
      // types.reverse()
      let albumId = ''
      let albumName = ''
      if (item.album) {
        albumName = item.album.name
        albumId = item.album.mid
      }
      const singerMid = item.singer?.find?.(s => s.mid)?.mid ?? ''
      let img = ''
      if (albumId && albumId !== '空') img = `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumId}.jpg`
      else if (singerMid) img = `https://y.gtimg.cn/music/photo_new/T001R500x500M000${singerMid}.jpg`
      list.push({
        singer: formatSingerName(item.singer, 'name'),
        artists: (item.singer || []).map(s => ({ id: String(s.mid || s.id || ''), name: s.name || '' })).filter(s => s.name),
        // name: item.name + (item.title_extra ?? ''),
        name: item.title,
        albumName,
        albumId,
        source: 'tx',
        interval: formatPlayTime(item.interval),
        songId: item.id,
        albumMid: item.album?.mid ?? '',
        strMediaMid: item.file.media_mid,
        songmid: item.mid,
        img,
        types,
        _types,
        typeUrl: {},
      })
    })
    // console.log(list)
    return list
  },
  search(str, page = 1, limit) {
    if (limit == null) limit = this.limit
    // http://newlyric.kuwo.cn/newlyric.lrc?62355680
    return this.musicSearch(str, page, limit).then(async({ body, meta }) => {
      let list = this.handleResult(body.item_song)
      await patchTxQualityList(list)

      this.total = meta.estimate_sum
      this.page = page
      this.allPage = Math.ceil(this.total / limit)

      return Promise.resolve({
        list,
        allPage: this.allPage,
        limit,
        total: this.total,
        source: 'tx',
      })
    })
  },
}
