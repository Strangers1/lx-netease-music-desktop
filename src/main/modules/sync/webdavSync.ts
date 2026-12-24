import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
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
] as const

let downloadTasksChanged = false
let isSyncing = false
let syncTimer: NodeJS.Timeout | null = null
let isRegistered = false
let isApplyingRemoteSync = false
let syncStateCache: WebDAVSyncState | null = null
let syncStateDirty = false
let syncStateWriteTimer: NodeJS.Timeout | null = null
let syncStateWriteChain: Promise<void> = Promise.resolve()
const dirtyCategories = new Set<SyncDirtyCategory>()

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

const getSyncFingerprint = (path: string): SyncFingerprint | null => {
  const entry = getSyncFingerprints()[path]
  if (!entry || entry.remoteUrl !== getWebdavUrlKey()) return null
  return entry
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
const hashBuffer = (value: Buffer) => createHash('sha256').update(value).digest('hex')
const hashSyncFiles = (files: Array<{ name: string, data: Buffer }>, extra?: string) => {
  const hash = createHash('sha256')
  hash.update(extra ?? '')
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    hash.update('\0name\0')
    hash.update(file.name)
    hash.update('\0data\0')
    hash.update(file.data)
  }
  return hash.digest('hex')
}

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
const hashCookiesData = (cookies: Record<string, unknown>) => hashString(JSON.stringify(cookies))

const setDownloadTasksChanged = (changed: boolean) => {
  downloadTasksChanged = changed
}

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

const getRemoteMetaKey = (meta: webdav.WebDAVFileMeta | null): string | null => {
  if (!meta) return null
  if (!meta.exists) return 'missing'
  // 至少需要 ETag 或 Last-Modified，避免仅凭文件大小误判内容未变
  if (!meta.etag && !meta.lastModified) return null
  return [
    meta.etag ? `etag:${meta.etag}` : '',
    meta.lastModified ? `mtime:${meta.lastModified}` : '',
    meta.size != null ? `size:${meta.size}` : '',
  ].filter(Boolean).join('|')
}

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

