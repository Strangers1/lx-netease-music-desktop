import { QUALITYS } from '../constants'

export const QUALITY_ALIAS = {
  flac24bit: 'hires',
  hires: 'flac24bit',
} as const

export const normalizeQualityName = (quality: LX.Quality): LX.Quality => {
  return (QUALITY_ALIAS as Record<string, LX.Quality | undefined>)[quality] ?? quality
}

export const hasQuality = (qualitys: Partial<Record<LX.Quality, unknown>> | null | undefined, quality: LX.Quality): boolean => {
  if (!qualitys) return false
  const alias = (QUALITY_ALIAS as Record<string, LX.Quality | undefined>)[quality]
  return !!(qualitys[quality] || (alias && qualitys[alias]))
}

export const normalizeQualityList = (list: LX.Quality[] | null | undefined): LX.Quality[] => {
  if (!Array.isArray(list)) return []
  return list.filter(q => QUALITYS.includes(q))
}

/**
 * 让 hires 与历史 flac24bit 音质标记互为别名，避免新旧音源插件/搜索接口命名不一致时丢档。
 */
export const ensureQualityAliases = (musicInfo: LX.Music.MusicInfo): LX.Music.MusicInfo => {
  if (!musicInfo || (musicInfo as any).source == 'local') return musicInfo
  const meta = musicInfo.meta
  const rawQualitys = (meta as any)._qualitys
  if (!rawQualitys) return musicInfo
  const qualitys = rawQualitys as Record<string, any>
  for (const [quality, alias] of Object.entries(QUALITY_ALIAS)) {
    if (qualitys[quality] && !qualitys[alias]) {
      qualitys[alias] = qualitys[quality]
    }
  }
  return musicInfo
}

export const getQualityLabel = (quality: LX.Quality): string => {
  switch (quality) {
    case 'master':
      return 'MASTER'
    case 'atmos_plus':
      return 'ATMOS+'
    case 'atmos':
      return 'ATMOS'
    case 'hires':
    case 'flac24bit':
      return 'FLAC HIRES'
    default:
      return String(quality).toUpperCase()
  }
}
