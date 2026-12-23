import { QUALITYS } from '../constants'

export const QUALITY_ALIAS = {
  flac24bit: 'hires',
  hires: 'flac24bit',
} as const

// 统一音质从高到低排序（hires 与 flac24bit 视为同一档位）
export const QUALITY_ORDER: LX.Quality[] = [
  'master',
  'atmos_plus',
  'atmos',
  'hires',
  'flac',
  'wav',
  'ape',
  '320k',
  '192k',
  '128k',
]

const canonicalQuality = (quality: LX.Quality): LX.Quality => quality == 'flac24bit' ? 'hires' : quality

export const getQualityRank = (quality: LX.Quality): number => {
  return QUALITY_ORDER.indexOf(canonicalQuality(quality))
}

export const normalizeQualityName = (quality: LX.Quality): LX.Quality => {
  return (QUALITY_ALIAS as Record<string, LX.Quality | undefined>)[quality] ?? quality
}

export const hasQuality = (qualitys: Partial<Record<LX.Quality, unknown>> | null | undefined, quality: LX.Quality): boolean => {
  if (!qualitys) return false
  const alias = (QUALITY_ALIAS as Record<string, LX.Quality | undefined>)[quality]
  return !!(qualitys[quality] || (alias && qualitys[alias]))
}

/**
 * 判断音源声明的 qualitys 是否覆盖目标音质。
 * 部分用户音源（例如自动聚合音源）只声明最高档位，运行时再逐级降级；
 * 因此声明了不低于目标档位的音质时，也视为支持该目标档位。
 */
export const isQualitySupportedByList = (quality: LX.Quality, list?: LX.Quality[] | null): boolean => {
  if (!Array.isArray(list) || !list.length) return true
  const targetRank = getQualityRank(quality)
  if (targetRank < 0) return false
  return list.some(item => {
    const rank = getQualityRank(item)
    return rank >= 0 && rank <= targetRank
  })
}

/**
 * 返回音源可实际使用的音质名；完全不可用时返回 null。
 */
export const resolveSupportedQuality = (quality: LX.Quality, list?: LX.Quality[] | null): LX.Quality | null => {
  if (!Array.isArray(list) || !list.length) return canonicalQuality(quality)
  if (list.includes(quality)) return quality
  const alias = quality == 'hires' ? 'flac24bit' : quality == 'flac24bit' ? 'hires' : null
  if (alias && list.includes(alias)) return alias
  if (isQualitySupportedByList(quality, list)) return canonicalQuality(quality)
  return null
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

/**
 * 把音质详情合并进歌曲 meta，返回是否有新增档位。
 */
export const mergeQualityDetail = (musicInfo: LX.Music.MusicInfo, types: LX.Music.MusicQualityType[] | null | undefined): boolean => {
  if (!musicInfo || (musicInfo as any).source == 'local' || !Array.isArray(types) || !types.length) return false
  const meta = musicInfo.meta as LX.Music.MusicInfoOnline['meta']
  if (!meta) return false
  if (!meta._qualitys) meta._qualitys = {} as any
  if (!Array.isArray(meta.qualitys)) meta.qualitys = []
  let changed = false
  for (const item of types) {
    if (!item?.type) continue
    const qualitys = meta._qualitys as Record<string, any>
    const alias = (QUALITY_ALIAS as Record<string, LX.Quality | undefined>)[item.type]
    if (alias && !qualitys[alias]) {
      qualitys[alias] = item
      changed = true
    }
    if (qualitys[item.type]) continue
    qualitys[item.type] = item
    changed = true
    if (!meta.qualitys.some(quality => quality.type == item.type)) meta.qualitys.push(item as any)
  }
  return changed
}

const MUSIC_META_FALLBACK_KEYS = [
  'picUrl',
  'albumName',
  'albumId',
  'strMediaMid',
  'albumMid',
  'hash',
  'albumAudioId',
  'copyrightId',
  'mv',
  'fee',
  'originCoverType',
  'id',
  'songId',
  'lrcUrl',
  'mrcUrl',
  'trcUrl',
]

/**
 * 将新歌曲信息中更完整的封面/音质元数据合并到已有列表歌曲中。
 * 用于重复添加歌曲时，避免旧条目一直保留不完整的音质列表或缺失封面。
 */
export const mergeMusicMeta = (target: LX.Music.MusicInfo, incoming: LX.Music.MusicInfo): boolean => {
  if (!target?.meta || !incoming?.meta || target.source == 'local' || incoming.source == 'local') return false
  const targetMeta = target.meta as any
  const incomingMeta = incoming.meta as any
  let changed = false

  for (const key of MUSIC_META_FALLBACK_KEYS) {
    const value = incomingMeta[key]
    if (value == null || value === '' || typeof value == 'object') continue
    if (targetMeta[key] == null || targetMeta[key] === '') {
      targetMeta[key] = value
      changed = true
    }
  }

  const incomingQualitys = incomingMeta._qualitys
  if (incomingQualitys && typeof incomingQualitys == 'object') {
    if (!targetMeta._qualitys || typeof targetMeta._qualitys != 'object') {
      targetMeta._qualitys = {}
      changed = true
    }
    const targetQualitys = targetMeta._qualitys as Record<string, any>
    for (const [type, detail] of Object.entries(incomingQualitys)) {
      if (!detail) continue
      if (!targetQualitys[type]) {
        targetQualitys[type] = typeof detail == 'object' ? { ...detail } : detail
        changed = true
        continue
      }
      if (typeof detail == 'object' && typeof targetQualitys[type] == 'object') {
        for (const [detailKey, detailValue] of Object.entries(detail as Record<string, any>)) {
          if (detailValue != null && detailValue !== '' && (targetQualitys[type][detailKey] == null || targetQualitys[type][detailKey] === '')) {
            targetQualitys[type][detailKey] = detailValue
            changed = true
          }
        }
      }
    }
  }

  if (Array.isArray(incomingMeta.qualitys)) {
    if (!Array.isArray(targetMeta.qualitys)) {
      targetMeta.qualitys = []
      changed = true
    }
    for (const detail of incomingMeta.qualitys) {
      if (!detail?.type) continue
      const targetDetail = targetMeta.qualitys.find((item: any) => item?.type == detail.type)
      if (!targetDetail) {
        targetMeta.qualitys.push({ ...detail })
        changed = true
        continue
      }
      for (const [detailKey, detailValue] of Object.entries(detail as Record<string, any>)) {
        if (detailValue != null && detailValue !== '' && (targetDetail[detailKey] == null || targetDetail[detailKey] === '')) {
          targetDetail[detailKey] = detailValue
          changed = true
        }
      }
    }
  }

  if (changed) ensureQualityAliases(target)
  return changed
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