const mergeDownloadTasks = (
  localTasks: SyncedDownloadTask[],
  remoteTasks?: SyncedDownloadTask[],
) => {
  const taskMap = new Map<string, SyncedDownloadTask>()
  for (const task of normalizeDownloadTasksForSync(remoteTasks ?? [])) taskMap.set(task.id, task)
  for (const task of normalizeDownloadTasksForSync(localTasks)) taskMap.set(task.id, task)
  return [...taskMap.values()].sort((a, b) => b.createdAt - a.createdAt)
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

const applyRemoteDownloadTasks = async(remoteTasks?: SyncedDownloadTask[]) => {
  if (!remoteTasks) return
  const localTasks = await global.lx.worker.dbService.getDownloadList()
  const remoteTaskMap = new Map(normalizeDownloadTasksForSync(remoteTasks).map(task => [task.id, task]))
  const mergedTasks: LX.Download.ListItem[] = []

  for (const localTask of localTasks) {
    const remoteTask = remoteTaskMap.get(localTask.id)
    if (localTask.isRemoteSynced && remoteTask) {
      mergedTasks.push(toRemoteSyncedDownloadTask(remoteTask))
    } else if (!localTask.isRemoteSynced) {
      mergedTasks.push(localTask)
    }
    remoteTaskMap.delete(localTask.id)
  }

  mergedTasks.push(...[...remoteTaskMap.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toRemoteSyncedDownloadTask))

  await global.lx.worker.dbService.downloadInfoOverwrite(mergedTasks)
  sendEvent(WIN_MAIN_RENDERER_EVENT_NAME.download_list_overwrite, mergedTasks)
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
  return normalizeRemoteListsData(parsed)
}

const uploadLists = async(
  path: string,
  listsData: LX.List.ListDataFull,
  remoteExtraData?: Pick<ListsSyncFile, 'playHistory' | 'playStats' | 'downloadTasks'>,
): Promise<number> => {
  const normalizedLists = normalizeUserListOrigin(listsData as unknown as SyncListData) as unknown as LX.List.ListDataFull
  const timestamp = Date.now()
  const selection = getSelection()
  const dataObject: ListsSyncFile = {
    version: '2',
    lastModified: timestamp,
    data: normalizedLists,
    syncMeta: {
      schema: 2,
      updatedAt: timestamp,
    },
  }
  if (selection.downloadTasks) {
    const localDownloadTasks = await getLocalDownloadTasksForSync()
    // 无论本地是否有变更都合并云端下载任务，避免空列表/本地删除覆盖手机端任务
    if (downloadTasksChanged) log.info('[WebDAV Sync] Download tasks changed locally, keep merging with cloud tasks before upload')
    dataObject.downloadTasks = mergeDownloadTasks(localDownloadTasks, remoteExtraData?.downloadTasks)
  } else if (remoteExtraData?.downloadTasks?.length) {
    dataObject.downloadTasks = remoteExtraData.downloadTasks
  }
  // 保留移动端写入的播放统计/历史，避免桌面端上传时丢失
  if (remoteExtraData?.playHistory) dataObject.playHistory = remoteExtraData.playHistory
  if (remoteExtraData?.playStats) dataObject.playStats = remoteExtraData.playStats
  await webdav.uploadFile(path, JSON.stringify(dataObject))
  return timestamp
}

const applyCommonSettingsToLocal = (settings: Record<string, unknown>) => {
  const updates: Record<string, unknown> = {}
  const current = global.lx.appSetting as unknown as Record<string, unknown>
  const localCommon = pickCommonSettings(global.lx.appSetting)
  for (const key of COMMON_SYNC_SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(settings, key)) continue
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

  if (!remoteData || !isSameListData(merged as unknown as SyncListData, remote as unknown as SyncListData)) {
    const timestamp = await uploadLists(getRemoteListsFilePath(), merged, remoteData ?? undefined)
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

  applyCommonSettingsToLocal(merged)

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
  saveSyncState({ settingsBase: merged })
  return { timestamp, uploaded }
}

const uploadUserApis = async(path: string, force = false): Promise<number | null> => {
  const data = normalizeUserApisForSync(await getApiDataForSync())
  if (!data.list.length && !Object.keys(data.scripts ?? {}).length) {
    log.info('[WebDAV Sync] Local user APIs are empty, skip uploading user_apis.json to avoid overwriting cloud data')
    return null
  }
  const contentHash = hashUserApisData(data)
  const previous = getSyncFingerprint(path)
  if (!force && previous?.hash === contentHash) {
    log.info('[WebDAV Sync] user_apis.json unchanged, skip uploading')
    return null
  }
  const timestamp = Date.now()
  await webdav.uploadFile(path, JSON.stringify({
    version: '2',
    lastModified: timestamp,
    data,
  }))
  saveSyncFingerprint(path, { hash: contentHash, updatedAt: timestamp })
  return timestamp
}

const uploadCookies = async(force = false): Promise<number | null> => {
  const remotePath = getRemoteCookiesFilePath()
  const cookies = getLocalCookiesForSync()
  if (!Object.keys(cookies).length) {
    log.info('[WebDAV Sync] Local cookies are empty, skip uploading cookies.json to avoid overwriting cloud cookies')
    return null
  }
  const contentHash = hashCookiesData(cookies)
  const previous = getSyncFingerprint(remotePath)
  if (!force && previous?.hash === contentHash) {
    log.info('[WebDAV Sync] cookies.json unchanged, skip uploading')
    return null
  }
  const timestamp = Date.now()
  await webdav.uploadFile(remotePath, JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {
      cookies,
    },
  }))
  saveSyncFingerprint(remotePath, { hash: contentHash, updatedAt: timestamp })
  return timestamp
}

const readDirectoryFiles = async(dirPath: string, prefix: string) => {
  let names: string[]
  try {
    names = await readdir(dirPath)
  } catch {
    return []
  }
  const files: Array<{ name: string, data: Buffer }> = []
  for (const name of names) {
    const fullPath = join(dirPath, name)
    const fileStat = await stat(fullPath).catch(() => null)
    if (!fileStat?.isFile()) continue
    files.push({ name: `${prefix}/${name}`, data: await readFile(fullPath) })
  }
  return files
}

