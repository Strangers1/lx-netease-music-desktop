import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { DOWNLOAD_STATUS, LIST_IDS } from '@common/constants'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'
import { dateFormat } from '@common/utils/common'
import { getApiDataForSync, getApiList, overwriteApiDataForSync } from '@main/modules/userApi'
import { removeSelectModeListener, sendCloseSelectMode, sendEvent, sendSelectMode } from '@main/modules/winMain'
import { getAllThemes, setAllThemes } from '@main/utils'
import log from './log'
import * as webdav from './webdav'

interface ListsSyncFile {
  version?: string
  lastModified: number
  data: LX.List.ListDataFull
  playStats?: any[]
  playHistory?: any[]
  downloadTasks?: SyncedDownloadTask[]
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
  playStats: boolean
  downloadTasks: boolean
  settings: boolean
  themes: boolean
  images: boolean
  cookies: boolean
}

const BACKUP_COOKIE_KEYS: string[] = [
  'common.wy_cookie',
  'common.wy_serpapi_key',
  'common.tx_cookie',
  'common.tx_cookie_source',
  'common.kg_cookie',
  'common.xiaomi_cookie',
  'common.xiaomi_service_token',
]
const BACKUP_WEBDAV_KEYS: string[] = [
  'sync.webdav.url',
  'sync.webdav.username',
  'sync.webdav.password',
  'sync.webdav.path',
]

let listsChanged = false
let downloadTasksChanged = false
let isSyncing = false
let syncTimer: NodeJS.Timeout | null = null
let isRegistered = false

const setListsChanged = (changed: boolean) => {
  listsChanged = changed
}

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

const getSelection = (): WebDAVSelection => ({
  lists: !!global.lx.appSetting['sync.webdav.syncLists'],
  playStats: !!global.lx.appSetting['sync.webdav.syncPlayStats'],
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
  lastModified: remoteData.lastModified ?? 0,
  data: {
    defaultList: remoteData.data?.defaultList ?? [],
    loveList: remoteData.data?.loveList ?? [],
    userList: remoteData.data?.userList ?? [],
    tempList: remoteData.data?.tempList ?? [],
  },
  playStats: Array.isArray(remoteData.playStats) ? remoteData.playStats : undefined,
  playHistory: Array.isArray(remoteData.playHistory) ? remoteData.playHistory : undefined,
  downloadTasks: Array.isArray(remoteData.downloadTasks) ? normalizeDownloadTasksForSync(remoteData.downloadTasks) : undefined,
})

const filterSensitiveSettingsForSync = (settings: Partial<LX.AppSetting>) => {
  const excludedKeys = new Set<string>([...BACKUP_COOKIE_KEYS, ...BACKUP_WEBDAV_KEYS, 'common.yt_cookie'])
  const nextSettings: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(settings)) {
    if (!excludedKeys.has(key)) nextSettings[key] = value
  }
  return nextSettings as unknown as Partial<LX.AppSetting>
}

