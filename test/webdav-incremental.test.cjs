const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const JSZip = require('jszip')

const rootDir = path.resolve(__dirname, '..')
const syncFile = path.join(rootDir, 'src/main/modules/sync/webdavSync.ts')
const mergeFile = path.join(rootDir, 'src/main/modules/sync/webdavMerge.ts')
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-webdav-sync-test-'))

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value))

const logs = []
const state = {
  userApis: {
    list: [{ id: 'local_api', name: 'Local API', description: 'local', author: 'tester', version: '1.0' }],
    scripts: { local_api: 'console.log("local")' },
  },
  themes: [],
  downloadList: [],
  overwrittenApis: 0,
}

const localListData = {
  defaultList: [],
  loveList: [],
  tempList: [],
  userList: [
    {
      id: 'userlist_1',
      name: '我的歌单',
      source: 'kw',
      sourceListId: '123',
      locationUpdateTime: null,
      list: [{ id: 'song_1', name: 'Song 1', singer: 'Singer', source: 'kw', interval: '04:00', meta: { songId: 'song_1', qualitys: [] } }],
    },
  ],
}

let syncStateInitial = {}
const appSetting = {
  'sync.webdav.url': '',
  'sync.webdav.path': '/LX_Music/',
  'sync.webdav.username': 'tester',
  'sync.webdav.password': 'secret',
  'sync.webdav.syncLists': true,
  'sync.webdav.syncDownloadTasks': true,
  'sync.webdav.syncSettings': true,
  'sync.webdav.syncThemes': true,
  'sync.webdav.syncImages': true,
  'sync.webdav.syncCookies': true,
  'sync.webdav.autoSync': false,
  'sync.webdav.autoSyncFrequency': 'realtime',
  'common.langId': 'zh-cn',
  'common.apiSource': 'kw',
  'common.navStatus': {
    nav_songlist: true,
    nav_top: true,
    nav_love: false,
    nav_my_playlist: true,
    nav_download: true,
  },
  'player.playQuality': 'flac24bit',
  'player.playQualityBySource': { wy: '192k', tx: 'hires', kw: 'flac24bit' },
  'common.wy_cookie': 'MUSIC_U=initial',
}

const calls = {
  upload: [],
  download: [],
  downloadBuffer: [],
  meta: [],
}
const resetCalls = () => {
  for (const key of Object.keys(calls)) calls[key] = []
}
const files = new Map()
let etagSeq = 0
let supportMeta = true
const createEntry = (content) => {
  const buffer = Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(String(content))
  return {
    buffer,
    etag: `"e${++etagSeq}"`,
    lastModified: new Date(Date.UTC(2026, 11, 24, 12, 0, etagSeq % 60)).toUTCString(),
    size: buffer.length,
  }
}
const putRemoteDirect = (remotePath, content) => {
  files.set(remotePath, createEntry(content))
  return files.get(remotePath)
}

const webdavMock = {
  testConnection: async() => {},
  uploadFile: async(remotePath, content) => {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content))
    if (!buffer.length) throw new Error('拒绝上传空文件')
    calls.upload.push(remotePath)
    files.set(remotePath, createEntry(buffer))
  },
  downloadFile: async(remotePath) => {
    calls.download.push(remotePath)
    const entry = files.get(remotePath)
    return entry ? entry.buffer.toString('utf8') : null
  },
  downloadFileBuffer: async(remotePath) => {
    calls.downloadBuffer.push(remotePath)
    const entry = files.get(remotePath)
    return entry ? Buffer.from(entry.buffer) : null
  },
  getFileMeta: async(remotePath) => {
    calls.meta.push(remotePath)
    if (!supportMeta) return null
    const entry = files.get(remotePath)
    if (!entry) return { exists: false }
    return { exists: true, etag: entry.etag, lastModified: entry.lastModified, size: entry.size }
  },
}

