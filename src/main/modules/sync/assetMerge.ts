/**
 * 主题/字体/图片等资源的三方合并纯逻辑，移动端与桌面端保持一致。
 * 文件只保存内容哈希，合并结果返回每个文件名采用本地还是远端内容。
 */

export const stableStringifySync = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringifySync).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringifySync(obj[key])}`).join(',')}}`
}

// 跨平台一致的 64 位字符串哈希（两个 32 位 FNV 变体组合），保证两端冲突选择结果一致
export const hashSyncText = (value: string): string => {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export const hashSyncObject = (value: unknown): string => hashSyncText(stableStringifySync(value))

const sameOrder = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const mergeKeyOrder = (
  baseKeys: string[],
  localKeys: string[],
  remoteKeys: string[],
  surviving: Set<string>,
): string[] => {
  const baseSet = new Set(baseKeys)
  const baseCommon = baseKeys.filter((key) => surviving.has(key) && baseSet.has(key))
  const localCommon = localKeys.filter((key) => surviving.has(key) && baseSet.has(key))
  const remoteCommon = remoteKeys.filter((key) => surviving.has(key) && baseSet.has(key))
  const localChanged = !sameOrder(localCommon, baseCommon)
  const remoteChanged = !sameOrder(remoteCommon, baseCommon)
  let primary: string[]
  if (localChanged && !remoteChanged) primary = localKeys
  else if (remoteChanged && !localChanged) primary = remoteKeys
  else if (!localChanged && !remoteChanged) primary = baseKeys
  else {
    primary =
      stableStringifySync(localKeys.filter((key) => surviving.has(key))) >=
      stableStringifySync(remoteKeys.filter((key) => surviving.has(key)))
        ? localKeys
        : remoteKeys
  }
  const result = primary.filter((key) => surviving.has(key))
  for (const key of surviving) {
    if (!result.includes(key)) result.push(key)
  }
  return result
}

/**
 * 按 key 合并有序对象列表（主题、播放统计、下载任务等）。
 * 删除且另一端未修改 => 删除；修改且另一端删除 => 保留修改内容（避免误删）；
 * 两端同时修改 => 按内容哈希确定性选择，保证两端收敛。
 */
export const mergeOrderedEntitiesThreeWay = <T>(
  base: T[] | null | undefined,
  local: T[],
  remote: T[],
  getKey: (item: T) => string,
  getValueHash: (item: T) => string = hashSyncObject,
): T[] => {
  const toMap = (items: T[] | null | undefined) => {
    const map = new Map<string, T>()
    const keys: string[] = []
    for (const item of items ?? []) {
      const key = getKey(item)
      if (!key || map.has(key)) continue
      map.set(key, item)
      keys.push(key)
    }
    return { map, keys }
  }
  const baseData = toMap(base)
  const localData = toMap(local)
  const remoteData = toMap(remote)
  const baseHashes = new Map<string, string>()
  for (const [key, item] of baseData.map) baseHashes.set(key, getValueHash(item))
  const localHashes = new Map<string, string>()
  for (const [key, item] of localData.map) localHashes.set(key, getValueHash(item))
  const remoteHashes = new Map<string, string>()
  for (const [key, item] of remoteData.map) remoteHashes.set(key, getValueHash(item))

  const allKeys = new Set([...baseData.keys, ...localData.keys, ...remoteData.keys])
  const surviving = new Set<string>()
  const chosen = new Map<string, T>()
  for (const key of allKeys) {
    const hasBase = baseData.map.has(key)
    const hasLocal = localData.map.has(key)
    const hasRemote = remoteData.map.has(key)
    const baseHash = baseHashes.get(key)
    const localHash = localHashes.get(key)
    const remoteHash = remoteHashes.get(key)

    if (hasLocal && hasRemote) {
      surviving.add(key)
      if (localHash === remoteHash) {
        chosen.set(key, localData.map.get(key)!)
      } else if (hasBase && localHash === baseHash) {
        chosen.set(key, remoteData.map.get(key)!)
      } else if (hasBase && remoteHash === baseHash) {
        chosen.set(key, localData.map.get(key)!)
      } else if ((localHash ?? '') >= (remoteHash ?? '')) {
        chosen.set(key, localData.map.get(key)!)
      } else {
        chosen.set(key, remoteData.map.get(key)!)
      }
    } else if (hasLocal) {
      // 远端没有：本地新增，或本地修改 + 远端删除（保留本地修改）；只有本地未改动且远端删除才删除
      if (!hasBase || localHash !== baseHash) {
        surviving.add(key)
        chosen.set(key, localData.map.get(key)!)
      }
    } else if (hasRemote) {
      if (!hasBase || remoteHash !== baseHash) {
        surviving.add(key)
        chosen.set(key, remoteData.map.get(key)!)
      }
    }
  }
  return mergeKeyOrder(baseData.keys, localData.keys, remoteData.keys, surviving).map(
    (key) => chosen.get(key)!,
  )
}

export interface MergedFileMap {
  hashes: Record<string, string>
  /** 保留文件应采用的来源，用于写本地/打包上传 */
  picks: Record<string, 'local' | 'remote'>
}

/**
 * 合并文件哈希表。local/remote 的值均为内容哈希。
 */
export const mergeFileMapThreeWay = (
  base: Record<string, string> | null | undefined,
  local: Record<string, string>,
  remote: Record<string, string>,
): MergedFileMap => {
  const baseMap = base ?? {}
  const hashes: Record<string, string> = {}
  const picks: Record<string, 'local' | 'remote'> = {}
  const keys = [...new Set([...Object.keys(baseMap), ...Object.keys(local), ...Object.keys(remote)])].sort()
  for (const key of keys) {
    const hasBase = Object.prototype.hasOwnProperty.call(baseMap, key)
    const hasLocal = Object.prototype.hasOwnProperty.call(local, key)
    const hasRemote = Object.prototype.hasOwnProperty.call(remote, key)
    const baseHash = hasBase ? baseMap[key] : undefined
    const localHash = hasLocal ? local[key] : undefined
    const remoteHash = hasRemote ? remote[key] : undefined

    if (hasLocal && hasRemote) {
      if (localHash === remoteHash) {
        hashes[key] = localHash!
        picks[key] = 'local'
      } else if (hasBase && localHash === baseHash) {
        hashes[key] = remoteHash!
        picks[key] = 'remote'
      } else if (hasBase && remoteHash === baseHash) {
        hashes[key] = localHash!
        picks[key] = 'local'
      } else if ((localHash ?? '') >= (remoteHash ?? '')) {
        hashes[key] = localHash!
        picks[key] = 'local'
      } else {
        hashes[key] = remoteHash!
        picks[key] = 'remote'
      }
    } else if (hasLocal) {
      if (!hasBase || localHash !== baseHash) {
        hashes[key] = localHash!
        picks[key] = 'local'
      }
    } else if (hasRemote) {
      if (!hasBase || remoteHash !== baseHash) {
        hashes[key] = remoteHash!
        picks[key] = 'remote'
      }
    }
  }
  return { hashes, picks }
}

/**
 * 主题对象中可能包含各端设备专属的绝对路径，比较/哈希前统一为资源目录相对名，
 * 避免同一主题因设备路径不同被误判为两端都修改。
 */
export const normalizeThemeForSync = (value: unknown): unknown => {
  if (typeof value === 'string') {
    const normalized = value.replace(/\\/g, '/')
    const match = /(?:^|\/)(theme_images|fonts)\/([^/]+)$/.exec(normalized)
    if (
      match &&
      (normalized.startsWith('file://') || /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/'))
    ) {
      return `${match[1]}/${match[2]}`
    }
    return value
  }
  if (Array.isArray(value)) return value.map(normalizeThemeForSync)
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === '--background-image' && typeof val === 'string') {
        result[key] = val.replace(/\\/g, '/').split('/').pop() ?? val
      } else {
        result[key] = normalizeThemeForSync(val)
      }
    }
    return result
  }
  return value
}

export const isSameHashRecord = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const aKeys = Object.keys(a).sort()
  const bKeys = Object.keys(b).sort()
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i++) {
    if (aKeys[i] !== bKeys[i] || a[aKeys[i]] !== b[bKeys[i]]) return false
  }
  return true
}
