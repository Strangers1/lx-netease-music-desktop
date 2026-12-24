import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { DOWNLOAD_STATUS, LIST_IDS } from '@common/constants'
import { normalizeDesktopLocale, toCloudLocale } from '@common/utils/lang'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'
import { getApiDataForSync, getApiList, overwriteApiDataForSync } from '@main/modules/userApi'
import { sendEvent } from '@main/modules/winMain'
import { getAllThemes, setAllThemes } from '@main/utils'
import getStore from '@main/utils/store'
import log from './log'
import * as webdav from './webdav'
import {
  createEmptyListData,
  hasListData,
  isSameListData,
  isSameValue,
  mergeCommonSettingsThreeWay,
  mergeListsThreeWay,
  normalizeUserListOrigin,
  type SyncListData,
} from './webdavMerge'
import {
  isSameUserApis,
  mergeUserApisThreeWay,
  normalizeSyncedUserApis,
  type SyncUserApisData,
} from './userApisMerge'
import {
  hashSyncObject,
  hashSyncText,
  isSameHashRecord,
  mergeFileMapThreeWay,
  mergeOrderedEntitiesThreeWay,
  normalizeThemeForSync,
  stableStringifySync,
} from './assetMerge'

interface ListsSyncFile {
  version?: string
  lastModified: number
  data: LX.List.ListDataFull
  playStats?: any[]
  playHistory?: any[]
  downloadTasks?: SyncedDownloadTask[]
  syncMeta?: {
    schema?: number
    updatedAt?: number
  }
}

interface SettingsSyncFile {
  version?: string
  lastModified?: number
  data?: Partial<LX.AppSetting>
  syncMeta?: {
    schema?: number
  }
}

interface SyncFingerprint {
  hash?: string
  localHash?: string
  remoteKey?: string
  remoteUrl?: string
  updatedAt?: number
}

interface WebDAVSyncState {
  listsBase?: LX.List.ListDataFull
  settingsBase?: Record<string, unknown>
  userApisBase?: SyncUserApisData
  downloadTasksBase?: SyncedDownloadTask[]
  themesBase?: LX.Theme[]
  fontsBase?: Record<string, string>
  imagesBase?: Record<string, string>
  fingerprints?: Record<string, SyncFingerprint>
}

interface SyncedDownloadTask {
  id: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  status: 'waiting' | 'downloading' | 'paused' | 'completed' | 'error'
  progress: {
    percent: number
    speed: string
    downloaded: number
    total: number
  }
  metadataStatus: {
    cover: 'pending' | 'success' | 'fail'
    lyric: 'pending' | 'success' | 'fail'
    tags: 'pending' | 'success' | 'fail'
  }
  errorMsg?: string
  createdAt: number
  filePath: string
  fileName: string
  isForceCookie?: boolean
  isRemoteSynced?: boolean
}

type UserApisSyncData = Awaited<ReturnType<typeof getApiDataForSync>>
interface WebDAVSelection {
  lists: boolean
  downloadTasks: boolean
  settings: boolean
  themes: boolean
  images: boolean
  cookies: boolean
}

type SyncCategory = keyof WebDAVSelection
type SyncDirtyCategory = SyncCategory | 'userApis'

const BACKUP_COOKIE_KEYS: string[] = [
  'common.wy_cookie',
  'common.wy_serpapi_key',
  'common.tx_cookie',
  'common.tx_cookie_source',
  'common.kg_cookie',
  'common.xiaomi_cookie',
  'common.xiaomi_service_token',
]

// 两端共有的功能设置项（排除 WebDAV/同步连接配置、Cookie、主题 ID 及设备本地项）
const COMMON_SYNC_SETTING_KEYS = [
  'common.langId',
  'common.apiSource',
  'common.navStatus',
  'player.togglePlayMethod',
  'player.playQuality',
  'player.playQualityMode',
  'player.playQualityBySource',
  'player.isShowLyricTranslation',
  'player.isShowLyricRoma',
  'player.isS2t',
  'player.isAutoCleanPlayedList',
  'list.isShowSource',
  'list.isSaveScrollLocation',
  'list.addMusicLocationType',
  'download.enable',
  'download.fileName',
  'download.writeAlias',
  'search.isShowHotSearch',
  'search.isShowHistorySearch',
  // 两端共有的同步内容勾选项（不含移动端独有的播放统计与各端本地自动同步开关）
  'sync.webdav.syncLists',
  'sync.webdav.syncDownloadTasks',
  'sync.webdav.syncSettings',
  'sync.webdav.syncThemes',
  'sync.webdav.syncImages',
  'sync.webdav.syncCookies',
] as const

let isSyncing = false
let syncTimer: NodeJS.Timeout | null = null
let isRegistered = false
let isApplyingRemoteSync = false
let syncStateCache: WebDAVSyncState | null = null
let syncStateDirty = false
let syncStateWriteTimer: NodeJS.Timeout | null = null
let syncStateWriteChain: Promise<void> = Promise.resolve()
const dirtyCategories = new Set<SyncDirtyCategory>()
let cachedLegacyDownloadTasks: { urlKey: string, tasks: SyncedDownloadTask[] | null, at: number } | null = null

const getSyncState = (): WebDAVSyncState => {
  if (syncStateCache) return syncStateCache
  const state = getStore('webdav_sync_state').get<WebDAVSyncState>('syncState')
  syncStateCache = state && typeof state === 'object' ? state : {}
  return syncStateCache
}

const getSyncStateFilePath = () => join(global.lxDataPath, 'webdav_sync_state.json')
const getWebdavUrlKey = () => (global.lx.appSetting['sync.webdav.url'] || '').trim().replace(/\/+$/, '')

