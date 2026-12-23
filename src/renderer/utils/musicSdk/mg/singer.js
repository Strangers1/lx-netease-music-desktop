import { createHttpFetch } from './utils'
import musicSearch from './musicSearch'

const PC_HEADERS = {
  Referer: 'https://music.migu.cn/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
}

const normalizeImage = (url) => {
  if (!url) return ''
  if (/^https?:\/\//.test(url)) return url.replace(/^http:\/\//, 'https://')
  if (url.startsWith('//')) return 'https:' + url
  return `https://d.musicapp.migu.cn${url}`
}

const flattenContents = (blocks) => {
  const result = []
  const walk = (list) => {
    if (!Array.isArray(list)) return
    for (const item of list) {
      if (!item) continue
      result.push(item)
      if (Array.isArray(item.contents)) walk(item.contents)
    }
  }
  walk(blocks)
  return result
}

const normalizeName = (name) => String(name || '').replace(/\s+/g, '').toLowerCase()

const searchSingerRaw = async(name) => {
  if (!name) return []
  try {
    const data = await createHttpFetch(`https://app.u.nf.migu.cn/pc/resource/search/singer/v1.0?text=${encodeURIComponent(name)}`, {
      headers: PC_HEADERS,
    })
    return Array.isArray(data) ? data : []
  } catch (err) {
    console.log('mg singer search failed', err)
    return []
  }
}

export default {
  async getInfo(id, name = '') {
    if (!id) throw new Error('歌手ID不能为空')
    const data = await createHttpFetch(`https://app.u.nf.migu.cn/pc/bmw/singer/info/v1.1?singerId=${id}`, {
      headers: PC_HEADERS,
    })
    const items = flattenContents(data?.contents)
    const base = items.find(item => item.view === 'ZJ-SingerDetail-Item') || {}
    const tabs = items.filter(item => item.view === 'ZJ-Tab-Item')
    const songTab = tabs.find(item => item.action === 'song')
    const albumTab = tabs.find(item => item.action === 'album')
    const singerName = base.txt || name || ''
    let desc = ''
    if (singerName) {
      const matched = (await searchSingerRaw(singerName)).find(item => String(item.singerId) === String(id)) ||
        (await searchSingerRaw(singerName))[0]
      if (matched) desc = matched.summary || ''
      if (!singerName && matched?.singer) { /* noop */ }
    }
    const avatar = normalizeImage(base.img || base.img2 || base.img3 || '')
    const actualName = singerName || ''
    return {
      source: 'mg',
      id: String(id),
      info: {
        name: actualName,
        avatar,
        cover: avatar,
        alias: [],
        desc,
      },
      count: {
        music: Number(songTab?.txt2) || 0,
        album: Number(albumTab?.txt2) || 0,
      },
    }
  },

  async getSongList(id, page = 1, limit = 100) {
    if (!id) throw new Error('歌手ID不能为空')
    const rawSongItems = []
    let currentPage = page
    let hasNext = true
    for (let i = 0; i < 10 && hasNext && rawSongItems.length < limit; i++) {
      const data = await createHttpFetch(`https://app.u.nf.migu.cn/pc/bmw/singer/song/v1.0?pageNo=${currentPage}&singerId=${id}&type=1`, {
        headers: PC_HEADERS,
      })
      const items = flattenContents(data?.contents)
      const pageItems = items
        .filter(item => item.view === 'ZJ-Singer-Song-Item' && item.songItem)
        .map(item => item.songItem)
      rawSongItems.push(...pageItems)
      hasNext = !!data?.header?.nextPageUrl && pageItems.length > 0
      currentPage++
      if (!pageItems.length) break
    }
    const list = musicSearch.filterData([rawSongItems.slice(0, limit)])
    return {
      source: 'mg',
      list,
      page,
      limit,
      total: list.length,
    }
  },

  async getAlbumList(id, page = 1, limit = 100) {
    if (!id) throw new Error('歌手ID不能为空')
    const rawAlbums = []
    let currentPage = page
    let hasNext = true
    for (let i = 0; i < 10 && hasNext && rawAlbums.length < limit; i++) {
      const data = await createHttpFetch(`https://app.u.nf.migu.cn/pc/bmw/singer/album/v1.0?pageNo=${currentPage}&singerId=${id}`, {
        headers: PC_HEADERS,
      })
      const items = flattenContents(data?.contents).filter(item => item.view === 'ZJ-Album-Item')
      rawAlbums.push(...items)
      hasNext = !!data?.header?.nextPageUrl && items.length > 0
      currentPage++
      if (!items.length) break
    }
    const list = rawAlbums.slice(0, limit).map(item => ({
      id: String(item.resId || ''),
      count: 0,
      publishTime: item.txt3 || '',
      info: {
        name: item.txt || '',
        author: String(item.txt2 || '').split('|').filter(Boolean).join('、'),
        img: normalizeImage(item.img || ''),
        desc: '',
      },
    }))
    return {
      source: 'mg',
      list,
      page,
      limit,
      total: list.length,
    }
  },

  async resolveByName(name) {
    if (!name) return ''
    const list = await searchSingerRaw(name)
    const target = normalizeName(name)
    const exact = list.find(item => normalizeName(item.singer || item.name) === target)
    const matched = exact || list.find(item => normalizeName(item.singer || item.name).includes(target))
    return matched ? String(matched.singerId || '') : ''
  },
}

export { normalizeImage, flattenContents }