const isSafeZipPath = (entryPath: string) => {
  const segments = entryPath.replace(/\\/g, '/').split('/').filter(Boolean)
  return segments.length > 0 && !segments.some(segment => segment === '.' || segment === '..' || segment.includes(':'))
}

// 与移动端 zipUtils.ts 的 parseZip 兼容：必须使用 STORE（method 0）且关闭数据描述符（flags bit 3），
// 让本地文件头中直接写入 CRC 和文件大小，否则移动端只能看到空文件或找不到 themes.json / manifest.json。
const generateMobileCompatibleZip = async(zip: JSZip): Promise<Buffer> => {
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'STORE',
    streamFiles: false,
  })
}

// 校验压缩包是否能被移动端自定义 parseZip 解析（仅支持 STORE=0 且不能使用数据描述符）
const isMobileCompatibleZip = (buffer: Buffer, metadataName: string): boolean => {
  let pos = 0
  let foundMetadata = false
  let entryCount = 0
  while (pos + 30 <= buffer.length) {
    const signature = buffer.readUInt32LE(pos)
    // 本地文件头结束后是中央目录（0x02014b50）与 EOCD（0x06054b50），都表示本地条目已遍历完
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

const loadZipForMerge = async(content: Buffer | null, path: string): Promise<JSZip | null> => {
  if (!content) return null
  if (!content.length) {
    log.warn(`[WebDAV Sync] Cloud zip ${path} is empty, ignore it when merging`)
    return null
  }
  try {
    return await JSZip.loadAsync(content)
  } catch (err: any) {
    log.warn(`[WebDAV Sync] Cloud zip ${path} is invalid, ignore it when merging: ${err?.message ?? err}`)
    return null
  }
}

const getZipDirectoryFiles = async(zip: JSZip | null, prefixes: string[]) => {
  const files = new Map<string, Buffer>()
  if (!zip) return files
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    const normalizedName = entry.name.replace(/\\/g, '/')
    if (!prefixes.some(prefix => normalizedName.startsWith(prefix))) continue
    if (!isSafeZipPath(normalizedName)) continue
    files.set(normalizedName, await entry.async('nodebuffer') as Buffer)
  }
  return files
}

const saveZipFingerprint = (path: string, localHash: string, remoteKey: string | null, contentHash?: string) => {
  saveSyncFingerprint(path, {
    localHash,
    ...(remoteKey ? { remoteKey } : {}),
    ...(contentHash ? { hash: contentHash } : {}),
  })
}

const uploadThemesZip = async(force = false): Promise<number | null> => {
  const remotePath = getRemoteThemesFilePath()
  const localThemes = getAllThemes().userThemes ?? []
  const localFontFiles = await readDirectoryFiles(join(global.lxDataPath, 'fonts'), 'fonts')
  const localHash = hashSyncFiles(localFontFiles, JSON.stringify(localThemes))
  const previous = getSyncFingerprint(remotePath)

  let remoteKey: string | null = null
  if (!force) {
    remoteKey = getRemoteMetaKey(await webdav.getFileMeta(remotePath))
    if (previous?.localHash === localHash && remoteKey && previous.remoteKey === remoteKey) {
      log.info('[WebDAV Sync] themes.zip unchanged, skip sync')
      return null
    }
  }

  const timestamp = Date.now()
  const remoteContent = await webdav.downloadFileBuffer(remotePath)
  const remoteContentHash = remoteContent ? hashBuffer(remoteContent) : undefined
  const remoteCompatible = remoteContent ? isMobileCompatibleZip(remoteContent, 'themes.json') : false
  if (!force && previous?.localHash === localHash && remoteContentHash && previous.hash === remoteContentHash) {
    log.info('[WebDAV Sync] themes.zip content unchanged, skip merge and upload')
    saveZipFingerprint(remotePath, localHash, remoteKey ?? previous.remoteKey ?? null, remoteContentHash)
    return null
  }

  if (!localThemes.length && !localFontFiles.length) {
    if (!remoteContent || remoteCompatible) {
      log.info('[WebDAV Sync] Local themes/fonts are empty, skip uploading themes.zip to avoid overwriting cloud themes')
      saveZipFingerprint(remotePath, localHash, remoteKey, remoteContentHash)
      return null
    }
    log.warn('[WebDAV Sync] Cloud themes.zip is not compatible with mobile parseZip, re-encode it in STORE format')
  }

  const remoteZip = await loadZipForMerge(remoteContent, remotePath)
  const remoteThemeMap = new Map<string, LX.Theme>()
  if (remoteZip) {
    const metadata = remoteZip.file('themes.json') as { async: (type: 'string') => Promise<string | Buffer> } | null
    if (metadata) {
      const parsed = parseJsonSafe(await metadata.async('string') as string)
      const remoteThemesData = parsed?.data?.themesData ?? parsed?.data
      if (Array.isArray(remoteThemesData)) {
        for (const [index, theme] of (remoteThemesData as LX.Theme[]).entries()) {
          if (!theme || typeof theme !== 'object') continue
          const key = String((theme as any).id ?? (theme as any).name ?? `remote-${index}`)
          remoteThemeMap.set(key, theme)
        }
      }
    }
  }

  const localThemeMap = new Map<string, LX.Theme>()
  for (const [index, theme] of localThemes.entries()) {
    if (!theme || typeof theme !== 'object') continue
    const key = String((theme as any).id ?? (theme as any).name ?? `local-${index}`)
    localThemeMap.set(key, theme)
  }
  const themeMap = new Map(remoteThemeMap)
  for (const [key, theme] of localThemeMap) themeMap.set(key, theme)

  const remoteFontMap = await getZipDirectoryFiles(remoteZip, ['fonts/'])
  const fontMap = new Map(remoteFontMap)
  for (const file of localFontFiles) fontMap.set(file.name, file.data)

  let uploadReason = !remoteContent ? 'cloud file missing' : !remoteCompatible ? 'cloud zip incompatible' : !remoteZip ? 'cloud zip invalid' : ''
  if (!uploadReason) {
    for (const [key, theme] of localThemeMap) {
      if (!isSameValue(remoteThemeMap.get(key), theme)) {
        uploadReason = `theme ${key} changed`
        break
      }
    }
  }
  if (!uploadReason) {
    for (const file of localFontFiles) {
      const remoteData = remoteFontMap.get(file.name)
      if (!remoteData || Buffer.compare(remoteData, file.data) !== 0) {
        uploadReason = `font ${file.name} changed`
        break
      }
    }
  }
  if (!uploadReason) {
    log.info('[WebDAV Sync] themes.zip already contains latest local themes/fonts, skip uploading')
    saveZipFingerprint(remotePath, localHash, remoteKey, remoteContentHash)
    return null
  }
  log.info(`[WebDAV Sync] Uploading themes.zip (${uploadReason})`)

  const zip = new JSZip()
  zip.file('themes.json', JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {
      themesData: [...themeMap.values()],
    },
  }), { createFolders: false })
  for (const [name, data] of fontMap) zip.file(name, data, { createFolders: false })
  const buffer = await generateMobileCompatibleZip(zip)
  await webdav.uploadFile(remotePath, buffer, 'application/zip')
  saveZipFingerprint(remotePath, localHash, getRemoteMetaKey(await webdav.getFileMeta(remotePath)), hashBuffer(buffer))
  return timestamp
}

