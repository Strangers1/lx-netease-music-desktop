import { hasQuality } from '@common/utils/quality'

// 音质标准英文名（与搜索/歌单徽标、设置页、下载弹层、播放栏保持一致）
export const QUALITY_LABELS: Partial<Record<LX.Quality, string>> = {
  master: 'Master',
  atmos_plus: 'Atmos 2.0',
  atmos: 'Atmos',
  hires: 'Hi-Res',
  flac24bit: 'Hi-Res',
  flac: 'SQ',
  wav: 'WAV',
  ape: 'APE',
  '320k': 'HQ',
  '192k': '192K',
  '128k': '128K',
}

// 音质徽标文案
export const QUALITY_BADGES: Partial<Record<LX.Quality, string>> = {
  master: 'Master',
  atmos_plus: 'Atmos 2.0',
  atmos: 'Atmos',
  hires: 'Hi-Res',
  flac24bit: 'Hi-Res',
  flac: 'SQ',
  wav: 'WAV',
  ape: 'APE',
  '320k': 'HQ',
  '192k': '192K',
  '128k': '128K',
}

const TAG_QUALITYS: LX.Quality[] = ['master', 'atmos_plus', 'atmos', 'hires', 'flac', 'wav', 'ape', '320k']

export const getQualityLabel = (quality: LX.Quality): string => QUALITY_LABELS[quality] ?? quality
export const getQualityBadge = (quality: LX.Quality): string => QUALITY_BADGES[quality] ?? quality.toUpperCase()

export const getQualityDisplayName = (quality: LX.Quality): string => {
  const label = getQualityLabel(quality)
  const badge = getQualityBadge(quality)
  return badge && badge !== label ? `${label} ${badge}` : label
}

export const getQualityTag = (musicInfo?: LX.Music.MusicInfo | null) => {
  const qualitys = (musicInfo?.meta as any)?._qualitys
  if (!qualitys) return { quality: null as LX.Quality | null, badge: '', label: '', className: '' }
  for (const quality of TAG_QUALITYS) {
    if (!hasQuality(qualitys, quality)) continue
    return {
      quality,
      badge: getQualityBadge(quality),
      label: getQualityLabel(quality),
      className: quality == 'flac' || quality == 'wav' || quality == 'ape' ? 'badge-quality-sq' : quality == '320k' ? 'badge-quality-hq' : 'badge-quality-hires',
    }
  }
  return { quality: null as LX.Quality | null, badge: '', label: '', className: '' }
}
