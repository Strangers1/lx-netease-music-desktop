import { computed } from '@common/utils/vueTools'
import { useRouter } from '@common/utils/vueRouter'
import { playMusicInfo } from '@renderer/store/player/state'
import { getMusicAlbum, getMusicArtists, isMusicDetailSource } from '@renderer/utils/musicLinks'

export default () => {
  const router = useRouter()

  const currentMusic = computed(() => {
    const musicInfo = playMusicInfo.musicInfo
    if (!musicInfo || !('source' in musicInfo) || !isMusicDetailSource(musicInfo.source)) return null
    return musicInfo
  })

  const neteaseArtists = computed(() => currentMusic.value ? getMusicArtists(currentMusic.value) : [])
  const neteaseArtist = computed(() => neteaseArtists.value[0] ?? null)
  const neteaseAlbum = computed(() => currentMusic.value ? getMusicAlbum(currentMusic.value) : null)

  const openNeteaseArtist = (targetArtist?: { id: string | number, name: string }) => {
    const artist = targetArtist ?? neteaseArtist.value
    const source = currentMusic.value?.source
    if (!artist || !source) return
    const query: Record<string, string> = {
      source,
      name: artist.name,
    }
    if (artist.id) query.id = String(artist.id)
    void router.push({
      path: '/netease/artist',
      query,
    })
  }

  const openNeteaseAlbum = () => {
    const album = neteaseAlbum.value
    const source = currentMusic.value?.source
    if (!album || !source) return
    void router.push({
      path: '/netease/album',
      query: {
        source,
        id: String(album.id),
        name: String(album.name),
      },
    })
  }

  return {
    neteaseArtists,
    neteaseArtist,
    neteaseAlbum,
    openNeteaseArtist,
    openNeteaseAlbum,
  }
}
