import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { session } from 'electron'
import { NETEASE_MUSIC_REQUEST_HEADERS } from '@common/constants'

const ALL_QUALITYS: LX.Quality[] = [
  'master',
  'atmos_plus',
  'atmos',
  'hires',
  'flac24bit',
  'flac',
  'wav',
  'ape',
  '320k',
  '192k',
  '128k',
]
const MAX_CONCURRENT_DOWNLOADS = 2
const MIN_AUDIO_FILE_SIZE = 1024
const DOWNLOAD_TIMEOUT = 10 * 60_000
const DEFAULT_AUDIO_CACHE_LIMIT_MB = 2048
const AUDIO_CACHE_RECENT_PROTECT_MS = 15 * 60_000
const AUDIO_CACHE_TOUCH_THROTTLE_MS = 60_000
const AUDIO_CACHE_MAX_TRIM_HEADROOM = 200 * 1024 * 1024
const AUDIO_CACHE_LIMIT_SETTING_KEY = 'common.audioCacheLimit' as const

export interface AudioCacheTrimResult {
  removedCount: number
  freedBytes: number
}

const lastAccessMemory = new Map<string, number>()
const lastMetaTouchMemory = new Map<string, number>()
let trimTimer: NodeJS.Timeout | null = null
let trimChain: Promise<AudioCacheTrimResult> = Promise.resolve({ removedCount: 0, freedBytes: 0 })
let isAudioCacheConfigListenerRegistered = false

const activeDownloadKeys = new Set<string>()
const pendingDownloadKeys = new Set<string>()
const activeDownloadControllers = new Map<string, AbortController>()
const downloadQueue: Array<{ key: string, payload: { id: string, quality: LX.Quality, url: string, isNeteaseCookie?: boolean } }> = []
let activeDownloadCount = 0
let cacheGeneration = 0

const handledSessions = new WeakSet<Electron.Session>()

const getCacheDir = () => path.join(global.lxDataPath, 'audio_cache')
const getCacheKey = (id: string, quality: LX.Quality) => createHash('sha256').update(`${id}|${quality}`).digest('hex')
const getAudioFilePath = (key: string) => path.join(getCacheDir(), `${key}.audio`)
const getAudioMetaPath = (key: string) => path.join(getCacheDir(), `${key}.json`)

const inferContentType = (url: string) => {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase()
    switch (ext) {
      case '.flac': return 'audio/flac'
      case '.wav': return 'audio/wav'
      case '.m4a':
      case '.mp4': return 'audio/mp4'
      case '.ogg':
      case '.opus': return 'audio/ogg'
      case '.ape': return 'audio/ape'
      default: return 'audio/mpeg'
    }
  } catch {
    return 'audio/mpeg'
  }
}

const isValidAudioFile = async(key: string) => {
  try {
    const info = await stat(getAudioFilePath(key))
    return info.isFile() && info.size > MIN_AUDIO_FILE_SIZE
  } catch {
    return false
  }
}

export const getCachedAudioUrl = async({ id, quality }: { id: string, quality?: LX.Quality }): Promise<string> => {
  if (!id || !quality) return ''
  const key = getCacheKey(id, quality)
  if (!await isValidAudioFile(key)) return ''
  touchAudioCacheEntry(key)
  return `lx-audio://audio/${key}`
}

const writeFileAtomic = async(filePath: string, content: string) => {
  const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, filePath)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

const readAudioCacheMeta = async(key: string): Promise<{ createdAt?: number, lastAccessedAt?: number }> => {
  try {
    const meta = JSON.parse(await readFile(getAudioMetaPath(key), 'utf8'))
    return meta && typeof meta === 'object' ? meta : {}
  } catch {
    return {}
  }
}

const touchAudioCacheEntry = (key: string) => {
  const now = Date.now()
  lastAccessMemory.set(key, now)
  const lastTouch = lastMetaTouchMemory.get(key) ?? 0
  if (now - lastTouch < AUDIO_CACHE_TOUCH_THROTTLE_MS) return
  lastMetaTouchMemory.set(key, now)
  void (async() => {
    try {
      const meta = await readAudioCacheMeta(key)
      if (typeof meta.createdAt !== 'number' && typeof meta.lastAccessedAt !== 'number') return
      await writeFileAtomic(getAudioMetaPath(key), JSON.stringify({ ...meta, lastAccessedAt: now }))
    } catch {}
  })()
}

const getAudioCacheLimitMb = (override?: number) => {
  const value = override != null
    ? Number(override)
    : Number(global.lx?.appSetting?.[AUDIO_CACHE_LIMIT_SETTING_KEY] ?? DEFAULT_AUDIO_CACHE_LIMIT_MB)
  return Number.isFinite(value) && value > 0 ? value : 0
}