const uploadImagesZip = async(force = false): Promise<number | null> => {
  const remotePath = getRemoteImagesFilePath()
  const localImageFiles = [
    ...await readDirectoryFiles(join(global.lxDataPath, 'theme_images'), 'theme_images'),
    ...await readDirectoryFiles(join(global.lxDataPath, 'backgrounds'), 'backgrounds'),
  ]
  const localHash = hashSyncFiles(localImageFiles)
  const previous = getSyncFingerprint(remotePath)

  let remoteKey: string | null = null
  if (!force) {
    remoteKey = getRemoteMetaKey(await webdav.getFileMeta(remotePath))
    if (previous?.localHash === localHash && remoteKey && previous.remoteKey === remoteKey) {
      log.info('[WebDAV Sync] images.zip unchanged, skip sync')
      return null
    }
  }

  const timestamp = Date.now()
  const remoteContent = await webdav.downloadFileBuffer(remotePath)
  const remoteContentHash = remoteContent ? hashBuffer(remoteContent) : undefined
  const remoteCompatible = remoteContent ? isMobileCompatibleZip(remoteContent, 'manifest.json') : false
  if (!force && previous?.localHash === localHash && remoteContentHash && previous.hash === remoteContentHash) {
    log.info('[WebDAV Sync] images.zip content unchanged, skip merge and upload')
    saveZipFingerprint(remotePath, localHash, remoteKey ?? previous.remoteKey ?? null, remoteContentHash)
    return null
  }

  if (!localImageFiles.length) {
    if (!remoteContent || remoteCompatible) {
      log.info('[WebDAV Sync] Local theme images/backgrounds are empty, skip uploading images.zip to avoid overwriting cloud images')
      saveZipFingerprint(remotePath, localHash, remoteKey, remoteContentHash)
      return null
    }
    log.warn('[WebDAV Sync] Cloud images.zip is not compatible with mobile parseZip, re-encode it in STORE format')
  }

  const remoteZip = await loadZipForMerge(remoteContent, remotePath)
  const remoteImageMap = await getZipDirectoryFiles(remoteZip, ['theme_images/', 'backgrounds/'])
  const imageMap = new Map(remoteImageMap)
  for (const file of localImageFiles) imageMap.set(file.name, file.data)

  let needsUpload = !remoteContent || !remoteCompatible || !remoteZip
  if (!needsUpload) {
    for (const file of localImageFiles) {
      const remoteData = remoteImageMap.get(file.name)
      if (!remoteData || Buffer.compare(remoteData, file.data) !== 0) {
        needsUpload = true
        break
      }
    }
  }
  if (!needsUpload) {
    log.info('[WebDAV Sync] images.zip already contains latest local images/backgrounds, skip uploading')
    saveZipFingerprint(remotePath, localHash, remoteKey, remoteContentHash)
    return null
  }

  const zip = new JSZip()
  zip.file('manifest.json', JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {},
  }), { createFolders: false })
  for (const [name, data] of imageMap) zip.file(name, data, { createFolders: false })
  const buffer = await generateMobileCompatibleZip(zip)
  await webdav.uploadFile(remotePath, buffer, 'application/zip')
  saveZipFingerprint(remotePath, localHash, getRemoteMetaKey(await webdav.getFileMeta(remotePath)), hashBuffer(buffer))
  return timestamp
}

