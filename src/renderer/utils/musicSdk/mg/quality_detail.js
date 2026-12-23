import musicSearch from './musicSearch'

export const getQualityDetail = async songInfo => {
  const keyword = [songInfo?.name, songInfo?.singer].filter(Boolean).join(' ').trim()
  if (!keyword) throw new Error('获取音质信息失败')
  const res = await musicSearch.search(keyword, 1, 10)
  const list = res?.list || []
  const copyrightId = String(songInfo?.copyrightId ?? '')
  const songId = String(songInfo?.songmid ?? songInfo?.songId ?? '')
  const found = list.find(item => copyrightId && String(item.copyrightId) === copyrightId) ||
    list.find(item => songId && String(item.songmid) === songId) ||
    list.find(item => item.name === songInfo?.name && item.singer === songInfo?.singer)
  if (!found?.types?.length) throw new Error('获取音质信息失败')
  return {
    types: found.types,
    _types: found._types || {},
  }
}

export default {
  getQualityDetail,
}
