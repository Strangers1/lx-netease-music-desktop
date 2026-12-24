import { request } from 'undici'

const getAuthHeader = () => {
  const { 'sync.webdav.username': username, 'sync.webdav.password': password } = global.lx.appSetting
  if (!username) return {}
  return {
    authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  }
}

const encodePath = (path: string) => {
  return path
    .split('/')
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

const createUrl = (path: string) => {
  const baseUrl = global.lx.appSetting['sync.webdav.url'].trim()
  if (!baseUrl) throw new Error('WebDAV 未配置服务器地址')
  const normalizedPath = encodePath(path)
  return `${baseUrl.replace(/\/+$/, '')}/${normalizedPath}`
}

const requestWebdavOnce = async(path: string, method: string, options: {
  body?: string | Buffer
  headers?: Record<string, string>
} = {}) => {
  return request(createUrl(path), {
    method,
    body: options.body,
    headers: {
      ...getAuthHeader(),
      ...options.headers,
    },
    headersTimeout: 30000,
    bodyTimeout: 60000,
  })
}

// 与移动端保持一致：服务器返回 423 Locked 时按线性退避重试
const requestWebdav = async(path: string, method: string, options: {
  body?: string | Buffer
  headers?: Record<string, string>
} = {}) => {
  for (let attempt = 0; ; attempt++) {
    const res = await requestWebdavOnce(path, method, options)
    if (res.statusCode !== 423 || attempt >= 5) return res
    await res.body.dump()
    await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)))
  }
}

const assertStatus = (statusCode: number, expected: number[], action: string) => {
  if (expected.includes(statusCode)) return
  throw new Error(`${action}失败，服务器返回状态码 ${statusCode}`)
}

export const testConnection = async() => {
  if (!global.lx.appSetting['sync.webdav.username']) throw new Error('WebDAV 未配置用户名')
  const res = await requestWebdav('/', 'PROPFIND', {
    headers: {
      depth: '0',
    },
  })
  assertStatus(res.statusCode, [200, 207], '测试连接')
}

const ensureDirectoryExists = async(dirPath: string) => {
  const segments = dirPath.split('/').filter(Boolean)
  let currentPath = ''
  for (const segment of segments) {
    currentPath += `/${segment}`
    const res = await requestWebdav(currentPath, 'MKCOL')
    if ([200, 201, 204, 405].includes(res.statusCode)) continue
    throw new Error(`创建目录 ${currentPath} 失败，服务器返回状态码 ${res.statusCode}`)
  }
}

export const uploadFile = async(path: string, content: string | Buffer, contentType = 'application/json; charset=utf-8') => {
  const isEmpty = typeof content === 'string' ? content.trim().length === 0 : content.length === 0
  if (isEmpty) throw new Error(`拒绝上传空文件: ${path}`)
  const dirPath = path.substring(0, path.lastIndexOf('/'))
  await ensureDirectoryExists(dirPath)
  const res = await requestWebdav(path, 'PUT', {
    body: content,
    headers: {
      'content-type': contentType,
    },
  })
  assertStatus(res.statusCode, [200, 201, 204], '上传文件')
}

export const downloadFile = async(path: string): Promise<string | null> => {
  const res = await requestWebdav(path, 'GET')
  if ([404, 409].includes(res.statusCode)) return null
  assertStatus(res.statusCode, [200], '下载文件')
  return res.body.text()
}

export const downloadFileBuffer = async(path: string): Promise<Buffer | null> => {
  const res = await requestWebdav(path, 'GET')
  if ([404, 409].includes(res.statusCode)) return null
  assertStatus(res.statusCode, [200], '下载文件')
  return Buffer.from(await res.body.arrayBuffer())
}

export interface WebDAVFileMeta {
  exists: boolean
  etag?: string
  lastModified?: string
  size?: number
}

const getHeaderValue = (headers: Record<string, string | string[] | undefined>, name: string) => {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

const createMetaFromHeaders = (headers: Record<string, string | string[] | undefined>): WebDAVFileMeta => {
  const etagRaw = getHeaderValue(headers, 'etag')
  const lastModifiedRaw = getHeaderValue(headers, 'last-modified')
  const etag = etagRaw ? etagRaw.trim() : undefined
  const lastModified = lastModifiedRaw ? lastModifiedRaw.trim() : undefined
  const sizeRaw = getHeaderValue(headers, 'content-length')
  const size = sizeRaw && /^\d+$/.test(sizeRaw.trim()) ? Number(sizeRaw.trim()) : undefined
  return {
    exists: true,
    ...(etag ? { etag } : {}),
    ...(lastModified ? { lastModified } : {}),
    ...(size != null ? { size } : {}),
  }
}

const decodeXmlText = (value: string) => value
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&')
  .trim()

const getXmlTagValue = (xml: string, tagName: string) => {
  const match = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${tagName}>`, 'i').exec(xml)
  return match ? decodeXmlText(match[1]) : ''
}

// 读取远程文件的轻量元信息（优先 HEAD，失败时回退 PROPFIND depth=0），用于跳过未变化的 zip 合并
export const getFileMeta = async(path: string): Promise<WebDAVFileMeta | null> => {
  try {
    const res = await requestWebdav(path, 'HEAD')
    await res.body.dump().catch(() => {})
    if ([404, 409].includes(res.statusCode)) return { exists: false }
    if ([200, 204].includes(res.statusCode)) {
      const meta = createMetaFromHeaders(res.headers as Record<string, string | string[] | undefined>)
      if (meta.etag != null || meta.lastModified != null || meta.size != null) return meta
    }
  } catch {}

  try {
    const res = await requestWebdav(path, 'PROPFIND', {
      headers: {
        depth: '0',
      },
    })
    const body = await res.body.text().catch(() => '')
    if ([404, 409].includes(res.statusCode)) return { exists: false }
    if (res.statusCode !== 200 && res.statusCode !== 207) return null
    if (/404\s+Not\s+Found/i.test(body)) return { exists: false }
    const etagRaw = getXmlTagValue(body, 'getetag')
    const lastModifiedRaw = getXmlTagValue(body, 'getlastmodified')
    const sizeRaw = getXmlTagValue(body, 'getcontentlength')
    const size = /^\d+$/.test(sizeRaw) ? Number(sizeRaw) : undefined
    if (!etagRaw && !lastModifiedRaw && size == null) return null
    return {
      exists: true,
      ...(etagRaw ? { etag: etagRaw } : {}),
      ...(lastModifiedRaw ? { lastModified: lastModifiedRaw } : {}),
      ...(size != null ? { size } : {}),
    }
  } catch {}
  return null
}