const extractZipDirectory = async(zip: JSZip, zipPrefix: string, localDir: string) => {
  let count = 0
  for (const file of Object.values(zip.files)) {
    if (file.dir || !file.name.startsWith(zipPrefix)) continue
    const relativePath = file.name.replace(/\\/g, '/').slice(zipPrefix.length).replace(/^\/+/, '')
    if (!relativePath || !isSafeZipPath(relativePath)) continue
    const targetPath = join(localDir, ...relativePath.split('/'))
    await mkdir(join(targetPath, '..'), { recursive: true })
    await writeFile(targetPath, await file.async('nodebuffer') as Buffer)
    count++
  }
  return count
}

const applyRemoteThemesZip = async() => {
  const content = await webdav.downloadFileBuffer(getRemoteThemesFilePath())
  if (!content) {
    log.info('[WebDAV Sync] Cloud themes.zip not found, skip themes restore')
    return
  }
  if (!content.length) throw new Error('云端 themes.zip 为空，已取消恢复以避免破坏本地主题')
  const zip = await JSZip.loadAsync(content)
  const metadata = zip.file('themes.json') as { async: (type: 'string') => Promise<string | Buffer> } | null
  if (!metadata) throw new Error('themes.zip 缺少 themes.json')
  const parsed = parseJsonSafe(await metadata.async('string') as string)
  const themesData = parsed?.data?.themesData ?? parsed?.data
  if (!Array.isArray(themesData)) throw new Error('themes.zip 中的主题数据格式无效')
  const fontCount = await extractZipDirectory(zip, 'fonts/', join(global.lxDataPath, 'fonts'))
  setAllThemes(themesData as LX.Theme[])
  global.lx.event_app.theme_change()
  log.info(`[WebDAV Sync] Restored ${themesData.length} themes and ${fontCount} font files`)
}

