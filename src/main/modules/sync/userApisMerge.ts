/**
 * 桌面端 WebDAV 音源（user_apis.json）同步的纯数据逻辑，与移动端 userApisMerge.ts 保持一致。
 *
 * 规则：
 * - 以本地上次成功同步的快照（base）做三方合并：
 *   - 本地卸载、云端未改动 => 同步删除云端；云端卸载、本地未改动 => 同步删除本地；
 *   - 一端新增音源 => 保留；一端更新脚本/信息 => 采用更新的一侧；
 *   - 两端同时改动 => 使用确定性规则，保证两端最终收敛。
 * - 「允许显示更新弹窗」(allowShowUpdateAlert) 与忽略更新签名 (ignoredUpdateSignature)
 *   属于设备本地偏好：已有音源永远保留本机设置，不采用云端值，避免关掉的更新弹窗被重新开启；
 * - 没有有效脚本的条目直接丢弃。
 */

export interface SyncUserApiInfo {
  id: string
  [key: string]: unknown
}

export interface SyncUserApisData {
  list: SyncUserApiInfo[]
  scripts: Record<string, string>
}

const USER_API_LOCAL_ONLY_FIELDS = new Set(['allowShowUpdateAlert', 'ignoredUpdateSignature'])
const USER_API_RESERVED_FIELDS = new Set(['id', 'script'])

