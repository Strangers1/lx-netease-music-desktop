
import { httpFetch } from '../../../request'
import { zzcSign } from './crypto'

export const getMobileComm = (overrides = {}) => ({
  ct: '11',
  cv: '14090508',
  v: '14090508',
  tmeAppID: 'qqmusic',
  phonetype: 'EBG-AN10',
  deviceScore: '553.47',
  devicelevel: '50',
  newdevicelevel: '20',
  rom: 'HuaWei/EMOTION/EmotionUI_14.2.0',
  os_ver: '12',
  OpenUDID: '0',
  OpenUDID2: '0',
  QIMEI36: '0',
  udid: '0',
  chid: '0',
  aid: '0',
  oaid: '0',
  taid: '0',
  tid: '0',
  wid: '0',
  uid: '0',
  sid: '0',
  modeSwitch: '6',
  teenMode: '0',
  ui_mode: '2',
  nettype: '1020',
  v4ip: '',
  ...overrides,
})

export const signRequest = async(data) => {
  // console.log(data)
  const sign = await zzcSign(JSON.stringify(data))
  // console.log('sign', sign)
  return httpFetch(`https://u.y.qq.com/cgi-bin/musics.fcg?sign=${sign}`, {
    method: 'post',
    headers: {
      'User-Agent': 'QQMusic 14090508(android 12)',
    },
    body: data,
  }).promise
}
