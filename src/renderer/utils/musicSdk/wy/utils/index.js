import { httpFetch } from '../../../request'
import { eapi } from './crypto'

// 网易 eapi 必须走 https：明文 http 会被 307 重定向到 https，多一次 RTT
// 且请求体必须是 urlencoded 的 `params=...`，不能交给 needle 的 form 选项
// （form 选项会与 json:false 语义冲突，导致 eapi 收到空 body、返回 0 字节）
export const eapiRequest = (url, data) => {
  const params = eapi(url, data).params

  return httpFetch('https://interface3.music.163.com/eapi/batch', {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
      origin: 'https://music.163.com',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `params=${encodeURIComponent(params)}`,
  })
}
