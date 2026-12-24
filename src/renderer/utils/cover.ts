export const getMusicCoverThumbnail = (url: string | null | undefined, source?: string, size = 160): string => {
  if (!url || /^data:|^blob:/.test(url)) return url ?? ''
  try {
    switch (source) {
      case 'wy': {
        const parsed = new URL(url.startsWith('//') ? `https:${url}` : url)
        parsed.searchParams.set('param', `${size}y${size}`)
        return parsed.toString()
      }
      case 'tx': {
        // QQ 专辑封面仅提供固定尺寸档位，小图统一使用 150x150
        const thumbSize = size <= 200 ? 150 : size
        return url.replace(/\/(T00[123])R\d+x\d+M000/g, (_, type) => `/${type}R${thumbSize}x${thumbSize}M000`)
      }
      case 'kw': {
        // http://img1.kuwo.cn/star/albumcover/500/s4s0/...jpg
        const thumbSize = size <= 160 ? 120 : size
        return url.replace(/\/(?:120|240|400|500|800|1000)\//, `/${thumbSize}/`)
      }
      case 'kg': {
        // http://imge.kugou.com/stdmusic/480/2023...jpg
        const thumbSize = size <= 160 ? 150 : size
        return url.replace(/\/stdmusic\/(?:120|150|240|400|480|500)\//, `/stdmusic/${thumbSize}/`)
      }
      default:
        return url
    }
  } catch {
    return url
  }
}