const writeSyncStateFile = async() => {
  if (!syncStateDirty) {
    await syncStateWriteChain
    return
  }
  syncStateDirty = false
  const content = JSON.stringify({ syncState: getSyncState() })
  const filePath = getSyncStateFilePath()
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.temp`
  syncStateWriteChain = syncStateWriteChain.catch(() => {}).then(async() => {
    try {
      await writeFile(tempPath, content, 'utf8')
      await rename(tempPath, filePath)
    } catch (err) {
      syncStateDirty = true
      log.error('[WebDAV Sync] Failed to save sync state:', err)
      await unlink(tempPath).catch(() => {})
    }
  })
  await syncStateWriteChain
}

const flushSyncState = async() => {
  if (syncStateWriteTimer) {
    clearTimeout(syncStateWriteTimer)
    syncStateWriteTimer = null
  }
  await writeSyncStateFile()
}

const scheduleSyncStateWrite = () => {
  if (syncStateWriteTimer) clearTimeout(syncStateWriteTimer)
  syncStateWriteTimer = setTimeout(() => {
    syncStateWriteTimer = null
    void writeSyncStateFile()
  }, 500)
}

const saveSyncState = (updates: Partial<WebDAVSyncState>) => {
  syncStateCache = { ...getSyncState(), ...updates }
  syncStateDirty = true
  scheduleSyncStateWrite()
}

const getSyncFingerprints = (): Record<string, SyncFingerprint> => {
  const fingerprints = getSyncState().fingerprints
  return fingerprints && typeof fingerprints === 'object' ? fingerprints : {}
}

const saveSyncFingerprint = (path: string, entry: Omit<SyncFingerprint, 'remoteUrl'>) => {
  const fingerprints = {
    ...getSyncFingerprints(),
    [path]: {
      ...entry,
      remoteUrl: getWebdavUrlKey(),
    },
  }
  saveSyncState({ fingerprints })
}

const hashString = (value: string) => createHash('sha256').update(value).digest('hex')

const normalizeUserApisForSync = (data: UserApisSyncData): UserApisSyncData => {
  const scripts = data.scripts && typeof data.scripts === 'object' ? data.scripts : {}
  const sortedScripts: Record<string, string> = {}
  for (const key of Object.keys(scripts).sort()) sortedScripts[key] = scripts[key]
  return {
    list: Array.isArray(data.list) ? data.list : [],
    scripts: sortedScripts,
  }
}
const hashUserApisData = (data: UserApisSyncData) => hashString(JSON.stringify(normalizeUserApisForSync(data)))

const setSyncing = (syncing: boolean) => {
  isSyncing = syncing
}

const getRemotePath = (fileName: string) => {
  const path = global.lx.appSetting['sync.webdav.path'] || '/LX_Music/'
  const cleanPath = path.replace(/^\/|\/$/g, '')
  return cleanPath ? `/${cleanPath}/${fileName}` : `/${fileName}`
}

const getRemoteListsFilePath = () => getRemotePath('playlists.json')
const getRemoteSettingsFilePath = () => getRemotePath('settings.json')
const getRemoteLegacySettingsFilePath = () => getRemotePath('settings_desktop.json')
const getRemoteUserApisFilePath = () => getRemotePath('user_apis.json')
const getRemoteDownloadTasksFilePath = () => getRemotePath('download-tasks.json')
const getRemoteCookiesFilePath = () => getRemotePath('cookies.json')
const getRemoteThemesFilePath = () => getRemotePath('themes.zip')
const getRemoteImagesFilePath = () => getRemotePath('images.zip')

const getSelection = (): WebDAVSelection => ({
  lists: !!global.lx.appSetting['sync.webdav.syncLists'],
  downloadTasks: !!global.lx.appSetting['sync.webdav.syncDownloadTasks'],
  settings: !!global.lx.appSetting['sync.webdav.syncSettings'],
  themes: !!global.lx.appSetting['sync.webdav.syncThemes'],
  images: !!global.lx.appSetting['sync.webdav.syncImages'],
  cookies: !!global.lx.appSetting['sync.webdav.syncCookies'],
})

const hasSelection = (selection: WebDAVSelection) => Object.values(selection).some(Boolean) || false
const isAutoSyncEnabled = () => !!global.lx.appSetting['sync.webdav.autoSync'] && !!global.lx.appSetting['sync.webdav.url']
const isRealtimeAutoSync = () => isAutoSyncEnabled() && global.lx.appSetting['sync.webdav.autoSyncFrequency'] === 'realtime'

const normalizeRemoteListsData = (remoteData: Partial<ListsSyncFile>): ListsSyncFile => ({
  ...remoteData,
  lastModified: typeof remoteData.lastModified === 'number' ? remoteData.lastModified : 0,
  data: {
    defaultList: Array.isArray(remoteData.data?.defaultList) ? remoteData.data.defaultList : [],
    loveList: Array.isArray(remoteData.data?.loveList) ? remoteData.data.loveList : [],
    userList: Array.isArray(remoteData.data?.userList) ? remoteData.data.userList : [],
    tempList: Array.isArray(remoteData.data?.tempList) ? remoteData.data.tempList : [],
  },
  playStats: Array.isArray(remoteData.playStats) ? remoteData.playStats : undefined,
  playHistory: Array.isArray(remoteData.playHistory) ? remoteData.playHistory : undefined,
  downloadTasks: Array.isArray(remoteData.downloadTasks) ? normalizeDownloadTasksForSync(remoteData.downloadTasks) : undefined,
  syncMeta: remoteData.syncMeta && typeof remoteData.syncMeta === 'object' ? remoteData.syncMeta : undefined,
})

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const SHARED_NAV_STATUS_KEYS = ['nav_top', 'nav_love', 'nav_my_playlist'] as const
const SYNCABLE_QUALITY_VALUES = ['master', 'atmos_plus', 'atmos', 'hires', 'flac', '320k', '128k'] as const
const SYNCABLE_PLAY_METHOD_VALUES = ['listLoop', 'random', 'list', 'singleLoop', 'none', 'heartbeat'] as const
const SYNCABLE_DOWNLOAD_FILE_NAME_VALUES = ['歌名 - 歌手', '歌手 - 歌名', '歌名'] as const
const BOOLEAN_COMMON_SETTING_KEYS = new Set<string>([
  'player.isShowLyricTranslation',
  'player.isShowLyricRoma',
  'player.isS2t',
  'player.isAutoCleanPlayedList',
  'list.isShowSource',
  'list.isSaveScrollLocation',
  'download.enable',
  'download.writeAlias',
  'search.isShowHotSearch',
  'search.isShowHistorySearch',
  'sync.webdav.syncLists',
  'sync.webdav.syncDownloadTasks',
  'sync.webdav.syncSettings',
  'sync.webdav.syncThemes',
  'sync.webdav.syncImages',
  'sync.webdav.syncCookies',
])

// 桌面端与移动端音质命名不同（flac24bit/wav/ape → hires、192k → 320k），写入云端前统一成移动端可识别的档位
const normalizeQualityForSync = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  if (value == 'flac24bit' || value == 'wav' || value == 'ape') return 'hires'
  if (value == '192k') return '320k'
  return (SYNCABLE_QUALITY_VALUES as readonly string[]).includes(value) ? value : undefined
}

const sanitizeCommonSettingValue = (key: string, value: unknown): unknown => {
  if (BOOLEAN_COMMON_SETTING_KEYS.has(key)) return typeof value === 'boolean' ? value : undefined
  switch (key) {
    case 'common.langId': {
      // 云端统一使用移动端的语言标识格式（zh_cn），桌面端本地使用 zh-cn
      const cloudLocale = toCloudLocale(value)
      return cloudLocale || undefined
    }
    case 'common.apiSource':
      return typeof value === 'string' && value.trim() ? value : undefined
    case 'common.navStatus': {
      if (!isPlainObject(value)) return undefined
      const navStatus: Record<string, boolean> = {}
      for (const navKey of SHARED_NAV_STATUS_KEYS) {
        if (typeof value[navKey] === 'boolean') navStatus[navKey] = value[navKey]
      }
      return Object.keys(navStatus).length ? navStatus : undefined
    }
    case 'player.togglePlayMethod':
      return typeof value === 'string' && (SYNCABLE_PLAY_METHOD_VALUES as readonly string[]).includes(value)
        ? value
        : undefined
    case 'player.playQuality':
      return normalizeQualityForSync(value)
    case 'player.playQualityMode':
      return value == 'global' || value == 'platform' ? value : undefined
    case 'player.playQualityBySource': {
      if (!isPlainObject(value)) return undefined
      const result: Record<string, string> = {}
      for (const source of ['wy', 'tx', 'kg', 'kw', 'mg']) {
        const quality = normalizeQualityForSync(value[source])
        if (quality) result[source] = quality
      }
      return Object.keys(result).length ? result : undefined
    }
    case 'list.addMusicLocationType':
      return value == 'top' || value == 'bottom' ? value : undefined
    case 'download.fileName':
      return typeof value === 'string' && (SYNCABLE_DOWNLOAD_FILE_NAME_VALUES as readonly string[]).includes(value)
        ? value
        : undefined
    default:
      return value
  }
}

const pickCommonSettings = (settings: Partial<LX.AppSetting> | null | undefined): Record<string, unknown> => {
  const result: Record<string, unknown> = {}
  if (!settings) return result
  const source = settings as Record<string, unknown>
  for (const key of COMMON_SYNC_SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key) || source[key] === undefined) continue
    const value = sanitizeCommonSettingValue(key, source[key])
    if (value !== undefined) result[key] = value
  }
  return result
}

const getLocalCookiesForSync = () => {
  const cookies: Record<string, unknown> = {}
  const settings = global.lx.appSetting as unknown as Record<string, unknown>
  for (const key of BACKUP_COOKIE_KEYS) {
    // 空字符串不应写入云端，避免把手机端已保存的 Cookie 清空
    if (typeof settings[key] === 'string' && settings[key].trim()) cookies[key] = settings[key]
  }
  return cookies
}

const parseJsonSafe = (content: string | null): any => {
  if (!content) return null
  try {
    return JSON.parse(content)
  } catch {
    return null
  }
}

const getLocalListData = async(): Promise<LX.List.ListDataFull> => {
  // Comlink 远程调用返回 Promise，但 worker 侧 getAllUserList 实际为同步实现，类型定义在 lint 与 ts-loader 间存在差异
  // eslint-disable-next-line @typescript-eslint/await-thenable
  const userListInfos = await global.lx.worker.dbService.getAllUserList() as unknown as LX.List.UserListInfo[]
  const userList: LX.List.UserListInfoFull[] = []
  for (const list of userListInfos) {
    userList.push({
      id: list.id,
      name: list.name,
      source: list.source,
      sourceListId: list.sourceListId,
      origin: list.source && list.sourceListId ? 'collected' : 'created',
      locationUpdateTime: list.locationUpdateTime,
      list: await global.lx.worker.dbService.getListMusics(list.id),
    })
  }

  return {
    defaultList: await global.lx.worker.dbService.getListMusics(LIST_IDS.DEFAULT),
    loveList: await global.lx.worker.dbService.getListMusics(LIST_IDS.LOVE),
    userList,
    tempList: await global.lx.worker.dbService.getListMusics(LIST_IDS.TEMP),
  }
}

const normalizeDownloadTasksForSync = (tasks: SyncedDownloadTask[]): SyncedDownloadTask[] => {
  return tasks.filter(task => task?.id && task.musicInfo).map(task => ({
    id: String(task.id),
    musicInfo: task.musicInfo,
    quality: task.quality,
    status: 'paused',
    errorMsg: '',
    isRemoteSynced: false,
    progress: {
      percent: 0,
      speed: '',
      downloaded: 0,
      total: task.progress?.total ?? 0,
    },
    metadataStatus: {
      cover: 'pending',
      lyric: 'pending',
      tags: 'pending',
    },
    createdAt: Number.isFinite(task.createdAt) ? task.createdAt : 0,
    filePath: task.filePath ?? '',
    fileName: task.fileName ?? '',
    isForceCookie: task.isForceCookie,
  }))
}

const getLocalDownloadTasksForSync = async(): Promise<SyncedDownloadTask[]> => {
  const downloadList = await global.lx.worker.dbService.getDownloadList()
  return normalizeDownloadTasksForSync(downloadList.map((task, index) => ({
    id: task.id,
    musicInfo: task.metadata.musicInfo,
    quality: task.metadata.quality,
    status: 'paused',
    progress: {
      percent: 0,
      speed: '',
      downloaded: 0,
      total: task.total,
    },
    metadataStatus: {
      cover: 'pending',
      lyric: 'pending',
      tags: 'pending',
    },
    errorMsg: '',
    createdAt: task.createdAt ?? Date.now() - index,
    filePath: task.metadata.filePath,
    fileName: task.metadata.fileName,
    isForceCookie: task.metadata.isNeteaseCookieUrl,
    isRemoteSynced: false,
  })))
}

const getDownloadTaskFileExt = (task: SyncedDownloadTask): LX.Download.FileExt => {
  const ext = task.fileName.match(/\.([^.\\/]+)$/)?.[1]?.toLowerCase()
  switch (ext) {
    case 'ape':
    case 'flac':
    case 'wav':
    case 'mp3':
      return ext
    default:
      switch (task.quality) {
        case 'ape':
          return 'ape'
        case 'flac':
        case 'flac24bit':
          return 'flac'
        case 'wav':
          return 'wav'
        default:
          return 'mp3'
      }
  }
}

const toRemoteSyncedDownloadTask = (task: SyncedDownloadTask): LX.Download.ListItem => {
  return {
    id: task.id,
    isComplate: false,
    status: DOWNLOAD_STATUS.PAUSE,
    statusText: '',
    downloaded: 0,
    total: task.progress?.total ?? 0,
    progress: 0,
    speed: '',
    writeQueue: 0,
    createdAt: task.createdAt,
    isRemoteSynced: true,
    metadata: {
      musicInfo: task.musicInfo,
      url: null,
      quality: task.quality,
      ext: getDownloadTaskFileExt(task),
      fileName: task.fileName,
      filePath: task.filePath,
      isNeteaseCookieUrl: task.isForceCookie,
    },
  }
}

const setLocalListData = async(listData: LX.List.ListDataFull) => {
  await global.lx.event_list.list_data_overwrite(listData, true)
}

const readRemoteLists = async(path = getRemoteListsFilePath()) => {
  let remoteListsContent = await webdav.downloadFile(path)
  // 兼容移动端旧版使用的 lists.json 别名
  if (remoteListsContent == null && path.endsWith('/playlists.json')) {
    remoteListsContent = await webdav.downloadFile(path.replace(/\/playlists\.json$/, '/lists.json'))
  }
  if (remoteListsContent == null) return null
  const parsed = JSON.parse(remoteListsContent)
  if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
    throw new Error('云端歌单文件格式无效')
  }
  const remoteMeta = normalizeRemoteListsData(parsed)
  // 记住云端歌单是否内嵌旧版下载任务：后续独立任务同步若刚读过歌单，就不必再次下载 playlists.json
  cachedLegacyDownloadTasks = {
    urlKey: getWebdavUrlKey(),
    tasks: Array.isArray(remoteMeta.downloadTasks) ? remoteMeta.downloadTasks : null,
    at: Date.now(),
  }
  return remoteMeta
}

const uploadLists = async(
  path: string,
  listsData: LX.List.ListDataFull,
): Promise<number> => {
  const normalizedLists = normalizeUserListOrigin(listsData as unknown as SyncListData) as unknown as LX.List.ListDataFull
  const timestamp = Date.now()
  // playlists.json 只保存歌单，下载任务写入独立文件；旧版内嵌字段会在首次同步时被清理
  const dataObject: ListsSyncFile = {
    version: '2',
    lastModified: timestamp,
    data: normalizedLists,
    syncMeta: {
      schema: 2,
      updatedAt: timestamp,
    },
  }
  await webdav.uploadFile(path, JSON.stringify(dataObject))
  return timestamp
}

const applyCommonSettingsToLocal = (settings: Record<string, unknown>, skipApiSource = false) => {
  const updates: Record<string, unknown> = {}
  const current = global.lx.appSetting as unknown as Record<string, unknown>
  const localCommon = pickCommonSettings(global.lx.appSetting)
  for (const key of COMMON_SYNC_SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(settings, key)) continue
    if (key === 'common.apiSource' && skipApiSource) continue
    // 云端值与本地规范化后的值一致时无需改动本地原始设置（例如本地沿用历史音质别名）
    if (isSameValue(localCommon[key], settings[key])) continue
    let value = settings[key]
    if (key == 'common.langId') {
      // 兼容云端/旧配置下划线格式，并避免无效语言标识写入本地触发空白页
      const locale = normalizeDesktopLocale(value)
      if (!locale) continue
      value = locale
    } else if (key == 'common.navStatus' && isPlainObject(value)) {
      // 仅合并两端共有的导航项，保留桌面端独有的导航键不被覆盖丢失
      const currentNavStatus = isPlainObject(current[key]) ? current[key] : {}
      value = { ...currentNavStatus, ...value }
    }
    if (!isSameValue(current[key], value)) updates[key] = value
  }
  if (!Object.keys(updates).length) return false
  isApplyingRemoteSync = true
  try {
    global.lx.event_app.update_config(updates as Partial<LX.AppSetting>)
  } finally {
    isApplyingRemoteSync = false
  }
  return true
}

// 歌单三方双向合并：以本地上次成功同步的快照为 base，合并本地与云端，并写回本地与云端
const syncListsCore = async(): Promise<{ timestamp: number | null, uploaded: boolean, appliedLocal: boolean, remoteData: ListsSyncFile | null }> => {
  const localRaw = await getLocalListData()
  const local = normalizeUserListOrigin(localRaw as unknown as SyncListData) as unknown as LX.List.ListDataFull
  let remoteData: ListsSyncFile | null
  try {
    remoteData = await readRemoteLists()
  } catch (err: any) {
    // 读取云端失败/文件损坏时直接中止，避免用本地数据覆盖云端歌单及播放历史
    throw new Error(`读取云端歌单失败，已取消同步以避免覆盖云端数据: ${err?.message ?? err}`)
  }
  const state = getSyncState()
  const base = state.listsBase
    ? normalizeUserListOrigin(state.listsBase as unknown as SyncListData)
    : createEmptyListData()
  const remote = remoteData
    ? normalizeUserListOrigin(remoteData.data as unknown as SyncListData) as unknown as LX.List.ListDataFull
    : null

  let merged: LX.List.ListDataFull
  if (!remoteData || !remote) {
    merged = local
    if (!hasListData(merged)) {
      return { timestamp: null, uploaded: false, appliedLocal: false, remoteData }
    }
  } else {
    const isNewProtocol = typeof remoteData.syncMeta?.schema === 'number' && remoteData.syncMeta.schema >= 2
    if (!isNewProtocol && !hasListData(remote) && hasListData(local)) {
      // 兼容旧版异常空文件：不把旧版空文件当成“全部删除”，而用本地歌单修复云端
      log.warn('[WebDAV Sync] Cloud playlist file is empty and has no sync meta, repair cloud with local lists')
      merged = local
    } else {
      merged = mergeListsThreeWay(base, local as unknown as SyncListData, remote as unknown as SyncListData) as unknown as LX.List.ListDataFull
    }
  }

  let appliedLocal = false
  if (!isSameListData(local as unknown as SyncListData, merged as unknown as SyncListData)) {
    log.info('[WebDAV Sync] Applying merged playlists to local')
    isApplyingRemoteSync = true
    try {
      await setLocalListData(merged)
    } finally {
      isApplyingRemoteSync = false
    }
    appliedLocal = true
  }

  const hasLegacyExtras = !!remoteData && (
    Array.isArray(remoteData.playStats) ||
    Array.isArray(remoteData.playHistory) ||
    Array.isArray(remoteData.downloadTasks)
  )
  if (!remoteData || !isSameListData(merged as unknown as SyncListData, remote as unknown as SyncListData) || hasLegacyExtras) {
    const timestamp = await uploadLists(getRemoteListsFilePath(), merged)
    saveSyncState({ listsBase: merged })
    return { timestamp, uploaded: true, appliedLocal, remoteData }
  }

  saveSyncState({ listsBase: merged })
  return { timestamp: remoteData.lastModified || Date.now(), uploaded: false, appliedLocal, remoteData }
}

// 共有设置三方双向合并
const syncSettingsCore = async(): Promise<{ timestamp: number | null, uploaded: boolean }> => {
  let remoteFile: SettingsSyncFile | null
  try {
    remoteFile = await readRemoteSettingsFile()
  } catch (err: any) {
    throw new Error(`读取云端设置失败，已取消同步以避免覆盖云端数据: ${err?.message ?? err}`)
  }
  const localCommon = pickCommonSettings(global.lx.appSetting)
  const remoteCommon = pickCommonSettings(remoteFile?.data)
  const state = getSyncState()
  // 首次升级无本地快照时按确定性冲突规则合并，两端会收敛到同一结果；之后按 base 三方合并
  const base = state.settingsBase
  const merged = mergeCommonSettingsThreeWay(base, localCommon, remoteCommon, COMMON_SYNC_SETTING_KEYS)
  if (!Object.keys(merged).length) return { timestamp: null, uploaded: false }

  const apiList = getApiList()
  const localApiSource = global.lx.appSetting['common.apiSource']
  const mergedApiSource = merged['common.apiSource']
  // 选中的自定义音源在本机不存在时不应用也不回写，避免覆盖另一端的有效选择
  const canUseMergedApiSource = mergedApiSource === undefined ||
    mergedApiSource === localApiSource ||
    typeof mergedApiSource !== 'string' ||
    !mergedApiSource.startsWith('user_api') ||
    apiList.some(api => api.id === mergedApiSource)
  applyCommonSettingsToLocal(merged, !canUseMergedApiSource)

  const remoteSame = !!remoteFile &&
    (!remoteFile.data || Object.keys(remoteFile.data).every(key => (COMMON_SYNC_SETTING_KEYS as readonly string[]).includes(key))) &&
    isSameValue(remoteCommon, merged)
  let timestamp: number
  let uploaded = false
  if (remoteSame) {
    timestamp = remoteFile?.lastModified ?? Date.now()
  } else {
    timestamp = Date.now()
    await webdav.uploadFile(getRemoteSettingsFilePath(), JSON.stringify({
      version: '2',
      lastModified: timestamp,
      data: merged,
      syncMeta: {
        schema: 2,
      },
    }))
    uploaded = true
  }
  const nextSettingsBase: Record<string, unknown> = { ...merged }
  if (!canUseMergedApiSource && mergedApiSource !== undefined) {
    nextSettingsBase['common.apiSource'] = localApiSource ?? ''
  }
  saveSyncState({ settingsBase: nextSettingsBase })
  return { timestamp, uploaded }
}

const toSyncUserApisData = (data: UserApisSyncData): SyncUserApisData =>
  normalizeSyncedUserApis(data) ?? { list: [], scripts: {} }

const readRemoteUserApis = async(): Promise<{ data: SyncUserApisData, lastModified?: number } | null> => {
  const content = await webdav.downloadFile(getRemoteUserApisFilePath())
  if (!content) return null
  const parsed = parseJsonSafe(content)
  if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) {
    throw new Error('云端音源文件格式无效')
  }
  const normalized = normalizeSyncedUserApis(parsed.data)
  if (!normalized) throw new Error('云端音源数据格式无效')
  return {
    data: normalized,
    lastModified: typeof parsed.lastModified === 'number' ? parsed.lastModified : undefined,
  }
}

// 音源三方双向合并：本地卸载/更新插件与云端音源变更都能同步，且不会被旧云端数据复活
const syncUserApisCore = async(options: { force?: boolean } = {}): Promise<{ timestamp: number | null, uploaded: boolean }> => {
  const local = toSyncUserApisData(await getApiDataForSync())
  let remoteFile: { data: SyncUserApisData, lastModified?: number } | null
  try {
    remoteFile = await readRemoteUserApis()
  } catch (err: any) {
    throw new Error(`读取云端音源失败，已取消音源同步以避免覆盖云端数据: ${err?.message ?? err}`)
  }
  const state = getSyncState()
  // 云端文件缺失视为“尚未上传”，不按删除处理，避免云端音源文件误删时清空本地插件
  const merged = remoteFile
    ? mergeUserApisThreeWay(state.userApisBase, local, remoteFile.data)
    : local
  const hasRemoteFile = !!remoteFile
  const mergedHas = merged.list.length > 0
  if (!mergedHas && !hasRemoteFile) {
    saveSyncState({ userApisBase: merged })
    return { timestamp: null, uploaded: false }
  }

  if (!isSameUserApis(local, merged)) {
    overwriteApiDataForSync(merged as unknown as UserApisSyncData)
  }

  const remoteSame = hasRemoteFile && isSameUserApis(remoteFile!.data, merged)
  let timestamp = remoteFile?.lastModified ?? null
  let uploaded = false
  const shouldUpload = hasRemoteFile
    ? !remoteSame || (options.force === true && mergedHas)
    : mergedHas
  if (shouldUpload) {
    const nextTimestamp = Date.now()
    const path = getRemoteUserApisFilePath()
    await webdav.uploadFile(path, JSON.stringify({
      version: '2',
      lastModified: nextTimestamp,
      data: {
        list: merged.list,
        scripts: merged.scripts,
      },
    }))
    saveSyncFingerprint(path, {
      hash: hashUserApisData(merged as unknown as UserApisSyncData),
      updatedAt: nextTimestamp,
    })
    timestamp = nextTimestamp
    uploaded = true
  }
  saveSyncState({ userApisBase: merged })
  return { timestamp, uploaded }
}

const readDirectoryFiles = async(dirPath: string, prefix: string): Promise<Array<{ name: string, data: Buffer }>> => {
  const files: Array<{ name: string, data: Buffer }> = []
  const walk = async(absoluteDir: string, relativeDir: string) => {
    const entries = await readdir(absoluteDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const relative = `${relativeDir}/${entry.name}`
      const absolute = join(absoluteDir, entry.name)
      if (entry.isDirectory()) await walk(absolute, relative)
      else if (entry.isFile()) files.push({ name: relative, data: await readFile(absolute) })
    }
  }
  await walk(dirPath, prefix)
  return files
}

const isSafeZipPath = (entryPath: string) => {
  const segments = entryPath.replace(/\\/g, '/').split('/').filter(Boolean)
  return segments.length > 0 && !segments.some(segment => segment === '.' || segment === '..' || segment.includes(':'))
}

// 与移动端 zipUtils.ts 的 parseZip 兼容：必须使用 STORE（method 0）且关闭数据描述符（flags bit 3）
const isMobileCompatibleZip = (buffer: Buffer, metadataName: string): boolean => {
  let pos = 0
  let foundMetadata = false
  let entryCount = 0
  while (pos + 30 <= buffer.length) {
    const signature = buffer.readUInt32LE(pos)
    if (signature === 0x06054b50 || signature === 0x02014b50) break
    if (signature !== 0x04034b50) return false
    const flags = buffer.readUInt16LE(pos + 6)
    const method = buffer.readUInt16LE(pos + 8)
    const compressedSize = buffer.readUInt32LE(pos + 18)
    const uncompressedSize = buffer.readUInt32LE(pos + 22)
    const nameLen = buffer.readUInt16LE(pos + 26)
    const extraLen = buffer.readUInt16LE(pos + 28)
    if (method !== 0 || (flags & 0x08) === 0x08) return false
    if (compressedSize !== uncompressedSize) return false
    const dataStart = pos + 30 + nameLen + extraLen
    if (dataStart + uncompressedSize > buffer.length) return false
    const name = buffer.toString('utf8', pos + 30, pos + 30 + nameLen)
    if (name === metadataName) {
      const data = buffer.subarray(dataStart, dataStart + uncompressedSize)
      if (!data.length) return false
      try {
        JSON.parse(data.toString('utf8'))
        foundMetadata = true
      } catch {
        return false
      }
    }
    entryCount++
    pos = dataStart + compressedSize
  }
  return foundMetadata && entryCount > 0
}

const generateMobileCompatibleZip = async(zip: JSZip): Promise<Buffer> => {
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'STORE',
    streamFiles: false,
  })
}

const collectLocalFilesMap = async(dirs: Array<[string, string]>): Promise<Record<string, string>> => {
  const result: Record<string, string> = {}
  for (const [dir, prefix] of dirs) {
    const files = await readDirectoryFiles(join(global.lxDataPath, dir), prefix)
    for (const file of files) result[file.name] = file.data.toString('base64')
  }
  return result
}

const getFileHashMap = (files: Record<string, string>): Record<string, string> => {
  const map: Record<string, string> = {}
  for (const [name, content] of Object.entries(files)) map[name] = hashSyncText(content)
  return map
}

const applyMergedFilesToLocal = async(
  dirs: Array<[string, string]>,
  localFiles: Record<string, string>,
  mergedHashes: Record<string, string>,
  remoteFiles: Record<string, string>,
  picks: Record<string, 'local' | 'remote'>,
) => {
  for (const name of Object.keys(localFiles)) {
    if (Object.prototype.hasOwnProperty.call(mergedHashes, name)) continue
    if (!isSafeZipPath(name)) continue
    await unlink(join(global.lxDataPath, ...name.split('/'))).catch(() => {})
  }
  for (const name of Object.keys(mergedHashes)) {
    if (picks[name] !== 'remote') continue
    const content = remoteFiles[name]
    if (content == null || !isSafeZipPath(name)) continue
    const targetPath = join(global.lxDataPath, ...name.split('/'))
    await mkdir(join(targetPath, '..'), { recursive: true })
    await writeFile(targetPath, Buffer.from(content, 'base64'))
  }
  void dirs
}

const getThemeKey = (theme: LX.Theme): string =>
  (theme && String((theme as any).id || '')) ||
  (theme && String((theme as any).name || ''))
const getThemeHash = (theme: LX.Theme): string =>
  hashSyncObject(normalizeThemeForSync(theme))
const toThemeHashMap = (list: LX.Theme[]) => {
  const map: Record<string, string> = {}
  for (const theme of list) map[getThemeKey(theme)] = getThemeHash(theme)
  return map
}

const parseRemoteThemesZip = async(content: Buffer | null): Promise<{ themes: LX.Theme[], fonts: Record<string, string> } | null> => {
  if (!content) return null
  if (!content.length) throw new Error('themes.zip 为空')
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(content)
  } catch (err: any) {
    throw new Error(`themes.zip 解析失败: ${err?.message ?? err}`)
  }
  const metadata = zip.file('themes.json') as { async: (type: 'string') => Promise<string | Buffer> } | null
  if (!metadata) throw new Error('themes.zip 缺少 themes.json')
  const parsed = parseJsonSafe(await metadata.async('string') as string)
  const rawThemes = parsed?.data?.themesData ?? (Array.isArray(parsed?.data) ? parsed.data : parsed?.themesData)
  if (!Array.isArray(rawThemes)) throw new Error('themes.zip 中的主题列表格式无效')
  const fonts: Record<string, string> = {}
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    const name = entry.name.replace(/\\/g, '/')
    if (!name.startsWith('fonts/') || !isSafeZipPath(name)) continue
    fonts[name] = ((await entry.async('nodebuffer')) as Buffer).toString('base64')
  }
  return { themes: rawThemes as LX.Theme[], fonts }
}

const syncThemesCore = async(): Promise<{ timestamp: number | null, uploaded: boolean, appliedLocal: boolean }> => {
  const remotePath = getRemoteThemesFilePath()
  const remoteContent = await webdav.downloadFileBuffer(remotePath)
  let remote: { themes: LX.Theme[], fonts: Record<string, string> } | null
  try {
    remote = await parseRemoteThemesZip(remoteContent)
  } catch (err: any) {
    throw new Error(`读取云端主题失败，已取消同步以避免覆盖云端数据: ${err?.message ?? err}`)
  }
  const localThemes = getAllThemes().userThemes ?? []
  const localFonts = await collectLocalFilesMap([['fonts', 'fonts']])
  const localFontHashes = getFileHashMap(localFonts)
  const state = getSyncState()
  let mergedThemes: LX.Theme[]
  let fontPlan: { hashes: Record<string, string>, picks: Record<string, 'local' | 'remote'> }
  if (!remote) {
    mergedThemes = localThemes.slice()
    fontPlan = {
      hashes: localFontHashes,
      picks: Object.fromEntries(Object.keys(localFontHashes).map(key => [key, 'local' as const])),
    }
  } else {
    mergedThemes = mergeOrderedEntitiesThreeWay(
      state.themesBase,
      localThemes,
      remote.themes,
      getThemeKey,
      getThemeHash,
    )
    fontPlan = mergeFileMapThreeWay(state.fontsBase, localFontHashes, getFileHashMap(remote.fonts))
  }

  const themesChangedLocal = stableStringifySync(localThemes) !== stableStringifySync(mergedThemes)
  const fontsChangedLocal = !isSameHashRecord(localFontHashes, fontPlan.hashes)
  let appliedLocal = false
  if (themesChangedLocal || fontsChangedLocal) {
    isApplyingRemoteSync = true
    try {
      if (themesChangedLocal) {
        setAllThemes(mergedThemes)
        global.lx.event_app.theme_change()
      }
      if (fontsChangedLocal) {
        await applyMergedFilesToLocal(
          [['fonts', 'fonts']],
          localFonts,
          fontPlan.hashes,
          remote?.fonts ?? {},
          remote ? fontPlan.picks : {},
        )
      }
    } finally {
      isApplyingRemoteSync = false
    }
    appliedLocal = true
  }

  const mergedEmpty = !mergedThemes.length && !Object.keys(fontPlan.hashes).length
  const mobileCompatible = !remoteContent || isMobileCompatibleZip(remoteContent, 'themes.json')
  const remoteSame = !!remote &&
    mobileCompatible &&
    isSameHashRecord(toThemeHashMap(mergedThemes), toThemeHashMap(remote.themes)) &&
    isSameHashRecord(fontPlan.hashes, getFileHashMap(remote.fonts))
  let uploaded = false
  let timestamp: number | null = remote ? (remoteContent ? Date.now() : null) : null
  if ((!remote && !mergedEmpty) || (remote && !remoteSame)) {
    timestamp = Date.now()
    const zip = new JSZip()
    zip.file('themes.json', JSON.stringify({
      version: '3',
      lastModified: timestamp,
      data: { themesData: mergedThemes },
    }), { createFolders: false })
    for (const name of Object.keys(fontPlan.hashes)) {
      const content = fontPlan.picks[name] === 'remote' ? remote?.fonts[name] : localFonts[name]
      if (content == null || !isSafeZipPath(name)) continue
      zip.file(name, Buffer.from(content, 'base64'), { createFolders: false })
    }
    const buffer = await generateMobileCompatibleZip(zip)
    await webdav.uploadFile(remotePath, buffer, 'application/zip')
    uploaded = true
  }
  saveSyncState({ themesBase: mergedThemes, fontsBase: fontPlan.hashes })
  return { timestamp, uploaded, appliedLocal }
}

const parseRemoteImagesZip = async(content: Buffer | null): Promise<{ images: Record<string, string> } | null> => {
  if (!content) return null
  if (!content.length) throw new Error('images.zip 为空')
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(content)
  } catch (err: any) {
    throw new Error(`images.zip 解析失败: ${err?.message ?? err}`)
  }
  if (!zip.file('manifest.json')) throw new Error('images.zip 缺少 manifest.json')
  const images: Record<string, string> = {}
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    const name = entry.name.replace(/\\/g, '/')
    if (name === 'manifest.json') continue
    if (!name.startsWith('theme_images/') && !name.startsWith('backgrounds/')) continue
    if (!isSafeZipPath(name)) continue
    images[name] = ((await entry.async('nodebuffer')) as Buffer).toString('base64')
  }
  return { images }
}

const syncImagesCore = async(): Promise<{ timestamp: number | null, uploaded: boolean, appliedLocal: boolean }> => {
  const remotePath = getRemoteImagesFilePath()
  const remoteContent = await webdav.downloadFileBuffer(remotePath)
  let remote: { images: Record<string, string> } | null
  try {
    remote = await parseRemoteImagesZip(remoteContent)
  } catch (err: any) {
    throw new Error(`读取云端图片失败，已取消同步以避免覆盖云端数据: ${err?.message ?? err}`)
  }
  const localImages = await collectLocalFilesMap([['theme_images', 'theme_images'], ['backgrounds', 'backgrounds']])
  const localHashes = getFileHashMap(localImages)
  const state = getSyncState()
  const plan = remote
    ? mergeFileMapThreeWay(state.imagesBase, localHashes, getFileHashMap(remote.images))
    : {
        hashes: localHashes,
        picks: Object.fromEntries(Object.keys(localHashes).map(key => [key, 'local' as const])),
      }
  const mergedEmpty = !Object.keys(plan.hashes).length
  const changedLocal = !isSameHashRecord(localHashes, plan.hashes)
  let appliedLocal = false
  if (changedLocal) {
    isApplyingRemoteSync = true
    try {
      await applyMergedFilesToLocal(
        [['theme_images', 'theme_images'], ['backgrounds', 'backgrounds']],
        localImages,
        plan.hashes,
        remote?.images ?? {},
        remote ? plan.picks : {},
      )
    } finally {
      isApplyingRemoteSync = false
    }
    appliedLocal = true
  }

  const mobileCompatible = !remoteContent || isMobileCompatibleZip(remoteContent, 'manifest.json')
  const remoteSame = !!remote && mobileCompatible &&
    isSameHashRecord(plan.hashes, getFileHashMap(remote.images))
  let uploaded = false
  let timestamp: number | null = remote ? Date.now() : null
  if ((!remote && !mergedEmpty) || (remote && !remoteSame)) {
    timestamp = Date.now()
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
      version: '3',
      lastModified: timestamp,
      data: {},
    }), { createFolders: false })
    for (const name of Object.keys(plan.hashes)) {
      const content = plan.picks[name] === 'remote' ? remote?.images[name] : localImages[name]
      if (content == null || !isSafeZipPath(name)) continue
      zip.file(name, Buffer.from(content, 'base64'), { createFolders: false })
    }
    const buffer = await generateMobileCompatibleZip(zip)
    await webdav.uploadFile(remotePath, buffer, 'application/zip')
    uploaded = true
  }
  saveSyncState({ imagesBase: plan.hashes })
  return { timestamp, uploaded, appliedLocal }
}

const pickNonEmptyCookies = (source: Record<string, unknown> | null | undefined) => {
  const cookies: Record<string, string> = {}
  if (!source) return cookies
  for (const key of BACKUP_COOKIE_KEYS) {
    const value = source[key]
    if (typeof value === 'string' && value.trim()) cookies[key] = value
  }
  return cookies
}

const syncCookiesCore = async(): Promise<{ timestamp: number | null, uploaded: boolean, appliedLocal: boolean }> => {
  const remotePath = getRemoteCookiesFilePath()
  let content = await webdav.downloadFile(remotePath)
  if (!content) content = await webdav.downloadFile(getRemotePath('accounts.json'))
  let remoteCookies: Record<string, string> = {}
  let hasRemoteFile = false
  let remoteLastModified: number | null = null
  if (content) {
    hasRemoteFile = true
    let parsed: any
    try {
      parsed = JSON.parse(content)
    } catch {
      throw new Error('读取云端 Cookie 失败：cookies.json 格式无效')
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('读取云端 Cookie 失败：cookies.json 格式无效')
    const raw = parsed?.data?.cookies ?? parsed?.data ?? parsed
    remoteCookies = pickNonEmptyCookies(raw)
    if (typeof parsed?.lastModified === 'number') remoteLastModified = parsed.lastModified
  }
  const localCookies = getLocalCookiesForSync() as Record<string, string>
  // Cookie 只做非空并集：本地非空优先，空值永不上传也不会清空另一端
  const merged: Record<string, string> = { ...remoteCookies, ...localCookies }
  const updates: Record<string, unknown> = {}
  const current = global.lx.appSetting as unknown as Record<string, unknown>
  for (const key of Object.keys(merged)) {
    if (current[key] !== merged[key]) updates[key] = merged[key]
  }
  let appliedLocal = false
  if (Object.keys(updates).length) {
    isApplyingRemoteSync = true
    try {
      global.lx.event_app.update_config(updates as Partial<LX.AppSetting>)
    } finally {
      isApplyingRemoteSync = false
    }
    appliedLocal = true
  }
  let uploaded = false
  let timestamp: number | null = remoteLastModified
  const mergedEmpty = !Object.keys(merged).length
  if (!hasRemoteFile) {
    if (!mergedEmpty) {
      timestamp = Date.now()
      await webdav.uploadFile(remotePath, JSON.stringify({
        version: '3',
        lastModified: timestamp,
        data: { cookies: merged },
      }))
      uploaded = true
    }
  } else if (stableStringifySync(merged) !== stableStringifySync(remoteCookies)) {
    timestamp = Date.now()
    await webdav.uploadFile(remotePath, JSON.stringify({
      version: '3',
      lastModified: timestamp,
      data: { cookies: merged },
    }))
    uploaded = true
  }
  return { timestamp, uploaded, appliedLocal }
}

const readRemoteDownloadTasksFile = async(): Promise<{
  downloadTasks: SyncedDownloadTask[]
  fromStandalone: boolean
  lastModified: number
} | null> => {
  const content = await webdav.downloadFile(getRemoteDownloadTasksFilePath())
  if (content) {
    const parsed = parseJsonSafe(content)
    if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
      throw new Error('云端下载任务文件格式无效')
    }
    return {
      downloadTasks: normalizeDownloadTasksForSync(Array.isArray(parsed.data.downloadTasks) ? parsed.data.downloadTasks : []),
      fromStandalone: true,
      lastModified: typeof parsed.lastModified === 'number' ? parsed.lastModified : 0,
    }
  }
  // 兼容旧版本：下载任务内嵌在 playlists.json 中；同一轮同步刚读过歌单时直接复用，避免重复下载大文件
  const isFreshLegacyCache = !!cachedLegacyDownloadTasks &&
    cachedLegacyDownloadTasks.urlKey === getWebdavUrlKey() &&
    Date.now() - cachedLegacyDownloadTasks.at < 10 * 1000
  if (isFreshLegacyCache) {
    const tasks = cachedLegacyDownloadTasks!.tasks
    if (!tasks) return null
    return {
      downloadTasks: normalizeDownloadTasksForSync(tasks),
      fromStandalone: false,
      lastModified: 0,
    }
  }
  let listsContent = await webdav.downloadFile(getRemoteListsFilePath())
  if (!listsContent) listsContent = await webdav.downloadFile(getRemotePath('lists.json'))
  if (!listsContent) return null
  const parsed = parseJsonSafe(listsContent)
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.downloadTasks)) return null
  return {
    downloadTasks: normalizeDownloadTasksForSync(parsed.downloadTasks),
    fromStandalone: false,
    lastModified: typeof parsed.lastModified === 'number' ? parsed.lastModified : 0,
  }
}

const syncDownloadTasksCore = async(): Promise<{ timestamp: number | null, uploaded: boolean, appliedLocal: boolean }> => {
  let remoteFile: Awaited<ReturnType<typeof readRemoteDownloadTasksFile>>
  try {
    remoteFile = await readRemoteDownloadTasksFile()
  } catch (err: any) {
    throw new Error(`读取云端下载任务失败，已取消同步以避免覆盖云端数据: ${err?.message ?? err}`)
  }
  const localNormalized = await getLocalDownloadTasksForSync()
  const state = getSyncState()
  const merged = normalizeDownloadTasksForSync(
    remoteFile
      ? mergeOrderedEntitiesThreeWay(
        state.downloadTasksBase,
        localNormalized,
        remoteFile.downloadTasks,
        task => task.id,
        task => hashSyncObject(task),
      )
      : localNormalized,
  ).sort((a, b) => b.createdAt - a.createdAt)

  let appliedLocal = false
  if (stableStringifySync(localNormalized) !== stableStringifySync(merged)) {
    const localTasks = await global.lx.worker.dbService.getDownloadList()
    const localTaskMap = new Map(localTasks.map(task => [task.id, task]))
    const nextTasks: LX.Download.ListItem[] = merged.map(task => {
      const localTask = localTaskMap.get(task.id)
      if (localTask && !localTask.isRemoteSynced) return localTask
      return toRemoteSyncedDownloadTask(task)
    })
    await global.lx.worker.dbService.downloadInfoOverwrite(nextTasks)
    sendEvent(WIN_MAIN_RENDERER_EVENT_NAME.download_list_overwrite, nextTasks)
    appliedLocal = true
  }

  const mergedEmpty = !merged.length
  let uploaded = false
  let timestamp: number | null = remoteFile?.lastModified ?? null
  if (!remoteFile) {
    if (!mergedEmpty) {
      timestamp = Date.now()
      await webdav.uploadFile(getRemoteDownloadTasksFilePath(), JSON.stringify({
        version: '3',
        lastModified: timestamp,
        data: { downloadTasks: merged },
      }))
      uploaded = true
    }
  } else if (!remoteFile.fromStandalone || stableStringifySync(merged) !== stableStringifySync(remoteFile.downloadTasks)) {
    timestamp = Date.now()
    await webdav.uploadFile(getRemoteDownloadTasksFilePath(), JSON.stringify({
      version: '3',
      lastModified: timestamp,
      data: { downloadTasks: merged },
    }))
    uploaded = true
  }
  saveSyncState({ downloadTasksBase: merged })
  return { timestamp, uploaded, appliedLocal }
}
const readRemoteSettingsFile = async(): Promise<SettingsSyncFile | null> => {
  let remoteSettingsContent = await webdav.downloadFile(getRemoteSettingsFilePath())
  if (remoteSettingsContent == null) {
    // 兼容旧版桌面端写入的 settings_desktop.json
    remoteSettingsContent = await webdav.downloadFile(getRemoteLegacySettingsFilePath())
  }
  if (!remoteSettingsContent) return null
  const remoteSettingsData = parseJsonSafe(remoteSettingsContent)
  if (!remoteSettingsData || typeof remoteSettingsData !== 'object' || !remoteSettingsData.data || typeof remoteSettingsData.data !== 'object') {
    throw new Error('云端设置文件格式无效')
  }
  return {
    version: typeof remoteSettingsData.version === 'string' ? remoteSettingsData.version : undefined,
    lastModified: typeof remoteSettingsData.lastModified === 'number' ? remoteSettingsData.lastModified : undefined,
    data: remoteSettingsData.data as Partial<LX.AppSetting>,
    syncMeta: remoteSettingsData.syncMeta && typeof remoteSettingsData.syncMeta === 'object' ? remoteSettingsData.syncMeta : undefined,
  }
}

const assertWebdavConfigured = () => {
  if (!global.lx.appSetting['sync.webdav.url']) {
    throw new Error('请先配置 WebDAV 服务器地址')
  }
}

interface UploadBackupOptions {
  categories?: Iterable<SyncDirtyCategory>
  force?: boolean
}

const getSelectedDirtyCategories = (selection: WebDAVSelection): SyncDirtyCategory[] => {
  const categories: SyncDirtyCategory[] = []
  if (selection.lists) categories.push('lists')
  if (selection.downloadTasks) categories.push('downloadTasks')
  if (selection.settings) categories.push('settings', 'userApis')
  if (selection.themes) categories.push('themes')
  if (selection.images) categories.push('images')
  if (selection.cookies) categories.push('cookies')
  return categories
}

const isCategorySelected = (category: SyncDirtyCategory, selection: WebDAVSelection) => {
  return category === 'userApis' ? selection.settings : selection[category]
}

const runSyncCategories = async(
  categories: Set<SyncDirtyCategory>,
  options: { force?: boolean } = {},
): Promise<number | null> => {
  if (!categories.size) return null
  setSyncing(true)
  try {
    let timestamp: number | null = null
    const take = (result: { timestamp: number | null }) => {
      if (result.timestamp != null) timestamp = Math.max(timestamp ?? 0, result.timestamp)
    }
    if (categories.has('userApis')) take(await syncUserApisCore({ force: options.force === true }))
    if (categories.has('settings')) take(await syncSettingsCore())
    if (categories.has('lists')) take(await syncListsCore())
    if (categories.has('downloadTasks')) take(await syncDownloadTasksCore())
    if (categories.has('cookies')) take(await syncCookiesCore())
    if (categories.has('themes')) take(await syncThemesCore())
    if (categories.has('images')) take(await syncImagesCore())
    if (timestamp != null) {
      global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': timestamp })
    }
    return timestamp
  } finally {
    await flushSyncState()
    setSyncing(false)
  }
}

const uploadSelectedBackup = async(options: UploadBackupOptions = {}): Promise<number | null> => {
  if (isSyncing) return null
  const selection = getSelection()
  if (!hasSelection(selection)) return null
  const requestedCategories = options.categories
    ? [...options.categories]
    : getSelectedDirtyCategories(selection)
  const categories = new Set(requestedCategories.filter(category => isCategorySelected(category, selection)))
  if (!categories.size) return null
  const timestamp = await runSyncCategories(categories, { force: options.force })
  return timestamp ?? Date.now()
}

export const manualUploadSelected = async() => {
  assertWebdavConfigured()
  if (!hasSelection(getSelection())) throw new Error('请至少选择一项同步内容')
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  const timestamp = await uploadSelectedBackup({ force: true })
  if (timestamp == null) throw new Error('同步失败')
  return { timestamp }
}

export const manualDownloadSelected = async() => {
  assertWebdavConfigured()
  if (!hasSelection(getSelection())) throw new Error('请至少选择一项同步内容')
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  // 下载按钮同样执行双向合并并写回两端，避免旧的“原样覆盖”语义
  const timestamp = await uploadSelectedBackup({ force: true })
  if (timestamp == null) throw new Error('同步失败')
  return {
    timestamp,
    userApiList: getApiList(),
  }
}

export const manualUploadSettingsAndApis = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  const result = await runSyncCategories(new Set<SyncDirtyCategory>(['userApis', 'settings']), { force: true })
  if (result == null) throw new Error('本地和云端均无可同步的设置数据')
}

export const manualDownloadSettingsAndApis = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  await runSyncCategories(new Set<SyncDirtyCategory>(['userApis', 'settings']))
  return {
    userApiList: getApiList(),
  }
}

const runListsSync = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  const selection = getSelection()
  const categories = new Set<SyncDirtyCategory>(['lists'])
  if (selection.downloadTasks) categories.add('downloadTasks')
  const timestamp = await runSyncCategories(categories)
  if (timestamp == null) throw new Error('本地和云端均无可同步的歌单数据')
  return { timestamp }
}

export const manualUploadLists = runListsSync
export const manualDownloadLists = runListsSync

export const triggerWebDAVSync = async(isManual = false) => {
  if (!global.lx.appSetting['sync.webdav.url']) return
  if (isSyncing) return
  if (isManual) {
    await uploadSelectedBackup({ force: true })
  } else {
    await uploadSelectedBackup({ categories: ['lists'] })
  }
}

const addDirtyCategory = (category: SyncDirtyCategory) => {
  if (!isRealtimeAutoSync()) return false
  const selection = getSelection()
  if (!isCategorySelected(category, selection)) return false
  dirtyCategories.add(category)
  return true
}

const markCategoriesChanged = (categories: SyncDirtyCategory[]) => {
  let changed = false
  for (const category of categories) {
    if (addDirtyCategory(category)) changed = true
  }
  if (changed) scheduleAutoSync()
}

const scheduleAutoSync = () => {
  if (!isRealtimeAutoSync()) {
    dirtyCategories.clear()
    return
  }
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    if (!isRealtimeAutoSync()) {
      dirtyCategories.clear()
      return
    }
    if (isSyncing) {
      scheduleAutoSync()
      return
    }
    const selection = getSelection()
    const categories = [...dirtyCategories].filter(category => isCategorySelected(category, selection))
    dirtyCategories.clear()
    if (!categories.length) return
    void uploadSelectedBackup({ categories }).catch(err => {
      for (const category of categories) dirtyCategories.add(category)
      log.error('[WebDAV Sync] Auto sync failed:', err.stack ?? err.message)
    })
  }, 3000)
}

const markListsChanged = () => {
  markCategoriesChanged(['lists'])
}

export const markDownloadTasksChanged = () => {
  if (!global.lx.appSetting['sync.webdav.syncDownloadTasks']) return
  markCategoriesChanged(['downloadTasks'])
}

const getAutoSyncDayKey = (date = new Date()) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const getAutoSyncWeekKey = (date = new Date()) => {
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dayNum = (target.getDay() + 6) % 7
  target.setDate(target.getDate() - dayNum + 3)
  const firstThursday = new Date(target.getFullYear(), 0, 4)
  const firstDayNum = (firstThursday.getDay() + 6) % 7
  firstThursday.setDate(firstThursday.getDate() - firstDayNum + 3)
  const week = 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * 24 * 3600 * 1000))
  return `${target.getFullYear()}-W${String(week).padStart(2, '0')}`
}

/**
 * 按 LX-X 移动端一致的更新频率执行启动时自动同步（双向合并后写回）
 */
export const triggerScheduledWebDAVSync = async(): Promise<boolean> => {
  if (!isAutoSyncEnabled()) return false
  const frequency = global.lx.appSetting['sync.webdav.autoSyncFrequency'] || 'daily'
  if (!hasSelection(getSelection())) return false

  const now = new Date()
  const dayKey = getAutoSyncDayKey(now)
  const weekKey = getAutoSyncWeekKey(now)
  const shouldSync = frequency === 'realtime' ||
    frequency === 'startup' ||
    (frequency === 'daily' && global.lx.appSetting['sync.webdav.lastAutoSyncDay'] !== dayKey) ||
    (frequency === 'weekly' && global.lx.appSetting['sync.webdav.lastAutoSyncWeek'] !== weekKey)
  if (!shouldSync) return false

  const timestamp = await uploadSelectedBackup()
  if (timestamp == null) return false
  const updates: Partial<LX.AppSetting> = {}
  if (frequency === 'daily') updates['sync.webdav.lastAutoSyncDay'] = dayKey
  if (frequency === 'weekly') updates['sync.webdav.lastAutoSyncWeek'] = weekKey
  if (Object.keys(updates).length) global.lx.event_app.update_config(updates)
  return true
}

let lastPeriodicSyncAt = 0
export const triggerPeriodicWebDAVSync = async(force = false): Promise<boolean> => {
  if (!isAutoSyncEnabled() || !hasSelection(getSelection())) return false
  if (isSyncing) return false
  const now = Date.now()
  if (!force && now - lastPeriodicSyncAt < 10 * 60 * 1000) return false
  lastPeriodicSyncAt = now
  return (await uploadSelectedBackup()) != null
}

const markListsChangedIfLocal = async(isRemote?: boolean) => {
  if (!isRemote) markListsChanged()
}

export const registerWebDAVSync = () => {
  if (isRegistered) return
  isRegistered = true
  setInterval(() => {
    void triggerPeriodicWebDAVSync().catch(err => {
      log.error('[WebDAV Sync] Periodic sync failed:', err.stack ?? err.message)
    })
  }, 10 * 60 * 1000).unref()

  global.lx.event_list.on('list_data_overwrite', async(_listData, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_create', async(_position, _listInfos, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_remove', async(_ids, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_update', async(_lists, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_update_position', async(_position, _ids, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_overwrite', async(_listId, _musicInfos, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_add', async(_id, _musicInfos, _addMusicLocationType, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_move', async(_fromId, _toId, _musicInfos, _addMusicLocationType, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_remove', async(_listId, _ids, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_update', async(_musicInfos, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_clear', async(_ids, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  global.lx.event_list.on('list_music_update_position', async(_listId, _position, _ids, isRemote) => {
    await markListsChangedIfLocal(isRemote)
  })
  ;(global.lx.event_app as any).on('webdav_download_tasks_changed', () => {
    markDownloadTasksChanged()
  })
  ;(global.lx.event_app as any).on('user_apis_changed', () => {
    markCategoriesChanged(['userApis'])
  })
  ;(global.lx.event_app as any).on('themes_changed', () => {
    markCategoriesChanged(['themes', 'images'])
  })
  global.lx.event_app.on('updated_config', (keys: Array<keyof LX.AppSetting>) => {
    if (isApplyingRemoteSync) return
    if (!isRealtimeAutoSync()) return
    const selection = getSelection()
    const changedKeys = (keys || []).filter(key => !String(key).startsWith('sync.webdav.'))
    if (!changedKeys.length) return
    const cookieChanged = changedKeys.some(key => BACKUP_COOKIE_KEYS.includes(String(key)))
    const settingsChanged = changedKeys.some(key => !BACKUP_COOKIE_KEYS.includes(String(key)))
    const categories: SyncDirtyCategory[] = []
    if (selection.cookies && cookieChanged) categories.push('cookies')
    if (selection.settings && settingsChanged) categories.push('settings')
    if (categories.length) markCategoriesChanged(categories)
  })
  global.lx.event_app.on('main_window_close', () => {
    void flushSyncState()
  })

  global.lx.event_app.on('main_window_inited', () => {
    if (!global.lx.appSetting['sync.webdav.url']) return
    void triggerScheduledWebDAVSync().catch(err => {
      log.error('[WebDAV Sync] Scheduled sync failed:', err.stack ?? err.message)
    })
  })
}

export const testConnection = webdav.testConnection
