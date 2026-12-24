import {
  onBeforeUnmount,
  watch,
} from '@common/utils/vueTools'
import { pause } from '@renderer/core/player/action'
import { dialog } from '@renderer/plugins/Dialog'
import { setMediaDeviceId } from '@renderer/plugins/player'
import { isPlay } from '@renderer/store/player/state'
import { appSetting, saveMediaDeviceId } from '@renderer/store/setting'

let isShowingTipAlert = false

export default () => {
  let prevDeviceLabel: string | null = null
  let prevDeviceId = ''
  let mediaDevicesApi: MediaDevices | null = null
  let isDeviceChangeListening = false

  const getDevices = async() => {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return devices.filter(({ kind }) => kind == 'audiooutput')
  }

  const getMediaDevice = async(deviceId: string) => {
    const devices = await getDevices()
    let device = devices.find(device => device.deviceId === deviceId)
    if (!device) {
      deviceId = 'default'
      device = devices.find(device => device.deviceId === deviceId)
    }

    if (!device && !devices.length && !isShowingTipAlert) {
      isShowingTipAlert = true
      void dialog({
        message: window.i18n.t('media_device__empty_device_tip'),
        confirmButtonText: window.i18n.t('ok'),
      }).finally(() => {
        isShowingTipAlert = false
      })
    }
    return device ? { label: device.label, deviceId: device.deviceId } : { label: '', deviceId: '' }
  }
  const setMediaDevice = async(deviceId: string, label: string) => {
    prevDeviceLabel = label
    // console.log(device)
    setMediaDeviceId(deviceId).then(() => {
      prevDeviceId = deviceId
      saveMediaDeviceId(deviceId)
    }).catch((err: any) => {
      console.log(err)
      setMediaDeviceId('default').finally(() => {
        prevDeviceId = 'default'
        saveMediaDeviceId('default')
      })
    })
  }

  const handleDeviceChange = (label: string) => {
    // console.log(device)
    // console.log(appSetting['player.isMediaDeviceRemovedStopPlay'], isPlay.value, label, prevDeviceLabel)
    if (label != prevDeviceLabel) {
      window.app_event.playerDeviceChanged()

      if (appSetting['player.isMediaDeviceRemovedStopPlay'] && isPlay.value) {
        window.lx.isPlayedStop = true
        pause()
      }
    }
  }

  const handleMediaListChange = async() => {
    const mediaDeviceId = appSetting['player.mediaDeviceId']
    const device = await getMediaDevice(mediaDeviceId)

    // 启动时未枚举设备（默认输出），首次设备变更只建立标签基线，避免误触发“设备被移除停止播放”
    if (prevDeviceLabel == null) prevDeviceLabel = device.label
    else handleDeviceChange(device.label)

    if (device.deviceId == mediaDeviceId) prevDeviceLabel = device.label
    else void setMediaDevice(device.deviceId, device.label)
  }

  // 只有真正需要访问音频输出设备时才初始化 mediaDevices 并监听设备变更，
  // 避免空闲启动阶段就触发 Chromium VideoCaptureService 常驻占用内存
  const ensureDeviceChangeListener = () => {
    if (isDeviceChangeListening) return
    const api = navigator.mediaDevices
    if (!api) return
    mediaDevicesApi = api
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    api.addEventListener('devicechange', handleMediaListChange)
    isDeviceChangeListening = true
  }

  // 仅在开始播放后按需枚举一次设备以建立标签基线，空闲启动时不触发 enumerateDevices
  let baselineTask: Promise<void> | null = null
  const ensureDeviceBaseline = async() => {
    if (prevDeviceLabel != null) return
    if (baselineTask) return baselineTask
    ensureDeviceChangeListener()
    baselineTask = getMediaDevice(appSetting['player.mediaDeviceId']).then(({ label }) => {
      if (prevDeviceLabel == null) prevDeviceLabel = label
    }).finally(() => {
      baselineTask = null
    })
    return baselineTask
  }

  watch(() => appSetting['player.mediaDeviceId'], (id) => {
    if (prevDeviceId == id) return
    ensureDeviceChangeListener()
    void getMediaDevice(id).then(async({ deviceId, label }) => setMediaDevice(deviceId, label))
  })

  watch(isPlay, (playing) => {
    if (playing) void ensureDeviceBaseline()
  }, { immediate: true })

  // 已保存自定义输出设备时仍需恢复该输出；默认设备保持浏览器默认输出，不在启动阶段枚举设备
  const savedMediaDeviceId = appSetting['player.mediaDeviceId']
  if (savedMediaDeviceId && savedMediaDeviceId != 'default') {
    ensureDeviceChangeListener()
    void getMediaDevice(savedMediaDeviceId).then(async({ deviceId, label }) => setMediaDevice(deviceId, label))
  } else {
    prevDeviceId = 'default'
    prevDeviceLabel = null
  }

  onBeforeUnmount(() => {
    if (!isDeviceChangeListening || !mediaDevicesApi) return
    mediaDevicesApi.removeEventListener('devicechange', handleMediaListChange)
    isDeviceChangeListening = false
    mediaDevicesApi = null
  })
}