const eventList = new EventEmitter()
eventList.list_data_overwrite = async(data, isRemote) => {
  localListData.defaultList = clone(data.defaultList ?? [])
  localListData.loveList = clone(data.loveList ?? [])
  localListData.tempList = clone(data.tempList ?? [])
  localListData.userList = clone(data.userList ?? [])
  eventList.emit('list_data_overwrite', data, isRemote)
}

const eventApp = new EventEmitter()
eventApp.update_config = (setting) => {
  const keys = Object.keys(setting)
  for (const key of keys) appSetting[key] = setting[key]
  eventApp.emit('updated_config', keys, setting)
}
eventApp.theme_change = () => eventApp.emit('theme_change')
eventApp.themes_changed = () => eventApp.emit('themes_changed')
eventApp.user_apis_changed = () => eventApp.emit('user_apis_changed')
eventApp.main_window_inited = () => eventApp.emit('main_window_inited')

const dbService = {
  getAllUserList: async() => {
    return localListData.userList.map(item => ({
      id: item.id,
      name: item.name,
      source: item.source,
      sourceListId: item.sourceListId,
      locationUpdateTime: item.locationUpdateTime,
    }))
  },
  getListMusics: async(id) => {
    if (id === 'default') return clone(localListData.defaultList)
    if (id === 'love') return clone(localListData.loveList)
    if (id === 'temp') return clone(localListData.tempList)
    return clone(localListData.userList.find(item => item.id === id)?.list ?? [])
  },
  getDownloadList: async() => clone(state.downloadList),
  downloadInfoOverwrite: async(tasks) => {
    state.downloadList = clone(tasks)
  },
}

globalThis.lxDataPath = tempDataDir
globalThis.lx = {
  appSetting,
  event_list: eventList,
  event_app: eventApp,
  worker: { dbService },
}

const mocks = {
  '@common/constants': {
    LIST_IDS: { DEFAULT: 'default', LOVE: 'love', TEMP: 'temp' },
    DOWNLOAD_STATUS: { PAUSE: 'paused' },
  },
  '@common/utils/lang': {
    normalizeDesktopLocale: (value) => value,
    toCloudLocale: (value) => value,
  },
  '@common/ipcNames': {
    WIN_MAIN_RENDERER_EVENT_NAME: { download_list_overwrite: 'download_list_overwrite' },
  },
  '@main/modules/userApi': {
    getApiDataForSync: async() => clone(state.userApis),
    getApiList: () => clone(state.userApis.list),
    overwriteApiDataForSync: (data) => {
      state.overwrittenApis++
      state.userApis = clone(data)
    },
  },
  '@main/modules/winMain': {
    sendEvent: () => {},
  },
  '@main/utils': {
    getAllThemes: () => ({ userThemes: state.themes }),
    setAllThemes: (themes) => { state.themes = clone(themes) },
  },
  '@main/utils/store': () => ({
    get: (key) => key === 'syncState' ? syncStateInitial : undefined,
  }),
}

const logMock = {
  info: (...args) => logs.push(['info', args.map(String).join(' ')]),
  warn: (...args) => logs.push(['warn', args.map(String).join(' ')]),
  error: (...args) => logs.push(['error', args.map(String).join(' ')]),
}

const moduleCache = new Map()
const loadTsModule = (filePath) => {
  if (moduleCache.has(filePath)) return moduleCache.get(filePath).exports
  const source = fs.readFileSync(filePath, 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText
  const mod = new Module(filePath, null)
  mod.filename = filePath
  mod.paths = Module._nodeModulePaths(path.dirname(filePath))
  moduleCache.set(filePath, mod)
  mod._compile(js, filePath)
  return mod.exports
}

const originalLoad = Module._load
Module._load = function(request, parent, isMain) {
  if (parent?.filename === syncFile) {
    if (request === './webdavMerge') return loadTsModule(mergeFile)
    if (request === './webdav') return webdavMock
    if (request === './log') return logMock
  }
  if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request]
  return originalLoad.call(this, request, parent, isMain)
}

