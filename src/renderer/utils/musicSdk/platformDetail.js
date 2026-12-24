import wy from './wy/index'
import tx from './tx/index'
import kg from './kg/index'
import kw from './kw/index'
import mg from './mg/index'
import { createTtlCache } from '../requestCache'
import { registerMemoryCache } from '../memoryCacheRegistry'

const detailCache = createTtlCache(8 * 60_000, 80)
registerMemoryCache('platform-detail', {
  clear: () => detailCache.clear(),
  getSize: () => detailCache.size,
})
const withDetailCache = async(key, loader) => {
  const cached = detailCache.get(key)
  if (cached !== undefined) return cached
  const result = await loader()
  detailCache.set(key, result)
  return result
}

export const DETAIL_SOURCE_NAMES = {
  wy: '网易云音乐',
  tx: 'QQ 音乐',
  kg: '酷狗音乐',
  kw: '酷我音乐',
  mg: '咪咕音乐',
}

export const DETAIL_SOURCES = Object.keys(DETAIL_SOURCE_NAMES)

const sdkMap = { wy, tx, kg, kw, mg }

const normalizeName = (name) => String(name || '').replace(/\s+/g, '').toLowerCase()

const isSupportedSource = (source) => DETAIL_SOURCES.includes(source)

const pickArtist = (artists, name) => {
  const target = normalizeName(name)
  if (!target) return null
  const list = (artists || []).filter(item => item && item.name)
  return list.find(item => normalizeName(item.name) === target) ||
    list.find(item => normalizeName(item.name).includes(target) || target.includes(normalizeName(item.name))) ||
    null
}

export async function resolveArtistId(source, name) {
  if (!isSupportedSource(source) || !name) return ''
  return withDetailCache(`resolveArtistId__${source}__${name}`, async() => {
    if (source === 'mg') {
      try {
        return await sdkMap.mg.singer.resolveByName(name)
      } catch (err) {
        console.log('resolve mg artist failed', err)
        return ''
      }
    }
    const sdk = sdkMap[source]
    if (!sdk?.musicSearch?.search) return ''
    try {
      const list = await sdk.musicSearch.search(name, 1, 10)
      for (const item of list || []) {
        const artists = item.artists || item.meta?.artists || []
        const matched = pickArtist(artists, name)
        if (matched?.id) return String(matched.id)
      }
    } catch (err) {
      console.log(`resolve ${source} artist failed`, err)
    }
    return ''
  })
}

export async function getArtistInfo(source, id, name = '') {
  if (!isSupportedSource(source)) throw new Error('暂不支持该平台')
  return withDetailCache(`artistInfo__${source}__${id}__${name}`, async() => {
    const sdk = sdkMap[source]
    if (!sdk?.singer?.getInfo) throw new Error('该平台暂不支持歌手详情')
    const res = await sdk.singer.getInfo(id, name)
    const avatar = res?.info?.avatar || res?.info?.cover || ''
    return {
      ...res,
      source,
      info: {
        ...res?.info,
        name: res?.info?.name || name || '',
        avatar,
        cover: res?.info?.cover || avatar,
        alias: Array.isArray(res?.info?.alias) ? res.info.alias : [],
        desc: res?.info?.desc || '',
      },
      count: {
        music: Number(res?.count?.music) || 0,
        album: Number(res?.count?.album) || 0,
      },
    }
  })
}

export async function getArtistSongs(source, id, { page = 1, limit = 100, sort = 'hot' } = {}) {
  if (!isSupportedSource(source)) throw new Error('暂不支持该平台')
  return withDetailCache(`artistSongs__${source}__${id}__${page}__${limit}__${sort}`, async() => {
    const sdk = sdkMap[source]
    if (!sdk?.singer?.getSongList) throw new Error('该平台暂不支持歌手歌曲')
    const res = await sdk.singer.getSongList(id, page, limit, sort)
    return {
      list: res?.list || [],
      total: Number(res?.total) || (res?.list?.length || 0),
      page,
      limit,
    }
  })
}

export async function getArtistAlbums(source, id, { page = 1, limit = 100 } = {}) {
  if (!isSupportedSource(source)) throw new Error('暂不支持该平台')
  return withDetailCache(`artistAlbums__${source}__${id}__${page}__${limit}`, async() => {
    const sdk = sdkMap[source]
    if (!sdk?.singer?.getAlbumList) throw new Error('该平台暂不支持歌手专辑')
    const res = await sdk.singer.getAlbumList(id, page, limit)
    const list = (res?.list || []).map(item => ({
      ...item,
      id: item.id ?? item.mid ?? '',
      info: {
        ...item.info,
        img: item.info?.img || item.info?.picUrl || '',
        author: item.info?.author || '',
        name: item.info?.name || '',
      },
      count: Number(item.count) || 0,
    }))
    return {
      list,
      total: Number(res?.total) || list.length,
      page,
      limit,
    }
  })
}

export async function getAlbumDetail(source, id) {
  if (!isSupportedSource(source)) throw new Error('暂不支持该平台')
  return withDetailCache(`albumDetail__${source}__${id}`, async() => {
    const sdk = sdkMap[source]
    if (!sdk?.album?.getAlbum) throw new Error('该平台暂不支持专辑详情')
    const res = await sdk.album.getAlbum(id)
    if (source === 'wy') {
      const raw = res?.info || {}
      return {
        list: res?.list || [],
        info: {
          ...raw,
          id: raw.id ?? id,
          name: raw.name || '',
          picUrl: raw.picUrl || raw.blurPicUrl || '',
          artists: (raw.artists || []).map(item => ({ id: String(item.id || ''), name: item.name || '' })).filter(item => item.name),
          description: raw.description || raw.briefDesc || '',
          publishTime: raw.publishTime || '',
          source,
          size: res?.list?.length || 0,
        },
      }
    }
    const info = res?.info || {}
    return {
      list: res?.list || [],
      info: {
        ...info,
        id: info.id ?? id,
        name: info.name || '',
        picUrl: info.picUrl || info.img || '',
        artists: (info.artists || []).map(item => ({ id: String(item.id || ''), name: item.name || '' })).filter(item => item.name),
        description: info.description || info.desc || '',
        publishTime: info.publishTime || '',
        source,
        size: Number(info.size) || (res?.list?.length || 0),
      },
    }
  })
}

export { isSupportedSource }