const getLocalCookiesForSync = () => {
  const cookies: Record<string, unknown> = {}
  const settings = global.lx.appSetting as unknown as Record<string, unknown>
  for (const key of BACKUP_COOKIE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) cookies[key] = settings[key]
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
  const userListInfos = await global.lx.worker.dbService.getAllUserList()
  const userList: LX.List.UserListInfoFull[] = []
  for await (const list of userListInfos) {
    userList.push({
      id: list.id,
      name: list.name,
      source: list.source,
      sourceListId: list.sourceListId,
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

const hasListData = (listData: LX.List.ListDataFull) => {
  return !!(listData.defaultList.length || listData.loveList.length || listData.userList.length || listData.tempList.length)
}

const createUserListDataObj = (listData: LX.List.ListDataFull) => {
  const userListDataObj = new Map<string, LX.List.UserListInfoFull>()
  for (const list of listData.userList) userListDataObj.set(list.id, list)
  return userListDataObj
}

const mergeMusicList = (
  sourceList: LX.Music.MusicInfo[],
  targetList: LX.Music.MusicInfo[],
  addMusicLocationType: LX.AddMusicLocationType,
): LX.Music.MusicInfo[] => {
  const map = new Map<string | number, LX.Music.MusicInfo>()
  const ids: Array<string | number> = []
  const newList = addMusicLocationType == 'top'
    ? [...targetList, ...sourceList]
    : [...sourceList, ...targetList]

  if (addMusicLocationType == 'top') {
    for (let i = newList.length - 1; i > -1; i--) {
      const item = newList[i]
      if (map.has(item.id)) continue
      ids.unshift(item.id)
      map.set(item.id, item)
    }
  } else {
    for (const item of newList) {
      if (map.has(item.id)) continue
      ids.push(item.id)
      map.set(item.id, item)
    }
  }
  return ids.map(id => map.get(id)) as LX.Music.MusicInfo[]
}

const mergeList = (sourceListData: LX.List.ListDataFull, targetListData: LX.List.ListDataFull): LX.List.ListDataFull => {
  const addMusicLocationType = global.lx.appSetting['list.addMusicLocationType']
  const newListData: LX.List.ListDataFull = {
    defaultList: mergeMusicList(sourceListData.defaultList, targetListData.defaultList, addMusicLocationType),
    loveList: mergeMusicList(sourceListData.loveList, targetListData.loveList, addMusicLocationType),
    tempList: mergeMusicList(sourceListData.tempList, targetListData.tempList, addMusicLocationType),
    userList: [...sourceListData.userList],
  }
  const userListDataObj = createUserListDataObj(sourceListData)

  targetListData.userList.forEach((list, index) => {
    const targetUpdateTime = list?.locationUpdateTime ?? 0
    const sourceList = userListDataObj.get(list.id)
    if (sourceList) {
      sourceList.list = mergeMusicList(sourceList.list, list.list, addMusicLocationType)
      const sourceUpdateTime = sourceList?.locationUpdateTime ?? 0
      if (targetUpdateTime >= sourceUpdateTime) return
      const [newList] = newListData.userList.splice(newListData.userList.findIndex(l => l.id == list.id), 1)
      newList.locationUpdateTime = targetUpdateTime
      newListData.userList.splice(index, 0, newList)
    } else {
      if (targetUpdateTime) newListData.userList.splice(index, 0, list)
      else newListData.userList.push(list)
    }
  })

  return newListData
}

const overwriteList = (sourceListData: LX.List.ListDataFull, targetListData: LX.List.ListDataFull): LX.List.ListDataFull => {
  const newListData: LX.List.ListDataFull = {
    defaultList: sourceListData.defaultList,
    loveList: sourceListData.loveList,
    tempList: sourceListData.tempList,
    userList: [...sourceListData.userList],
  }
  const userListDataObj = createUserListDataObj(sourceListData)

  targetListData.userList.forEach((list, index) => {
    if (userListDataObj.has(list.id)) return
    if (list?.locationUpdateTime) newListData.userList.splice(index, 0, list)
    else newListData.userList.push(list)
  })

  return newListData
}

const selectSyncMode = async() => {
  return new Promise<LX.Sync.List.SyncMode>((resolve, reject) => {
    sendSelectMode('WebDAV', 'list', (mode) => {
      removeSelectModeListener()
      if (mode == null || mode == 'cancel') {
        reject(new Error('cancel'))
        return
      }
      resolve(mode)
    })
  })
}

const resolveListDataByMode = (mode: LX.Sync.List.SyncMode, localData: LX.List.ListDataFull, remoteData: LX.List.ListDataFull) => {
  switch (mode) {
    case 'merge_local_remote':
      return mergeList(localData, remoteData)
    case 'merge_remote_local':
      return mergeList(remoteData, localData)
    case 'overwrite_local_remote':
      return overwriteList(localData, remoteData)
    case 'overwrite_remote_local':
      return overwriteList(remoteData, localData)
    case 'overwrite_local_remote_full':
      return localData
    case 'overwrite_remote_local_full':
      return remoteData
    default:
      throw new Error('cancel')
  }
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

const uploadLists = async(path: string, listsData: LX.List.ListDataFull, remoteExtraData?: Pick<ListsSyncFile, 'playHistory' | 'playStats' | 'downloadTasks'>) => {
  const timestamp = Date.now()
  const selection = getSelection()
  const dataObject: ListsSyncFile = {
    version: '2',
    lastModified: timestamp,
    data: listsData,
  }
  if (selection.downloadTasks) {
    const localDownloadTasks = await getLocalDownloadTasksForSync()
    const remoteDownloadTasks = downloadTasksChanged ? undefined : remoteExtraData?.downloadTasks
    dataObject.downloadTasks = mergeDownloadTasks(localDownloadTasks, remoteDownloadTasks)
  }
  // 保留移动端写入的播放统计/历史，避免桌面端上传时丢失
  if (remoteExtraData?.playHistory) dataObject.playHistory = remoteExtraData.playHistory
  if (remoteExtraData?.playStats) dataObject.playStats = remoteExtraData.playStats
  await webdav.uploadFile(path, JSON.stringify(dataObject))
  return timestamp
}

const uploadSettings = async(path: string) => {
  const timestamp = Date.now()
  await webdav.uploadFile(path, JSON.stringify({
    version: '2',
    lastModified: timestamp,
    data: filterSensitiveSettingsForSync(global.lx.appSetting),
  }))
  return timestamp
}

const uploadUserApis = async(path: string) => {
  const timestamp = Date.now()
  await webdav.uploadFile(path, JSON.stringify({
    version: '2',
    lastModified: timestamp,
    data: await getApiDataForSync(),
  }))
  return timestamp
}

const uploadCookies = async() => {
  const timestamp = Date.now()
  await webdav.uploadFile(getRemoteCookiesFilePath(), JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {
      cookies: getLocalCookiesForSync(),
    },
  }))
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

const uploadThemesZip = async() => {
  const timestamp = Date.now()
  const zip = new JSZip()
  zip.file('themes.json', JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {
      themesData: getAllThemes().userThemes,
    },
  }))
  const fontFiles = await readDirectoryFiles(join(global.lxDataPath, 'fonts'), 'fonts')
  for (const file of fontFiles) zip.file(file.name, file.data)
  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
  await webdav.uploadFile(getRemoteThemesFilePath(), buffer, 'application/zip')
  return timestamp
}

const uploadImagesZip = async() => {
  const timestamp = Date.now()
  const zip = new JSZip()
  zip.file('manifest.json', JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {},
  }))
  const imageFiles = [
    ...await readDirectoryFiles(join(global.lxDataPath, 'theme_images'), 'theme_images'),
    ...await readDirectoryFiles(join(global.lxDataPath, 'backgrounds'), 'backgrounds'),
  ]
  for (const file of imageFiles) zip.file(file.name, file.data)
  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
  await webdav.uploadFile(getRemoteImagesFilePath(), buffer, 'application/zip')
  return timestamp
}