const applyRemoteImagesZip = async() => {
  const content = await webdav.downloadFileBuffer(getRemoteImagesFilePath())
  if (!content) {
    log.info('[WebDAV Sync] Cloud images.zip not found, skip images restore')
    return
  }
  if (!content.length) throw new Error('云端 images.zip 为空，已取消恢复以避免破坏本地图片')
  const zip = await JSZip.loadAsync(content)
  if (!zip.file('manifest.json')) throw new Error('images.zip 缺少 manifest.json')
  const themeImageCount = await extractZipDirectory(zip, 'theme_images/', join(global.lxDataPath, 'theme_images'))
  const backgroundCount = await extractZipDirectory(zip, 'backgrounds/', join(global.lxDataPath, 'backgrounds'))
  log.info(`[WebDAV Sync] Restored ${themeImageCount + backgroundCount} theme image files`)
}

const uploadDownloadTasksFile = async(): Promise<number | null> => {
  const timestamp = Date.now()
  const remoteContent = await webdav.downloadFile(getRemoteDownloadTasksFilePath())
  const remoteData = parseJsonSafe(remoteContent)
  const remoteTasks = Array.isArray(remoteData?.data?.downloadTasks)
    ? remoteData.data.downloadTasks
    : Array.isArray(remoteData?.downloadTasks)
      ? remoteData.downloadTasks
      : Array.isArray(remoteData?.data)
        ? remoteData.data
        : undefined
  const localTasks = await getLocalDownloadTasksForSync()
  const merged = mergeDownloadTasks(localTasks, remoteTasks)
  if (!merged.length) {
    log.info('[WebDAV Sync] Local and cloud download tasks are both empty, skip uploading download-tasks.json')
    return null
  }
  await webdav.uploadFile(getRemoteDownloadTasksFilePath(), JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {
      downloadTasks: merged,
    },
  }))
  return timestamp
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

const applyRemoteUserApis = async() => {
  const remotePath = getRemoteUserApisFilePath()
  const remoteUserApisContent = await webdav.downloadFile(remotePath)
  if (!remoteUserApisContent) return
  const remoteApisData = parseJsonSafe(remoteUserApisContent) as { data?: UserApisSyncData } | null
  const data = remoteApisData?.data
  if (!data || !Array.isArray(data.list) || !data.list.length) {
    log.info('[WebDAV Sync] Cloud user_apis.json is empty or invalid, skip restoring to avoid clearing local user APIs')
    return
  }
  const normalized = normalizeUserApisForSync({
    list: data.list,
    scripts: data.scripts && typeof data.scripts === 'object' ? data.scripts : {},
  })
  overwriteApiDataForSync(normalized)
  saveSyncFingerprint(remotePath, { hash: hashUserApisData(normalized), updatedAt: Date.now() })
}

const applyRemoteCookies = async() => {
  const remotePath = getRemoteCookiesFilePath()
  const remoteCookiesContent = await webdav.downloadFile(remotePath)
  if (!remoteCookiesContent) return
  const remoteCookiesData = parseJsonSafe(remoteCookiesContent)
  const cookies = remoteCookiesData?.data?.cookies ?? remoteCookiesData?.data ?? null
  if (!cookies || typeof cookies != 'object') return
  const updates: Record<string, unknown> = {}
  const syncedCookies: Record<string, string> = {}
  for (const key of BACKUP_COOKIE_KEYS) {
    if (typeof cookies[key] == 'string' && cookies[key].trim()) {
      updates[key] = cookies[key]
      syncedCookies[key] = cookies[key]
    }
  }
  if (Object.keys(updates).length) {
    isApplyingRemoteSync = true
    try {
      global.lx.event_app.update_config(updates as Partial<LX.AppSetting>)
    } finally {
      isApplyingRemoteSync = false
    }
    saveSyncFingerprint(remotePath, { hash: hashCookiesData(syncedCookies), updatedAt: Date.now() })
  }
}

