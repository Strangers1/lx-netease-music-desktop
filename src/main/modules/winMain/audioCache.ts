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
    })).catch(() => {})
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
  if (handledSessions.has(ses)) return
  handledSessions.add(ses)
  ses.protocol.handle('lx-audio', handleAudioCacheProtocolRequest as any)
}