const isSafeZipPath = (entryPath: string) => {
  const segments = entryPath.replace(/\\/g, '/').split('/').filter(Boolean)
  return segments.length > 0 && !segments.some(segment => segment === '.' || segment === '..' || segment.includes(':'))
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
  const zip = await JSZip.loadAsync(content)
  if (!zip.file('manifest.json')) throw new Error('images.zip 缺少 manifest.json')
  const themeImageCount = await extractZipDirectory(zip, 'theme_images/', join(global.lxDataPath, 'theme_images'))
  const backgroundCount = await extractZipDirectory(zip, 'backgrounds/', join(global.lxDataPath, 'backgrounds'))
  log.info(`[WebDAV Sync] Restored ${themeImageCount + backgroundCount} theme image files`)
}

const uploadDownloadTasksFile = async() => {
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
  await webdav.uploadFile(getRemoteDownloadTasksFilePath(), JSON.stringify({
    version: '3',
    lastModified: timestamp,
    data: {
      downloadTasks: merged,
    },
  }))
  return timestamp
}

const readRemoteSettingsData = async(): Promise<Partial<LX.AppSetting> | null> => {
  let remoteSettingsContent = await webdav.downloadFile(getRemoteSettingsFilePath())
  if (remoteSettingsContent == null) {
    // 兼容旧版桌面端写入的 settings_desktop.json
    remoteSettingsContent = await webdav.downloadFile(getRemoteLegacySettingsFilePath())
  }
  if (!remoteSettingsContent) return null
  const remoteSettingsData = parseJsonSafe(remoteSettingsContent)
  if (!remoteSettingsData?.data || typeof remoteSettingsData.data != 'object') return null
  return remoteSettingsData.data as Partial<LX.AppSetting>
}

const assertWebdavConfigured = () => {
  if (!global.lx.appSetting['sync.webdav.url']) {
    throw new Error('请先配置 WebDAV 服务器地址')
  }
}

const applyRemoteSettings = async() => {
  const remoteSettings = await readRemoteSettingsData()
  if (remoteSettings) global.lx.event_app.update_config(filterSensitiveSettingsForSync(remoteSettings))
}

const applyRemoteUserApis = async() => {
  const remoteUserApisContent = await webdav.downloadFile(getRemoteUserApisFilePath())
  if (!remoteUserApisContent) return
  const remoteApisData = parseJsonSafe(remoteUserApisContent) as { data?: UserApisSyncData } | null
  if (remoteApisData?.data) overwriteApiDataForSync(remoteApisData.data)
}