const getRemoteDownloadTasks = async(fallbackData?: ListsSyncFile | null) => {
  const downloadTasks = fallbackData?.downloadTasks
  if (Array.isArray(downloadTasks)) return downloadTasks
  const remoteContent = await webdav.downloadFile(getRemoteDownloadTasksFilePath())
  if (!remoteContent) return undefined
  const remoteData = parseJsonSafe(remoteContent)
  if (Array.isArray(remoteData?.data?.downloadTasks)) return remoteData.data.downloadTasks
  if (Array.isArray(remoteData?.downloadTasks)) return remoteData.downloadTasks
  if (Array.isArray(remoteData?.data)) return remoteData.data
  return undefined
}

export const manualUploadSettingsAndApis = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  setSyncing(true)
  try {
    await syncSettingsCore()
    await uploadUserApis(getRemoteUserApisFilePath(), true)
  } finally {
    await flushSyncState()
    setSyncing(false)
  }
}

export const manualDownloadSettingsAndApis = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  setSyncing(true)
  try {
    await syncSettingsCore()
    await applyRemoteUserApis()
  } finally {
    await flushSyncState()
    setSyncing(false)
  }
  return {
    userApiList: getApiList(),
  }
}

export const manualUploadLists = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  setSyncing(true)
  try {
    const result = await syncListsCore()
    if (result.timestamp == null) throw new Error('本地和云端均无可同步的歌单数据')
    setDownloadTasksChanged(false)
    return { timestamp: result.timestamp }
  } finally {
    await flushSyncState()
    setSyncing(false)
  }
}