const scanAudioCacheEntries = async() => {
  const dir = getCacheDir()
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
  if (!entries) return { totalBytes: 0, candidates: [] as Array<{ key: string, audioSize: number, metaSize: number, lastAccessedAt: number }> }
  let totalBytes = 0
  const audioFiles = new Map<string, { size: number, mtimeMs: number }>()
  const metaFiles = new Map<string, { size: number, mtimeMs: number }>()
  await Promise.all(entries.map(async(entry) => {
    if (entry.isDirectory()) return
    const filePath = path.join(dir, entry.name)
    let info
    try {
      info = await stat(filePath)
    } catch {
      return
    }
    if (!info.isFile()) return
    totalBytes += info.size
    const match = /^([a-f0-9]{64})\.(audio|json)$/i.exec(entry.name)
    if (!match) return
    if (match[2] === 'audio') audioFiles.set(match[1], { size: info.size, mtimeMs: info.mtimeMs })
    else metaFiles.set(match[1], { size: info.size, mtimeMs: info.mtimeMs })
  }))
  const candidates = await Promise.all([...audioFiles.entries()].map(async([key, file]) => {
    const meta = await readAudioCacheMeta(key)
    const metaFile = metaFiles.get(key)
    const lastAccessedAt = Math.max(
      Number(meta.lastAccessedAt) || 0,
      Number(meta.createdAt) || 0,
      file.mtimeMs,
      metaFile?.mtimeMs ?? 0,
      lastAccessMemory.get(key) ?? 0,
    )
    return {
      key,
      audioSize: file.size,
      metaSize: metaFile?.size ?? 0,
      lastAccessedAt,
    }
  }))
  return { totalBytes, candidates }
}

const runAudioCacheTrim = async(limitOverride?: number): Promise<AudioCacheTrimResult> => {
  const limitMb = getAudioCacheLimitMb(limitOverride)
  if (limitMb <= 0) return { removedCount: 0, freedBytes: 0 }
  const limitBytes = Math.floor(limitMb * 1024 * 1024)
  const { totalBytes, candidates } = await scanAudioCacheEntries()
  if (totalBytes <= limitBytes) return { removedCount: 0, freedBytes: 0 }

  // 一次性多释放少量空间（最多 200MB），避免刚好达到上限后每次下载都频繁清理
  const headroom = Math.min(limitBytes * 0.1, AUDIO_CACHE_MAX_TRIM_HEADROOM)
  const targetBytes = Math.max(0, limitBytes - headroom)
  candidates.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt || a.key.localeCompare(b.key))

  const now = Date.now()
  let remainingBytes = totalBytes
  let removedCount = 0
  let freedBytes = 0
  for (const candidate of candidates) {
    if (remainingBytes <= targetBytes) break
    const { key } = candidate
    if (activeDownloadKeys.has(key) || pendingDownloadKeys.has(key) || activeDownloadControllers.has(key)) continue
    // 保护最近播放/访问过的缓存，避免误删正在播放或刚听过的歌曲
    if (now - candidate.lastAccessedAt < AUDIO_CACHE_RECENT_PROTECT_MS) continue
    try {
      await unlink(getAudioFilePath(key))
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        await unlink(getAudioMetaPath(key)).catch(() => {})
        lastAccessMemory.delete(key)
        lastMetaTouchMemory.delete(key)
        remainingBytes -= candidate.audioSize + candidate.metaSize
      }
      continue
    }
    await unlink(getAudioMetaPath(key)).catch(() => {})
    lastAccessMemory.delete(key)
    lastMetaTouchMemory.delete(key)
    remainingBytes -= candidate.audioSize + candidate.metaSize
    freedBytes += candidate.audioSize + candidate.metaSize
    removedCount++
  }
  // 如果仍超出上限（剩余文件都在保护期内或正在使用），稍后重试，保证最终能压回上限以内
  if (remainingBytes > limitBytes) scheduleAudioCacheTrim(5 * 60_000)
  return { removedCount, freedBytes }
}

function scheduleAudioCacheTrim(delay = 1500) {
  if (trimTimer) clearTimeout(trimTimer)
  trimTimer = setTimeout(() => {
    trimTimer = null
    void enqueueAudioCacheTrim().catch(err => {
      console.debug('audio cache auto trim failed:', err)
    })
  }, delay)
  trimTimer.unref?.()
}

