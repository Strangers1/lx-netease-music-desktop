/**
 * WebDAV 双向同步的纯数据合并逻辑。
 *
 * 两端各自保存「上次成功同步后的快照」（base），每次同步时执行三方合并：
 *   base / local / remote
 * 相同项保留，只有一侧修改的项采用修改侧的版本；一侧删除、另一侧未修改的项会被删除；
 * 只有一侧新增的项会保留。这样添加/删除歌单、收藏/取消收藏歌曲、向歌单添加/移除歌曲
 * 都能双向传播，同时不会把另一端新增的数据覆盖掉。
 */

export interface SyncMusicInfo {
  id: string | number
  [key: string]: any
}

export interface SyncUserListInfo {
  id: string
  name: string
  source?: string
  sourceListId?: string
  origin?: 'created' | 'collected'
  locationUpdateTime?: number | null
  list: SyncMusicInfo[]
  [key: string]: any
}

export interface SyncListData {
  defaultList: SyncMusicInfo[]
  loveList: SyncMusicInfo[]
  tempList: SyncMusicInfo[]
  userList: SyncUserListInfo[]
}

export const createEmptyListData = (): SyncListData => ({
  defaultList: [],
  loveList: [],
  tempList: [],
  userList: [],
})

const isObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const getMusicKey = (item: unknown): string => {
  if (!isObject(item)) return ''
  const id = item.id
  if (typeof id === 'string') return id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  return ''
}

const normalizeMusicList = (value: unknown): SyncMusicInfo[] => {
  if (!Array.isArray(value)) return []
  const result: SyncMusicInfo[] = []
  for (const item of value) {
    const key = getMusicKey(item)
    if (!key) continue
    result.push(item as SyncMusicInfo)
  }
  return result
}

export const normalizeUserListOrigin = (data: Partial<SyncListData> | null | undefined): SyncListData => {
  const src = data ?? {}
  const userList: SyncUserListInfo[] = []
  if (Array.isArray(src.userList)) {
    for (const entry of src.userList) {
      if (!isObject(entry) || typeof entry.id !== 'string' || !entry.id) continue
      const list = normalizeMusicList(entry.list)
      const origin = entry.origin ?? (entry.source && entry.sourceListId ? 'collected' : 'created')
      const normalizedEntry: SyncUserListInfo = {
        ...entry,
        id: entry.id,
        name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
        origin,
        list,
      }
      userList.push(normalizedEntry)
    }
  }
  return {
    defaultList: normalizeMusicList(src.defaultList),
    loveList: normalizeMusicList(src.loveList),
    tempList: normalizeMusicList(src.tempList),
    userList,
  }
}

export const hasListData = (data: Partial<SyncListData> | null | undefined): boolean => {
  if (!data) return false
  return !!(
    (Array.isArray(data.defaultList) && data.defaultList.length) ||
    (Array.isArray(data.loveList) && data.loveList.length) ||
    (Array.isArray(data.tempList) && data.tempList.length) ||
    (Array.isArray(data.userList) && data.userList.length)
  )
}