const applyRemoteCookies = async() => {
  const remoteCookiesContent = await webdav.downloadFile(getRemoteCookiesFilePath())
  if (!remoteCookiesContent) return
  const remoteCookiesData = parseJsonSafe(remoteCookiesContent)
  const cookies = remoteCookiesData?.data?.cookies ?? remoteCookiesData?.data ?? null
  if (!cookies || typeof cookies != 'object') return
  const updates: Record<string, unknown> = {}
  for (const key of BACKUP_COOKIE_KEYS) {
    if (typeof cookies[key] == 'string') updates[key] = cookies[key]
  }
  if (Object.keys(updates).length) global.lx.event_app.update_config(updates as Partial<LX.AppSetting>)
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
  await uploadSettings(getRemoteSettingsFilePath())
  await uploadUserApis(getRemoteUserApisFilePath())
}

export const manualDownloadSettingsAndApis = async() => {
  assertWebdavConfigured()
  await applyRemoteSettings()
  await applyRemoteUserApis()
  return {
    userApiList: getApiList(),
  }
}

export const manualUploadLists = async() => {
  assertWebdavConfigured()
  const remoteListsPath = getRemoteListsFilePath()
  const remoteData = await readRemoteLists(remoteListsPath)
  await uploadLists(remoteListsPath, await getLocalListData(), remoteData ?? undefined)
  setListsChanged(false)
  setDownloadTasksChanged(false)
}

export const manualDownloadLists = async() => {
  assertWebdavConfigured()
  const remoteData = await readRemoteLists()
  if (!remoteData) throw new Error('云端未找到歌单文件')
  await setLocalListData(remoteData.data)
  await applyRemoteDownloadTasks(remoteData.downloadTasks)
  global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': remoteData.lastModified })
  setListsChanged(false)
  setDownloadTasksChanged(false)
}

const uploadSelectedBackup = async(): Promise<number | null> => {
  if (isSyncing) return null
  const selection = getSelection()
  if (!hasSelection(selection)) return null
  setSyncing(true)
  try {
    const timestamp = Date.now()
    if (selection.lists) {
      const remoteData = await readRemoteLists().catch(() => null)
      await uploadLists(getRemoteListsFilePath(), await getLocalListData(), remoteData ?? undefined)
    }
    if (selection.settings) {
      await uploadSettings(getRemoteSettingsFilePath())
      await uploadUserApis(getRemoteUserApisFilePath())
    }
    if (selection.downloadTasks) await uploadDownloadTasksFile()
    if (selection.cookies) await uploadCookies()
    if (selection.themes) await uploadThemesZip()
    if (selection.images) await uploadImagesZip()
    if (selection.playStats) {
      log.info('[WebDAV Sync] Desktop has no local play stats, keep cloud play-stats.json unchanged')
    }
    global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': timestamp })
    setListsChanged(false)
    setDownloadTasksChanged(false)
    return timestamp
  } finally {
    setSyncing(false)
  }
}

export const manualUploadSelected = async() => {
  assertWebdavConfigured()
  if (!hasSelection(getSelection())) throw new Error('请至少选择一项同步内容')
  if (isSyncing) throw new Error('正在同步中，请稍后...')
  const timestamp = await uploadSelectedBackup()
  if (timestamp == null) throw new Error('上传失败')
  return { timestamp }
}