const webdavSync = loadTsModule(syncFile)
const waitAutoSync = async() => {
  await sleep(3400)
  await sleep(150)
}
const assertNoUnexpectedCalls = (expected, label) => {
  assert.deepEqual(calls.upload, expected.upload ?? [], `${label}: unexpected uploads`)
  assert.deepEqual(calls.download, expected.download ?? [], `${label}: unexpected downloads`)
  assert.deepEqual(calls.downloadBuffer, expected.downloadBuffer ?? [], `${label}: unexpected buffer downloads`)
}
const readSyncStateFile = () => {
  const filePath = path.join(tempDataDir, 'webdav_sync_state.json')
  assert.ok(fs.existsSync(filePath), 'webdav_sync_state.json should exist after sync')
  const raw = fs.readFileSync(filePath, 'utf8')
  assert.ok(!raw.includes('\n'), 'sync state file should be compact JSON')
  return { raw, parsed: JSON.parse(raw) }
}

const main = async() => {
  appSetting['sync.webdav.url'] = 'https://dav.example.test'
  webdavSync.registerWebDAVSync()

  // 1. 首次手动上传：空云端建立全部基线
  await webdavSync.manualUploadSelected()
  assert.ok(files.has('/LX_Music/playlists.json'), 'playlists.json uploaded')
  assert.ok(files.has('/LX_Music/settings.json'), 'settings.json uploaded')
  const uploadedSettings = JSON.parse(files.get('/LX_Music/settings.json').buffer.toString())
  assert.deepEqual(
    uploadedSettings.data['common.navStatus'],
    { nav_top: true, nav_love: false, nav_my_playlist: true },
    'cloud navStatus should only contain shared mobile/desktop keys'
  )
  assert.equal(uploadedSettings.data['player.playQuality'], 'hires', 'desktop flac24bit should map to mobile hires')
  assert.deepEqual(
    uploadedSettings.data['player.playQualityBySource'],
    { wy: '320k', tx: 'hires', kw: 'hires' },
    'quality-by-source aliases should be normalized for mobile'
  )
  assert.ok(files.has('/LX_Music/user_apis.json'), 'user_apis.json uploaded')
  assert.ok(files.has('/LX_Music/cookies.json'), 'cookies.json uploaded')
  const initialState = readSyncStateFile()
  assert.ok(initialState.parsed.syncState.listsBase, 'lists base saved')
  assert.ok(initialState.parsed.syncState.settingsBase, 'settings base saved')
  assert.ok(initialState.parsed.syncState.fingerprints['/LX_Music/user_apis.json'].hash, 'user apis fingerprint saved')

  // 开启实时同步，后续只测增量触发
  appSetting['sync.webdav.autoSync'] = true
  appSetting['sync.webdav.autoSyncFrequency'] = 'realtime'

  // 2. 只改歌单：只同步 playlists.json
  resetCalls()
  localListData.userList[0].list.push({ id: 'song_2', name: 'Song 2', singer: 'Singer', source: 'kw', interval: '03:00', meta: { songId: 'song_2', qualitys: [] } })
  eventList.emit('list_music_add', 'userlist_1', [], 'top', false)
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/playlists.json'], 'lists-only change uploads only playlists.json')
  assert.deepEqual(calls.download, ['/LX_Music/playlists.json'], 'lists-only change downloads only playlists.json')
  assert.deepEqual(calls.downloadBuffer, [], 'lists-only change does not download zip files')
  const afterListSync = readSyncStateFile()
  assert.ok(JSON.stringify(afterListSync.parsed.syncState.listsBase).includes('song_2'), 'lists base updated after list change')

  // 3. 只改设置：只同步 settings.json，不再重复上传 user_apis.json
  resetCalls()
  eventApp.update_config({ 'common.langId': 'en-us' })
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/settings.json'], 'settings-only change uploads only settings.json')
  assert.deepEqual(calls.download, ['/LX_Music/settings.json'], 'settings-only change downloads only settings.json')
  assert.deepEqual(calls.downloadBuffer, [], 'settings-only change does not touch zip files')

  // 4. 只改自定义音源：只上传 user_apis.json；无变化再次触发应跳过
  resetCalls()
  state.userApis.list.push({ id: 'new_api', name: 'New API', description: 'new', author: 'tester', version: '1.0' })
  state.userApis.scripts.new_api = 'console.log("new")'
  eventApp.emit('user_apis_changed')
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/user_apis.json'], 'user api change uploads only user_apis.json')
  assert.deepEqual(calls.download, [], 'user api upload does not download other json files')
  resetCalls()
  eventApp.emit('user_apis_changed')
  await waitAutoSync()
  assertNoUnexpectedCalls({}, 'unchanged user api trigger')
  assert.equal(calls.upload.length, 0, 'unchanged user apis should skip upload')

  // 5. 只改 Cookie：只上传 cookies.json；无变化再次触发应跳过
  resetCalls()
  eventApp.update_config({ 'common.wy_cookie': 'MUSIC_U=changed' })
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/cookies.json'], 'cookie change uploads only cookies.json')
  assert.deepEqual(calls.download, [], 'cookie upload does not download json files')
  resetCalls()
  eventApp.update_config({ 'common.wy_cookie': 'MUSIC_U=changed' })
  await waitAutoSync()
  assert.equal(calls.upload.length, 0, 'unchanged cookies should skip upload')

  // 6. 只改主题/字体：上传 themes.zip；未变化时只做轻量元信息检查，不下载/上传
  resetCalls()
  fs.mkdirSync(path.join(tempDataDir, 'fonts'), { recursive: true })
  fs.writeFileSync(path.join(tempDataDir, 'fonts', 'MyFont.ttf'), 'font-binary-content')
  state.themes.push({ id: 'custom_theme', name: 'Custom Theme' })
  eventApp.themes_changed()
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/themes.zip'], 'theme change uploads themes.zip only')
  assert.ok(calls.downloadBuffer.includes('/LX_Music/themes.zip'), 'theme upload checks remote themes.zip')
  assert.ok(!calls.upload.includes('/LX_Music/images.zip'), 'empty local images should not upload images.zip')
  const uploadedThemesZip = files.get('/LX_Music/themes.zip').buffer
  const uploadedZip = await JSZip.loadAsync(uploadedThemesZip)
  assert.ok(uploadedZip.file('themes.json'), 'uploaded themes.zip contains themes.json')
  assert.ok(uploadedZip.file('fonts/MyFont.ttf'), 'uploaded themes.zip contains local font')
  resetCalls()
  eventApp.themes_changed()
  await waitAutoSync()
  assert.deepEqual(calls.upload, [], 'unchanged themes/images should not upload')
  assert.deepEqual(calls.download, [], 'unchanged themes/images should not download json')
  assert.deepEqual(calls.downloadBuffer, [], 'unchanged themes/images should skip zip download')
  assert.ok(calls.meta.includes('/LX_Music/themes.zip') && calls.meta.includes('/LX_Music/images.zip'), 'unchanged zip check uses lightweight meta')

  // 7. 手机端上传了新主题 zip：桌面端应下载合并并保留本地字体后上传
  resetCalls()
  const remoteZip = new JSZip()
  remoteZip.file('themes.json', JSON.stringify({
    version: '3',
    lastModified: Date.now(),
    data: { themesData: [{ id: 'custom_theme', name: 'Custom Theme' }, { id: 'mobile_theme', name: 'Mobile Theme' }] },
  }), { createFolders: false })
  const remoteZipBuffer = await remoteZip.generateAsync({ type: 'nodebuffer', compression: 'STORE', streamFiles: false })
  putRemoteDirect('/LX_Music/themes.zip', remoteZipBuffer)
  eventApp.themes_changed()
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/themes.zip'], 'remote theme change merges and uploads themes.zip')
  const mergedZip = await JSZip.loadAsync(files.get('/LX_Music/themes.zip').buffer)
  const mergedMeta = JSON.parse(await mergedZip.file('themes.json').async('string'))
  const mergedIds = mergedMeta.data.themesData.map(theme => theme.id).sort()
  assert.deepEqual(mergedIds, ['custom_theme', 'mobile_theme'], 'merged zip preserves both local and remote themes')
  assert.ok(mergedZip.file('fonts/MyFont.ttf'), 'merged zip preserves local font')

  // 8. 不支持 HEAD/PROPFIND 的服务器：内容哈希相同仍应跳过上传
  resetCalls()
  supportMeta = false
  eventApp.themes_changed()
  await waitAutoSync()
  assert.deepEqual(calls.upload, [], 'unsupported meta server should skip unchanged zip upload via content hash')
  assert.ok(calls.downloadBuffer.includes('/LX_Music/themes.zip'), 'unsupported meta server downloads zip for hash check')
  supportMeta = true

  // 9. 手机端更新 user_apis.json 后，桌面端只改设置不能覆盖手机端音源
  resetCalls()
  const mobileApis = {
    version: '2',
    lastModified: Date.now(),
    data: {
      list: [{ id: 'mobile_api', name: 'Mobile API' }],
      scripts: { mobile_api: 'console.log("mobile")' },
    },
  }
  putRemoteDirect('/LX_Music/user_apis.json', JSON.stringify(mobileApis))
  eventApp.update_config({ 'player.isShowLyricRoma': true })
  await waitAutoSync()
  assert.deepEqual(calls.upload, ['/LX_Music/settings.json'], 'settings change does not overwrite cloud user apis')
  assert.equal(JSON.parse(files.get('/LX_Music/user_apis.json').buffer.toString('utf8')).data.list[0].id, 'mobile_api', 'cloud user apis stays as mobile version')

  // 10. 手动下载：歌单只 GET 一次（不再重复 readRemoteLists）；远端音源正确恢复本地
  resetCalls()
  await webdavSync.manualDownloadSelected()
  assert.equal(calls.download.filter(item => item === '/LX_Music/playlists.json').length, 1, 'playlists.json should be downloaded only once during manual download')
  assert.equal(state.userApis.list[0].id, 'mobile_api', 'manual download restores remote user apis')
  assert.ok(calls.download.includes('/LX_Music/cookies.json'), 'manual download reads cookies')
  assert.ok(calls.downloadBuffer.includes('/LX_Music/themes.zip'), 'manual download reads themes zip')
  assert.ok(calls.downloadBuffer.includes('/LX_Music/images.zip'), 'manual download reads images zip')

  // 11. 启动同步：数据均未变化时不应重复上传任何文件
  resetCalls()
  appSetting['sync.webdav.autoSyncFrequency'] = 'startup'
  const scheduledResult = await webdavSync.triggerScheduledWebDAVSync()
  assert.equal(scheduledResult, true, 'startup scheduled sync should run')
  assert.deepEqual(calls.upload, [], 'startup sync with unchanged data should skip all uploads')
  assert.ok(calls.download.includes('/LX_Music/playlists.json'), 'startup sync still reads playlists for three-way merge')
  assert.ok(calls.download.includes('/LX_Music/settings.json'), 'startup sync still reads settings for three-way merge')

  // 12. 同步状态持久化检查
  const finalState = readSyncStateFile()
  assert.ok(finalState.parsed.syncState.fingerprints['/LX_Music/user_apis.json'].hash, 'final sync state contains user apis fingerprint')
  assert.ok(finalState.parsed.syncState.fingerprints['/LX_Music/cookies.json'].hash, 'final sync state contains cookies fingerprint')
  assert.ok(finalState.parsed.syncState.fingerprints['/LX_Music/themes.zip'].localHash, 'final sync state contains themes fingerprint')
  assert.ok(logs.some(([level, text]) => level === 'info' && text.includes('skip')), 'skip logs recorded')

  console.log(`WebDAV incremental sync tests passed. Assertions checked.`)
}

main()
  .catch((err) => {
    console.error('TEST FAILED:', err)
    process.exitCode = 1
  })
  .finally(() => {
    Module._load = originalLoad
    fs.rmSync(tempDataDir, { recursive: true, force: true })
  })