export const normalizeSyncedUserApis = (value: unknown): SyncUserApisData | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as { list?: unknown, scripts?: unknown }
  if (!Array.isArray(raw.list)) return null

  const scripts: Record<string, string> = {}
  if (raw.scripts && typeof raw.scripts === 'object' && !Array.isArray(raw.scripts)) {
    for (const [id, script] of Object.entries(raw.scripts as Record<string, unknown>)) {
      if (typeof script === 'string' && script.trim()) scripts[id] = script
    }
  }

  const list: SyncUserApiInfo[] = []
  const seen = new Set<string>()
  for (const entry of raw.list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rawInfo = entry as Record<string, unknown>
    const id = typeof rawInfo.id === 'string' ? rawInfo.id.trim() : ''
    if (!id || seen.has(id)) continue
    let script = scripts[id]
    if (!script && typeof rawInfo.script === 'string' && rawInfo.script.trim()) {
      script = rawInfo.script
      scripts[id] = script
    }
    if (!script) continue
    const { script: _legacyScript, ...info } = rawInfo
    void _legacyScript
    list.push({ ...info, id })
    seen.add(id)
  }
  return { list, scripts }
}

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`
}

const isSameValue = (a: unknown, b: unknown): boolean => stableStringify(a) === stableStringify(b)
const hasOwn = (obj: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key)

const sameOrder = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const shouldItemExist = (inLocal: boolean, inRemote: boolean, inBase: boolean): boolean => {
  if (inLocal && inRemote) return true
  if (inLocal && !inRemote) return !inBase
  if (!inLocal && inRemote) return !inBase
  return false
}

const mergeUserApiOrder = (
  baseIds: string[],
  localIds: string[],
  remoteIds: string[],
  surviving: Set<string>,
): string[] => {
  const baseSet = new Set(baseIds)
  const baseCommon = baseIds.filter((id) => surviving.has(id) && baseSet.has(id))
  const localCommon = localIds.filter((id) => surviving.has(id) && baseSet.has(id))
  const remoteCommon = remoteIds.filter((id) => surviving.has(id) && baseSet.has(id))
  const localChanged = !sameOrder(localCommon, baseCommon)
  const remoteChanged = !sameOrder(remoteCommon, baseCommon)

  let core: string[]
  if (localChanged && !remoteChanged) core = localCommon
  else if (remoteChanged && !localChanged) core = remoteCommon
  else if (!localChanged && !remoteChanged) core = baseCommon
  else core = stableStringify(localCommon) >= stableStringify(remoteCommon) ? localCommon : remoteCommon

  const added = [...new Set([...localIds, ...remoteIds])]
    .filter((id) => surviving.has(id) && !baseSet.has(id))
    .sort()
  return [...core, ...added]
}

const pickUserApiValue = (
  key: string,
  baseEntry: SyncUserApiInfo | undefined,
  localEntry: SyncUserApiInfo,
  remoteEntry: SyncUserApiInfo,
): { include: boolean, value?: unknown } => {
  const hasBase = !!baseEntry && hasOwn(baseEntry, key)
  const hasLocal = hasOwn(localEntry, key)
  const hasRemote = hasOwn(remoteEntry, key)
  if (!hasLocal && !hasRemote) return { include: false }

  if (USER_API_LOCAL_ONLY_FIELDS.has(key)) {
    // 更新弹窗开关/忽略签名是设备本地偏好，云端值不能覆盖本机已有音源的设置
    return hasLocal ? { include: true, value: localEntry[key] } : { include: false }
  }

  const baseValue = hasBase ? baseEntry[key] : undefined
  const localValue = hasLocal ? localEntry[key] : undefined
  const remoteValue = hasRemote ? remoteEntry[key] : undefined

  if (isSameValue(localValue, remoteValue)) {
    return hasLocal || hasRemote ? { include: true, value: localValue } : { include: false }
  }
  if (hasBase ? isSameValue(localValue, baseValue) : !hasLocal) {
    return hasRemote ? { include: true, value: remoteValue } : { include: false }
  }
  if (hasBase ? isSameValue(remoteValue, baseValue) : !hasRemote) {
    return hasLocal ? { include: true, value: localValue } : { include: false }
  }
  const chosen = stableStringify(localValue) >= stableStringify(remoteValue) ? localValue : remoteValue
  return chosen === undefined ? { include: false } : { include: true, value: chosen }
}

const mergeUserApiEntry = (
  baseEntry: SyncUserApiInfo | undefined,
  localEntry: SyncUserApiInfo,
  remoteEntry: SyncUserApiInfo,
): SyncUserApiInfo => {
  const merged: SyncUserApiInfo = { id: localEntry.id }
  const keys = new Set<string>()
  for (const entry of [baseEntry, localEntry, remoteEntry]) {
    if (!entry) continue
    for (const key of Object.keys(entry)) {
      if (USER_API_RESERVED_FIELDS.has(key)) continue
      keys.add(key)
    }
  }
  for (const key of keys) {
    const picked = pickUserApiValue(key, baseEntry, localEntry, remoteEntry)
    if (picked.include) merged[key] = picked.value
  }
  return merged
}

const pickUserApiScript = (baseScript: string | undefined, localScript: string, remoteScript: string): string => {
  if (localScript === remoteScript) return localScript
  if (baseScript !== undefined && localScript === baseScript) return remoteScript
  if (baseScript !== undefined && remoteScript === baseScript) return localScript
  return stableStringify(localScript) >= stableStringify(remoteScript) ? localScript : remoteScript
}

export const mergeUserApisThreeWay = (
  base: SyncUserApisData | null | undefined,
  local: SyncUserApisData,
  remote: SyncUserApisData,
): SyncUserApisData => {
  const empty = (): SyncUserApisData => ({ list: [], scripts: {} })
  const baseData = base ? normalizeSyncedUserApis(base) ?? empty() : empty()
  const localData = normalizeSyncedUserApis(local) ?? empty()
  const remoteData = normalizeSyncedUserApis(remote) ?? empty()

  const baseMap = new Map(baseData.list.map((api) => [api.id, api]))
  const localMap = new Map(localData.list.map((api) => [api.id, api]))
  const remoteMap = new Map(remoteData.list.map((api) => [api.id, api]))
  const allIds = [...new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()])]
  const surviving = new Set<string>()
  for (const id of allIds) {
    if (shouldItemExist(localMap.has(id), remoteMap.has(id), baseMap.has(id))) surviving.add(id)
  }

  const order = mergeUserApiOrder(
    baseData.list.map((api) => api.id),
    localData.list.map((api) => api.id),
    remoteData.list.map((api) => api.id),
    surviving,
  )

  const list: SyncUserApiInfo[] = []
  const scripts: Record<string, string> = {}
  for (const id of order) {
    const baseEntry = baseMap.get(id)
    const localEntry = localMap.get(id)
    const remoteEntry = remoteMap.get(id)
    let entry: SyncUserApiInfo
    let script: string | undefined
    if (localEntry && remoteEntry) {
      entry = mergeUserApiEntry(baseEntry, localEntry, remoteEntry)
      script = pickUserApiScript(
        baseEntry ? baseData.scripts[id] : undefined,
        localData.scripts[id] ?? '',
        remoteData.scripts[id] ?? '',
      )
    } else if (localEntry) {
      entry = { ...localEntry }
      script = localData.scripts[id]
    } else {
      entry = { ...remoteEntry! }
      script = remoteData.scripts[id]
    }
    if (!script?.trim()) continue
    list.push(entry)
    scripts[id] = script
  }
  return { list, scripts }
}

const stripLocalOnlyFields = (api: SyncUserApiInfo): SyncUserApiInfo => {
  const result: SyncUserApiInfo = { id: api.id }
  for (const key of Object.keys(api)) {
    if (USER_API_RESERVED_FIELDS.has(key) || USER_API_LOCAL_ONLY_FIELDS.has(key)) continue
    result[key] = api[key]
  }
  return result
}

export const isSameUserApis = (a: SyncUserApisData, b: SyncUserApisData): boolean => {
  if (a.list.length !== b.list.length) return false
  for (let i = 0; i < a.list.length; i++) {
    if (a.list[i].id !== b.list[i].id) return false
    if ((a.scripts[a.list[i].id] ?? '') !== (b.scripts[b.list[i].id] ?? '')) return false
  }
  return (
    stableStringify(a.list.map(stripLocalOnlyFields)) ===
    stableStringify(b.list.map(stripLocalOnlyFields))
  )
}
