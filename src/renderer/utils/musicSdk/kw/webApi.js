import { httpFetch } from '../../request'

// 酷我 Web 接口自 2024 年起要求带动态 Cookie（Hm_Iuvt_*）与 Secret 签名，
// 签名算法与官网前端保持一致，这里在渲染进程内完成请求，避免依赖 cookie 状态。
const HOME_URL = 'https://www.kuwo.cn/'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

let session = null
let pendingSession = null

const calcSecret = (value, name) => {
  if (!value || !name) return null
  let n = ''
  for (let i = 0; i < name.length; i++) n += name.charCodeAt(i).toString()
  const o = Math.floor(n.length / 5)
  const r = parseInt(n.charAt(o) + n.charAt(2 * o) + n.charAt(3 * o) + n.charAt(4 * o) + n.charAt(5 * o))
  const c = Math.ceil(name.length / 2)
  const l = Math.pow(2, 31) - 1
  if (r < 2) return null
  let d = Math.round(1e9 * Math.random()) % 1e8
  n += d
  while (n.length > 10) n = (parseInt(n.substring(0, 10)) + parseInt(n.substring(10, n.length))).toString()
  n = (r * n + c) % l
  let h = ''
  for (let i = 0; i < value.length; i++) {
    const f = parseInt(value.charCodeAt(i) ^ Math.floor((n / l) * 255))
    h += f < 16 ? '0' + f.toString(16) : f.toString(16)
    n = (r * n + c) % l
  }
  d = d.toString(16)
  while (d.length < 8) d = '0' + d
  return h + d
}

const parseSession = headers => {
  const raw = headers?.['set-cookie']
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : []
  for (const cookie of cookies) {
    const match = /^(Hm_Iuvt_[^=;]+)=([^;]+)/.exec(String(cookie))
    if (!match) continue
    const [, name, value] = match
    const secret = calcSecret(value, name)
    if (secret) return { name, value, secret }
  }
  return null
}

const getSession = async(force = false) => {
  if (!force && session) return session
  if (!force && pendingSession) return pendingSession
  const task = (async() => {
    const { statusCode, headers } = await httpFetch(HOME_URL, {
      method: 'get',
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      timeout: 15000,
    }).promise
    if (statusCode !== 200) throw new Error('获取酷我签名失败')
    const parsed = parseSession(headers)
    if (!parsed) throw new Error('获取酷我签名失败')
    session = parsed
    return parsed
  })()
  pendingSession = task
  try {
    return await task
  } finally {
    // eslint-disable-next-line require-atomic-updates
    pendingSession = null
  }
}

export const kwWebApi = async(path, params = {}, retry = 1) => {
  const current = await getSession()
  const query = new URLSearchParams({
    ...params,
    httpsStatus: '1',
    reqId: `${Date.now()}${Math.floor(Math.random() * 1000)}`,
    plat: 'web_www',
    from: '',
  }).toString()
  const url = `https://www.kuwo.cn${path}?${query}`
  const { statusCode, body } = await httpFetch(url, {
    method: 'get',
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.kuwo.cn/',
      Cookie: `${current.name}=${current.value}`,
      csrf: current.secret,
      Secret: current.secret,
    },
    timeout: 15000,
  }).promise
  let data = body
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      data = null
    }
  }
  if ((statusCode !== 200 || data?.code !== 200) && retry > 0) {
    session = null
    return kwWebApi(path, params, retry - 1)
  }
  if (statusCode !== 200) throw new Error('酷我接口请求失败')
  if (data?.code !== 200) throw new Error(data?.msg || '酷我接口请求失败')
  return data.data
}

export const resetKuwoSession = () => {
  session = null
}