export const manualDownloadLists = async() => {
  assertWebdavConfigured()
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  setSyncing(true)
  try {
    const result = await syncListsCore()
    if (result.timestamp != null) {
      const remoteData = result.remoteData
      if (remoteData?.downloadTasks) await applyRemoteDownloadTasks(remoteData.downloadTasks)
      global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': result.timestamp })
    }
    setDownloadTasksChanged(false)
    return { timestamp: result.timestamp }
  } finally {
    await flushSyncState()
    setSyncing(false)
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

const uploadSelectedBackup = async(options: UploadBackupOptions = {}): Promise<number | null> => {
  if (isSyncing) return null
  const selection = getSelection()
  if (!hasSelection(selection)) return null
  const requestedCategories = options.categories
    ? [...options.categories]
    : getSelectedDirtyCategories(selection)
  const categories = new Set(requestedCategories.filter(category => isCategorySelected(category, selection)))
  if (!categories.size) return null
  // 歌单文件内嵌 downloadTasks，下载任务变化时一并同步歌单以保持手机端读取一致
  if (categories.has('downloadTasks') && selection.lists) categories.add('lists')

  setSyncing(true)
  try {
    const force = options.force === true
    let timestamp = 0
    if (categories.has('lists')) {
      const result = await syncListsCore()
      if (result.timestamp != null) timestamp = Math.max(timestamp, result.timestamp)
    }
    if (categories.has('settings')) {
      const result = await syncSettingsCore()
      if (result.timestamp != null) timestamp = Math.max(timestamp, result.timestamp)
    }
    if (categories.has('userApis')) {
      const apiTimestamp = await uploadUserApis(getRemoteUserApisFilePath(), force)
      if (apiTimestamp != null) timestamp = Math.max(timestamp, apiTimestamp)
    }
    if (categories.has('downloadTasks')) {
      const taskTimestamp = await uploadDownloadTasksFile()
      if (taskTimestamp != null) timestamp = Math.max(timestamp, taskTimestamp)
    }
    if (categories.has('cookies')) {
      const cookieTimestamp = await uploadCookies(force)
      if (cookieTimestamp != null) timestamp = Math.max(timestamp, cookieTimestamp)
    }
    if (categories.has('themes')) {
      const themeTimestamp = await uploadThemesZip(force)
      if (themeTimestamp != null) timestamp = Math.max(timestamp, themeTimestamp)
    }
    if (categories.has('images')) {
      const imageTimestamp = await uploadImagesZip(force)
      if (imageTimestamp != null) timestamp = Math.max(timestamp, imageTimestamp)
    }
    if (!timestamp) timestamp = Date.now()
    global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': timestamp })
    if (categories.has('downloadTasks') || categories.has('lists')) setDownloadTasksChanged(false)
    return timestamp
  } finally {
    await flushSyncState()
    setSyncing(false)
  }
}

export const manualUploadSelected = async() => {
  assertWebdavConfigured()
  if (!hasSelection(getSelection())) throw new Error('请至少选择一项同步内容')
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  const timestamp = await uploadSelectedBackup({ force: true })
  if (timestamp == null) throw new Error('上传失败')
  return { timestamp }
}

const downloadSelectedBackup = async(selection: WebDAVSelection) => {
  let lastTimestamp = Date.now()
  let remoteLists: ListsSyncFile | null = null

  if (selection.lists) {
    const result = await syncListsCore()
    if (result.timestamp != null) lastTimestamp = Math.max(lastTimestamp, result.timestamp)
    if (result.timestamp == null) throw new Error('云端未找到歌单文件')
    remoteLists = result.remoteData
  }

  if (selection.downloadTasks) {
    const remoteTasks = await getRemoteDownloadTasks(remoteLists)
    if (remoteTasks?.length) {
      await applyRemoteDownloadTasks(remoteTasks)
      setDownloadTasksChanged(false)
    }
  }

  if (selection.settings) {
    const result = await syncSettingsCore()
    if (result.timestamp != null) lastTimestamp = Math.max(lastTimestamp, result.timestamp)
    await applyRemoteUserApis()
  }

  if (selection.cookies) await applyRemoteCookies()
  if (selection.themes) await applyRemoteThemesZip()
  if (selection.images) await applyRemoteImagesZip()

  global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': lastTimestamp })
}

export const manualDownloadSelected = async() => {
  assertWebdavConfigured()
  const selection = getSelection()
  if (!hasSelection(selection)) throw new Error('请至少选择一项同步内容')
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  setSyncing(true)
  try {
    await downloadSelectedBackup(selection)
  } finally {
    await flushSyncState()
    setSyncing(false)
  }
  return {
    userApiList: getApiList(),
  }
}

export const triggerWebDAVSync = async(isManual = false) => {
  if (isSyncing) return
  if (!global.lx.appSetting['sync.webdav.url']) return
  if (!isManual && !isAutoSyncEnabled()) return
  if (!isManual && !global.lx.appSetting['sync.webdav.syncLists']) return

  setSyncing(true)
  try {
    const result = await syncListsCore()
    if (result.timestamp != null) {
      const remoteData = result.remoteData
      if (remoteData?.downloadTasks) await applyRemoteDownloadTasks(remoteData.downloadTasks)
      global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': result.timestamp })
    } else if (isManual) {
      log.info('[WebDAV Sync] Local and cloud lists are both empty, skip sync')
    }
    setDownloadTasksChanged(false)
  } catch (err: any) {
    log.error('[WebDAV Sync] Sync failed:', err.stack ?? err.message)
    throw err
  } finally {
    await flushSyncState()
    setSyncing(false)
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
  setDownloadTasksChanged(true)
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
 * 按 LX-X 移动端一致的更新频率执行启动时自动同步（双向合并后写回）：
 * - startup: 每次启动同步
 * - daily: 每天首次启动同步
 * - weekly: 每周首次启动同步
 * - realtime: 启动时同步一次以拉取另一端离线期间的修改，之后由本地数据变更 3 秒防抖触发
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

const markListsChangedIfLocal = async(isRemote?: boolean) => {
  if (!isRemote) markListsChanged()
}

export const registerWebDAVSync = () => {
  if (isRegistered) return
  isRegistered = true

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