export const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).filter(key => obj[key] !== undefined).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`
}

export const isSameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  return stableStringify(a) === stableStringify(b)
}

const toOrderedMusicMap = (items: SyncMusicInfo[]): { map: Map<string, SyncMusicInfo>, ids: string[] } => {
  const map = new Map<string, SyncMusicInfo>()
  const ids: string[] = []
  for (const item of items) {
    const key = getMusicKey(item)
    if (!key) continue
    if (!map.has(key)) ids.push(key)
    map.set(key, item)
  }
  return { map, ids }
}

const sameOrder = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const shouldItemExist = (inLocal: boolean, inRemote: boolean, inBase: boolean): boolean => {
  if (inLocal && inRemote) return true
  if (inLocal && !inRemote) return !inBase // 本地新增保留；base 存在而远端消失说明远端删除
  if (!inLocal && inRemote) return !inBase // 远端新增保留；base 存在而本地消失说明本地删除
  return false
}

const pickChangedItem = <T>(
  base: T | undefined,
  local: T | undefined,
  remote: T | undefined,
): T | undefined => {
  if (local === undefined) return remote
  if (remote === undefined) return local
  if (isSameValue(local, base)) return remote
  if (isSameValue(remote, base)) return local
  return local
}

/**
 * 对带顺序的 ID 列表做三方顺序选择：
 * - 既有歌曲：只有一端改变顺序时采用改变端顺序；两端都改时以本地顺序为主。
 * - 新增歌曲：按各自所在端列表中的插入位置合并（插在头部的新歌保持在头部，插在尾部的新歌保持在尾部），
 *   不会再把另一端新增的歌曲统一追加到列表末尾。
 * - preferLocalOrder：用于「试听列表」等按播放时间排序的列表，发生既有顺序冲突时保留本地顺序，
 *   避免旧版同步写入的错误尾部顺序反向覆盖本地最新在前的顺序。
 */
const mergeIdOrder = (
  baseIds: string[],
  localIds: string[],
  remoteIds: string[],
  surviving: Set<string>,
  preferLocalOrder = false,
): string[] => {
  const baseOrder = baseIds.filter(id => surviving.has(id))
  const localOrder = localIds.filter(id => surviving.has(id))
  const remoteOrder = remoteIds.filter(id => surviving.has(id))
  const baseSet = new Set(baseOrder)
  const localCommon = localOrder.filter(id => baseSet.has(id))
  const remoteCommon = remoteOrder.filter(id => baseSet.has(id))
  const localOrderChanged = !sameOrder(localCommon, baseOrder)
  const remoteOrderChanged = !sameOrder(remoteCommon, baseOrder)

  let coreOrder: string[]
  if (preferLocalOrder) {
    coreOrder = localCommon
  } else if (localOrderChanged && !remoteOrderChanged) {
    coreOrder = localCommon
  } else if (remoteOrderChanged && !localOrderChanged) {
    coreOrder = remoteCommon
  } else {
    coreOrder = localCommon
  }

  const headItems: string[] = []
  const afterAnchor = new Map<string, string[]>()
  const placed = new Set<string>()
  const collectAddedItems = (order: string[]) => {
    let lastAnchor: string | null = null
    for (const id of order) {
      if (baseSet.has(id)) {
        lastAnchor = id
        continue
      }
      if (placed.has(id)) continue
      placed.add(id)
      if (lastAnchor == null) {
        headItems.push(id)
      } else {
        const items = afterAnchor.get(lastAnchor) ?? []
        items.push(id)
        afterAnchor.set(lastAnchor, items)
      }
    }
  }
  // 本地新增优先排列，再排列远端新增；两端新增在头部/尾部的相对位置都会保留
  collectAddedItems(localOrder)
  collectAddedItems(remoteOrder)

  const result: string[] = [...headItems]
  for (const id of coreOrder) {
    result.push(id)
    const items = afterAnchor.get(id)
    if (items) result.push(...items)
  }
  for (const id of result) placed.add(id)
  for (const id of remoteOrder) {
    if (!surviving.has(id) || placed.has(id)) continue
    placed.add(id)
    result.push(id)
  }
  for (const id of localOrder) {
    if (!surviving.has(id) || placed.has(id)) continue
    placed.add(id)
    result.push(id)
  }
  return result
}

export const mergeMusicList = (
  baseList: SyncMusicInfo[],
  localList: SyncMusicInfo[],
  remoteList: SyncMusicInfo[],
  preferLocalOrder = false,
): SyncMusicInfo[] => {
  const base = toOrderedMusicMap(baseList)
  const local = toOrderedMusicMap(localList)
  const remote = toOrderedMusicMap(remoteList)
  const allIds = new Set<string>([...base.ids, ...local.ids, ...remote.ids])
  const surviving = new Set<string>()
  for (const id of allIds) {
    if (shouldItemExist(local.map.has(id), remote.map.has(id), base.map.has(id))) surviving.add(id)
  }
  const order = mergeIdOrder(base.ids, local.ids, remote.ids, surviving, preferLocalOrder)
  const result: SyncMusicInfo[] = []
  for (const id of order) {
    const picked = pickChangedItem(base.map.get(id), local.map.get(id), remote.map.get(id))
    if (picked) result.push(picked)
  }
  return result
}

const mergeUserListFields = (
  base: SyncUserListInfo | undefined,
  local: SyncUserListInfo,
  remote: SyncUserListInfo,
): SyncUserListInfo => {
  const merged: SyncUserListInfo = {
    ...local,
    id: local.id,
    name: local.name,
    list: [],
  }
  const fields: Array<keyof SyncUserListInfo> = ['name', 'source', 'sourceListId', 'origin']
  for (const field of fields) {
    const lv = local[field]
    const rv = remote[field]
    if (isSameValue(lv, rv)) {
      ;(merged as any)[field] = lv
    } else if (base && isSameValue(lv, base[field])) {
      ;(merged as any)[field] = rv
    } else if (base && isSameValue(rv, base[field])) {
      ;(merged as any)[field] = lv
    } else {
      ;(merged as any)[field] = lv
    }
  }
  if (!merged.origin) merged.origin = local.origin ?? remote.origin ?? (merged.source && merged.sourceListId ? 'collected' : 'created')
  const localTime = local.locationUpdateTime ?? 0
  const remoteTime = remote.locationUpdateTime ?? 0
  merged.locationUpdateTime = localTime || remoteTime ? Math.max(localTime, remoteTime) : local.locationUpdateTime ?? remote.locationUpdateTime ?? null
  return merged
}

export const mergeListsThreeWay = (
  baseData: SyncListData | null | undefined,
  localData: SyncListData,
  remoteData: SyncListData,
): SyncListData => {
  const base = normalizeUserListOrigin(baseData)
  const local = normalizeUserListOrigin(localData)
  const remote = normalizeUserListOrigin(remoteData)

  const baseLists = new Map(base.userList.map(list => [list.id, list]))
  const localLists = new Map(local.userList.map(list => [list.id, list]))
  const remoteLists = new Map(remote.userList.map(list => [list.id, list]))
  const baseIds = base.userList.map(list => list.id)
  const localIds = local.userList.map(list => list.id)
  const remoteIds = remote.userList.map(list => list.id)
  const allListIds = new Set<string>([...baseIds, ...localIds, ...remoteIds])
  const survivingListIds = new Set<string>()
  for (const id of allListIds) {
    if (shouldItemExist(localLists.has(id), remoteLists.has(id), baseLists.has(id))) {
      survivingListIds.add(id)
    }
  }
  const listOrder = mergeIdOrder(baseIds, localIds, remoteIds, survivingListIds)
  const userList: SyncUserListInfo[] = []
  for (const id of listOrder) {
    const baseList = baseLists.get(id)
    const localList = localLists.get(id)
    const remoteList = remoteLists.get(id)
    if (!localList && !remoteList) continue
    const sourceList = localList ?? remoteList!
    const mergedInfo = localList && remoteList
      ? mergeUserListFields(baseList, localList, remoteList)
      : { ...sourceList }
    const mergedSongs = mergeMusicList(
      baseList?.list ?? [],
      localList?.list ?? [],
      remoteList?.list ?? [],
    )
    userList.push({
      ...mergedInfo,
      origin: mergedInfo.origin ?? (mergedInfo.source && mergedInfo.sourceListId ? 'collected' : 'created'),
      list: mergedSongs,
    })
  }

  return {
    defaultList: mergeMusicList(base.defaultList, local.defaultList, remote.defaultList, true),
    loveList: mergeMusicList(base.loveList, local.loveList, remote.loveList),
    tempList: mergeMusicList(base.tempList, local.tempList, remote.tempList),
    userList,
  }
}

export const isSameListData = (a: SyncListData, b: SyncListData): boolean => {
  return isSameValue(normalizeUserListOrigin(a), normalizeUserListOrigin(b))
}

const hasOwn = (obj: Record<string, unknown> | null | undefined, key: string): boolean =>
  !!obj && Object.prototype.hasOwnProperty.call(obj, key)

const pickConflictValue = (local: unknown, remote: unknown): unknown => {
  return stableStringify(local) >= stableStringify(remote) ? local : remote
}

/**
 * 共有设置三方合并：
 * - 只有一端修改的设置key采用修改端；
 * - 两端同时修改同一key且冲突时使用确定性规则（避免两端来回覆盖）；
 * - 仅存在于一端的新key保留。
 */
export const mergeCommonSettingsThreeWay = (
  baseSettings: Record<string, unknown> | null | undefined,
  localSettings: Record<string, unknown> | null | undefined,
  remoteSettings: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): Record<string, unknown> => {
  const base = baseSettings ?? {}
  const local = localSettings ?? {}
  const remote = remoteSettings ?? {}
  const merged: Record<string, unknown> = {}
  for (const key of keys) {
    const inLocal = hasOwn(local, key)
    const inRemote = hasOwn(remote, key)
    if (!inLocal && !inRemote) continue
    if (!inLocal) {
      merged[key] = remote[key]
      continue
    }
    if (!inRemote) {
      merged[key] = local[key]
      continue
    }
    const lv = local[key]
    const rv = remote[key]
    if (isSameValue(lv, rv)) {
      merged[key] = lv
      continue
    }
    if (hasOwn(base, key)) {
      const bv = base[key]
      if (isSameValue(lv, bv)) {
        merged[key] = rv
        continue
      }
      if (isSameValue(rv, bv)) {
        merged[key] = lv
        continue
      }
      merged[key] = pickConflictValue(lv, rv)
      continue
    }
    merged[key] = pickConflictValue(lv, rv)
  }
  return merged
}
