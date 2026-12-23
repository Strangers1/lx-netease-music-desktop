import musicSearch from './musicSearch'

export const getQualityDetail = async songInfo => {
  const keyword = [songInfo?.name, songInfo?.singer].filter(Boolean).join(' ').trim()
  if (!keyword) throw new Error('获取音质信息失败')
  const res = await musicSearch.search(keyword, 1, 10)
  const targetId = String(songInfo?.songmid ?? '')
  const found = (res?.list || []).find(item => String(item.songmid) === targetId) ||
    (res?.list || []).find(item => item.name?.toLowerCase() === String(songInfo?.name || '').toLowerCase())
  if (!found?.types?.length) throw new Error('获取音质信息失败')
  return {
    types: found.types,
    _types: found._types || {},
  }
}

export default {
  getQualityDetail,
}