const downloadSelectedBackup = async(selection: WebDAVSelection) => {
  let lastTimestamp = Date.now()
  let remoteLists: ListsSyncFile | null = null

  if (selection.lists) {
    remoteLists = await readRemoteLists()
    if (!remoteLists) throw new Error('云端未找到歌单文件')
    await setLocalListData(remoteLists.data)
    lastTimestamp = remoteLists.lastModified || lastTimestamp
    setListsChanged(false)
  }

  if (selection.downloadTasks) {
    const remoteTasks = await getRemoteDownloadTasks(remoteLists)
    if (remoteTasks?.length) {
      await applyRemoteDownloadTasks(remoteTasks)
      setDownloadTasksChanged(false)
    }
  }

  if (selection.settings) {
    await applyRemoteSettings()
    await applyRemoteUserApis()
  }

  if (selection.cookies) await applyRemoteCookies()
  if (selection.themes) await applyRemoteThemesZip()
  if (selection.images) await applyRemoteImagesZip()

  if (selection.playStats) {
    log.info('[WebDAV Sync] Desktop has no local play stats, skip downloading play-stats.json')
  }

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
  const remoteListsPath = getRemoteListsFilePath()
  try {
    const remoteData = await readRemoteLists(remoteListsPath)
    const localData = await getLocalListData()
    if (!remoteData) {
      await uploadLists(remoteListsPath, localData)
      setListsChanged(false)
      setDownloadTasksChanged(false)
      return
    }

    const remoteTimestamp = remoteData.lastModified
    const localTimestamp = global.lx.appSetting['sync.webdav.lastSyncTimeLists'] ?? 0
    const hasRemoteUpdate = remoteTimestamp > localTimestamp
    const hasLocalChanges = listsChanged

    if (localTimestamp === 0 && hasListData(remoteData.data) && hasListData(localData)) {
      const mode = await selectSyncMode()
      const mergedData = resolveListDataByMode(mode, localData, remoteData.data)
      await setLocalListData(mergedData)
      await applyRemoteDownloadTasks(remoteData.downloadTasks)
      await uploadLists(remoteListsPath, mergedData, remoteData)
      setListsChanged(false)
      setDownloadTasksChanged(false)
      return
    }

    if (hasRemoteUpdate && hasLocalChanges) {
      const mode = await selectSyncMode()
      const mergedData = resolveListDataByMode(mode, localData, remoteData.data)
      await setLocalListData(mergedData)
      await applyRemoteDownloadTasks(remoteData.downloadTasks)
      await uploadLists(remoteListsPath, mergedData, remoteData)
      setListsChanged(false)
      setDownloadTasksChanged(false)
    } else if (hasRemoteUpdate) {
      await setLocalListData(remoteData.data)
      await applyRemoteDownloadTasks(remoteData.downloadTasks)
      global.lx.event_app.update_config({ 'sync.webdav.lastSyncTimeLists': remoteTimestamp })
      setListsChanged(false)
      setDownloadTasksChanged(false)
    } else if (hasLocalChanges) {
      await uploadLists(remoteListsPath, localData, remoteData)
      setListsChanged(false)
      setDownloadTasksChanged(false)
    } else if (isManual) {
      log.info(`[WebDAV Sync] Lists are up to date at ${dateFormat(Date.now())}`)
    }
  } catch (err: any) {
    if (err.message == 'cancel') {
      sendCloseSelectMode()
      return
    }
    log.error('[WebDAV Sync] Sync failed:', err.stack ?? err.message)
    throw err
  } finally {
    setSyncing(false)
  }
}

const scheduleAutoSync = () => {
  if (!isRealtimeAutoSync()) return
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    void uploadSelectedBackup().catch(err => {
      log.error('[WebDAV Sync] Auto sync failed:', err.stack ?? err.message)
    })
  }, 3000)
}

const markListsChanged = () => {
  if (!isRealtimeAutoSync() || !global.lx.appSetting['sync.webdav.syncLists']) return
  setListsChanged(true)
  scheduleAutoSync()
}

export const markDownloadTasksChanged = () => {
  if (!global.lx.appSetting['sync.webdav.syncDownloadTasks']) return
  setDownloadTasksChanged(true)
  if (isRealtimeAutoSync()) scheduleAutoSync()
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
 * 按 LX-X 移动端一致的更新频率执行启动时自动同步：
 * - startup: 每次启动上传
 * - daily: 每天首次启动上传
 * - weekly: 每周首次启动上传
 * - realtime: 由本地数据变更 3 秒防抖触发
 */
export const triggerScheduledWebDAVSync = async(): Promise<boolean> => {
  if (!isAutoSyncEnabled()) return false
  const frequency = global.lx.appSetting['sync.webdav.autoSyncFrequency'] || 'daily'
  if (frequency === 'realtime') return false
  if (!hasSelection(getSelection())) return false

  const now = new Date()
  const dayKey = getAutoSyncDayKey(now)
  const weekKey = getAutoSyncWeekKey(now)
  const shouldSync = frequency === 'startup' ||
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
  global.lx.event_app.on('updated_config', (keys: Array<keyof LX.AppSetting>) => {
    if (!isRealtimeAutoSync()) return
    const selection = getSelection()
    const changedKeys = (keys || []).filter(key => !String(key).startsWith('sync.webdav.'))
    if (!changedKeys.length) return
    const cookieChanged = changedKeys.some(key => BACKUP_COOKIE_KEYS.includes(String(key)))
    const settingsChanged = changedKeys.some(key => !BACKUP_COOKIE_KEYS.includes(String(key)))
    if ((selection.cookies && cookieChanged) || (selection.settings && settingsChanged)) scheduleAutoSync()
  })

  global.lx.event_app.on('main_window_inited', () => {
    if (!global.lx.appSetting['sync.webdav.url']) return
    void triggerScheduledWebDAVSync().catch(err => {
      log.error('[WebDAV Sync] Scheduled sync failed:', err.stack ?? err.message)
    })
  })
}

export const testConnection = webdav.testConnection