const enqueueAudioCacheTrim = async(limitOverride?: number): Promise<AudioCacheTrimResult> => {
  const run = async(): Promise<AudioCacheTrimResult> => {
    try {
      await trimChain
    } catch {}
    return await runAudioCacheTrim(limitOverride)
  }
  const next = run()
  trimChain = next.catch(() => ({ removedCount: 0, freedBytes: 0 }))
  return await next
}

export const trimAudioCache = async(limitOverride?: number): Promise<AudioCacheTrimResult> => {
  if (trimTimer) {
    clearTimeout(trimTimer)
    trimTimer = null
  }
  return enqueueAudioCacheTrim(limitOverride)
}

const registerAudioCacheConfigListener = () => {
  if (isAudioCacheConfigListenerRegistered) return
  isAudioCacheConfigListenerRegistered = true
  global.lx.event_app.on('updated_config', (keys) => {
    if (keys.includes(AUDIO_CACHE_LIMIT_SETTING_KEY)) scheduleAudioCacheTrim(300)
  })
  scheduleAudioCacheTrim(2000)
}

const downloadAudioFile = async({ id, quality, url, isNeteaseCookie = false }: {
  id: string
  quality: LX.Quality
  url: string
  isNeteaseCookie?: boolean
}) => {
  if (!id || !quality || !url || url.startsWith('lx-audio://')) return
  const key = getCacheKey(id, quality)
  if (await isValidAudioFile(key)) return
  const generation = cacheGeneration

  const cacheDir = getCacheDir()
  await mkdir(cacheDir, { recursive: true })
  const filePath = getAudioFilePath(key)
  const metaPath = getAudioMetaPath(key)
  const tmpPath = `${filePath}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  const controller = new AbortController()
  const timeoutTimer = setTimeout(() => {
    controller.abort()
  }, DOWNLOAD_TIMEOUT)
  activeDownloadControllers.set(key, controller)

  try {
    const ses = session.fromPartition('persist:win-main')
    const headers: Record<string, string> = {
      Accept: '*/*',
      ...(isNeteaseCookie ? NETEASE_MUSIC_REQUEST_HEADERS : {}),
    }
    const res = await ses.fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    })
    if (!res.ok || !res.body) throw new Error(`audio cache fetch failed: ${res.status}`)
    const responseContentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (responseContentType.includes('text/html') || responseContentType.includes('application/json')) {
      throw new Error(`audio cache invalid content type: ${responseContentType}`)
    }
    const contentLength = Number(res.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > 0 && contentLength <= MIN_AUDIO_FILE_SIZE) {
      throw new Error(`audio cache file too small: ${contentLength}`)
    }

    await pipeline(Readable.fromWeb(res.body as any), createWriteStream(tmpPath))
    const info = await stat(tmpPath)
    if (!info.isFile() || info.size <= MIN_AUDIO_FILE_SIZE) {
      throw new Error(`audio cache empty file: ${info.size}`)
    }
    if (generation !== cacheGeneration) {
      await unlink(tmpPath).catch(() => {})
      return
    }
    try {
      await rename(tmpPath, filePath)
    } catch (err) {
      await unlink(filePath).catch(() => {})
      await rename(tmpPath, filePath)
    }
    const contentType = responseContentType.startsWith('audio/') || responseContentType.startsWith('video/')
      ? responseContentType.split(';')[0].trim()
      : inferContentType(url)
    await writeFileAtomic(metaPath, JSON.stringify({
      id,
      quality,
      contentType,
      size: info.size,
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    })).catch(() => {})
    lastAccessMemory.set(key, Date.now())
    scheduleAudioCacheTrim(2000)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    console.debug('audio cache download failed:', id, quality, err)
  } finally {
    clearTimeout(timeoutTimer)
    if (activeDownloadControllers.get(key) === controller) activeDownloadControllers.delete(key)
  }
}

const pumpDownloadQueue = () => {
  while (activeDownloadCount < MAX_CONCURRENT_DOWNLOADS && downloadQueue.length) {
    const task = downloadQueue.shift()!
    pendingDownloadKeys.delete(task.key)
    activeDownloadCount++
    activeDownloadKeys.add(task.key)
    void downloadAudioFile(task.payload).catch(err => {
      console.debug('audio cache task failed:', task.key, err)
    }).finally(() => {
      activeDownloadCount--
      activeDownloadKeys.delete(task.key)
      pumpDownloadQueue()
    })
  }
}

export const queueAudioCacheDownload = (payload: {
  id: string
  quality: LX.Quality
  url: string
  isNeteaseCookie?: boolean
}) => {
  if (!payload?.id || !payload.quality || !payload.url || payload.url.startsWith('lx-audio://')) return
  const key = getCacheKey(payload.id, payload.quality)
  if (activeDownloadKeys.has(key) || pendingDownloadKeys.has(key)) return
  pendingDownloadKeys.add(key)
  downloadQueue.push({ key, payload })
  pumpDownloadQueue()
}

export const invalidateAudioCache = async({ id, quality }: { id: string, quality?: LX.Quality }) => {
  if (!id) return
  const qualitys = quality ? [quality] : ALL_QUALITYS
  await Promise.all(qualitys.map(async(q) => {
    const key = getCacheKey(id, q)
    await unlink(getAudioFilePath(key)).catch(() => {})
    await unlink(getAudioMetaPath(key)).catch(() => {})
    lastAccessMemory.delete(key)
    lastMetaTouchMemory.delete(key)
  }))
}

export const getAudioCacheSize = async(): Promise<number> => {
  const dir = getCacheDir()
  let total = 0
  const walk = async(currentDir: string) => {
    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    await Promise.all(entries.map(async(entry) => {
      const filePath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(filePath)
        return
      }
      try {
        const info = await stat(filePath)
        if (info.isFile()) total += info.size
      } catch {}
    }))
  }
  await walk(dir)
  return total
}

export const clearAudioCache = async(): Promise<number> => {
  cacheGeneration++
  // 取消排队与进行中的缓存下载，避免清理后马上又被重新写入
  downloadQueue.length = 0
  pendingDownloadKeys.clear()
  for (const controller of activeDownloadControllers.values()) {
    controller.abort()
  }
  activeDownloadControllers.clear()
  lastAccessMemory.clear()
  lastMetaTouchMemory.clear()

  const dir = getCacheDir()
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let failed = 0
  await Promise.all(entries.map(async(entry) => {
    const filePath = path.join(dir, entry.name)
    if (entry.isDirectory()) return
    try {
      await unlink(filePath)
    } catch (err: any) {
      if (err?.code != 'ENOENT') failed++
    }
  }))
  return failed
}

const parseRange = (rangeHeader: string, size: number): { start: number, end: number } | null | 'invalid' => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) return null
  let start: number
  let end: number
  if (match[1] === '') {
    if (!match[2]) return 'invalid'
    const suffix = Number(match[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Number(match[2])
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) return 'invalid'
  end = Math.min(end, size - 1)
  return { start, end }
}

export const handleAudioCacheProtocolRequest = async(request: Request): Promise<Response> => {
  try {
    const url = new URL(request.url)
    const key = url.pathname.replace(/^\//, '')
    if (url.hostname !== 'audio' || !/^[a-f0-9]{64}$/.test(key)) {
      return new Response('Not found', { status: 404 })
    }
    const filePath = getAudioFilePath(key)
    let info
    try {
      info = await stat(filePath)
    } catch {
      return new Response('Not found', { status: 404 })
    }
    if (!info.isFile() || info.size <= 0) return new Response('Not found', { status: 404 })
    lastAccessMemory.set(key, Date.now())
    touchAudioCacheEntry(key)

    let contentType = 'audio/mpeg'
    try {
      const meta = JSON.parse(await readFile(getAudioMetaPath(key), 'utf8')) as { contentType?: string }
      if (meta?.contentType) contentType = meta.contentType
    } catch {}

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Content-Type',
      'Cache-Control': 'no-store',
    }

    const rangeHeader = request.headers.get('range')
    if (rangeHeader) {
      const range = parseRange(rangeHeader, info.size)
      if (range === 'invalid') {
        return new Response(null, {
          status: 416,
          headers: {
            ...headers,
            'Content-Range': `bytes */${info.size}`,
          },
        })
      }
      if (range) {
        const chunkLength = range.end - range.start + 1
        headers['Content-Range'] = `bytes ${range.start}-${range.end}/${info.size}`
        headers['Content-Length'] = String(chunkLength)
        if (request.method === 'HEAD') return new Response(null, { status: 206, headers })
        const stream = Readable.toWeb(createReadStream(filePath, { start: range.start, end: range.end })) as ReadableStream
        return new Response(stream as any, { status: 206, headers })
      }
    }

    headers['Content-Length'] = String(info.size)
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
    const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream
    return new Response(stream as any, { status: 200, headers })
  } catch (err) {
    console.debug('handle audio cache protocol failed:', err)
    return new Response('Internal error', { status: 500 })
  }
}

export const registerAudioCacheProtocol = (ses: Electron.Session) => {
  registerAudioCacheConfigListener()
  if (handledSessions.has(ses)) return
  handledSessions.add(ses)
  ses.protocol.handle('lx-audio', handleAudioCacheProtocolRequest as any)
}
