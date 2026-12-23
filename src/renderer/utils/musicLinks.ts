import { DETAIL_SOURCES } from '@renderer/utils/musicSdk/platformDetail'

const DETAIL_SOURCE_SET = new Set(DETAIL_SOURCES)

export const isMusicDetailSource = (source: string) => DETAIL_SOURCE_SET.has(source)

export const getMusicArtists = (item: any): Array<{ id: string, name: string }> => {
  if (!item || !isMusicDetailSource(item.source)) return []
  const metaArtists = Array.isArray(item.meta?.artists) ? item.meta.artists : Array.isArray(item.artists) ? item.artists : []
  const artists = metaArtists
    .filter((artist: any) => artist?.name)
    .map((artist: any) => ({
      id: artist.id != null ? String(artist.id) : '',
      name: String(artist.name),
    }))
  if (artists.length) return artists
  const names = String(item.singer || '').split(/[、]/).map(name => name.trim()).filter(Boolean)
  return names.map(name => ({ id: '', name }))
}

export const getMusicAlbum = (item: any): { id: string, name: string } | null => {
  if (!item || !isMusicDetailSource(item.source)) return null
  const meta = item.meta || {}
  const rawId = meta.albumId ?? meta.albumMid ?? item.albumId ?? item.albumMid
  if (rawId == null || rawId === '' || rawId === 0 || rawId === '0') return null
  return {
    id: String(rawId),
    name: String(meta.albumName ?? item.albumName ?? item.album ?? ''),
  }
}
