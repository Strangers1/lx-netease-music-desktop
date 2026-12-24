import { autoUpdater } from 'electron-updater'
import { log, isWin } from '@common/utils'
import { mainOn } from '@common/mainIpc'
import { isExistWindow, sendEvent } from './index'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'

autoUpdater.logger = log
autoUpdater.autoDownload = false
// 固定使用本 fork 仓库的 Release，避免继续检查原仓库导致版本判断/下载失败
autoUpdater.setFeedURL({
  provider: 'github',
  owner: 'Strangers1',
  repo: 'lx-netease-music-desktop',
  releaseType: 'release',
})
// fork 版本号带有自定义 SemVer 预发布后缀（4.0.0-LX-N-plus.日期.序号），
// 而 Release Tag 为 LX-N-plus-日期-序号；关闭预发布通道匹配，直接读取 releases/latest + latest.yml
autoUpdater.allowPrerelease = false
// autoUpdater.forceDevUpdateConfig = true
// autoUpdater.autoDownload = false

// let isFirstCheckedUpdate = true

log.info('App starting...')

const UPDATE_REQUEST_TIMEOUT = 15_000
let isRequestTimeoutConfigured = false
let lastCheckIsManual = false

const configureUpdateRequestTimeout = () => {
  if (isRequestTimeoutConfigured) return
  const executor = (autoUpdater as any).httpExecutor
  if (!executor || typeof executor.request !== 'function') return
  const originalRequest = executor.request.bind(executor)
  executor.request = async(options: any, cancellationToken?: any, ...args: any[]) => {
    if (options && options.timeout == null) options.timeout = UPDATE_REQUEST_TIMEOUT
    const requestPromise = originalRequest(options, cancellationToken, ...args)
    if (!cancellationToken || typeof cancellationToken.cancel !== 'function') {
      return Promise.race([
        requestPromise,
        new Promise((_resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error('Update request timed out'))
          }, UPDATE_REQUEST_TIMEOUT)
          timer.unref?.()
        }),
      ])
    }
    // Electron net.request 不会触发 Node 的 socket 事件，electron-updater 自带的 socket 超时不会生效，
    // 这里通过取消令牌主动中止请求，避免网络异常时一直停留在“检查更新中”
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          cancellationToken.cancel()
        } catch {}
        reject(new Error('Update request timed out'))
      }, UPDATE_REQUEST_TIMEOUT)
      timer.unref?.()
      requestPromise.then((value: any) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }, (err: any) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      })
    })
  }
  isRequestTimeoutConfigured = true
}

interface WaitEvent {
  type: string
  info: any
}

const handleSendEvent = (action: WaitEvent) => {
  if (isExistWindow()) {
    setTimeout(() => { // 延迟发送事件，过早发送可能渲染进程还没启动完成
      sendEvent(action.type, action.info)
    }, 1000)
  }
}

export default () => {
  autoUpdater.on('checking-for-update', () => {
    log.info('Checking for update...')
  })
  autoUpdater.on('update-available', info => {
    lastCheckIsManual = false
    log.info('Update available.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_available, info })
  })
  autoUpdater.on('update-not-available', info => {
    lastCheckIsManual = false
    log.info('Update not available.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_not_available, info })
  })
  autoUpdater.on('error', err => {
    const isManual = lastCheckIsManual
    lastCheckIsManual = false
    const message = err?.message || String(err)
    log.warn('Error in auto-updater:', message)
    handleSendEvent({
      type: WIN_MAIN_RENDERER_EVENT_NAME.update_error,
      info: { message, isManual },
    })
  })
  autoUpdater.on('download-progress', progressObj => {
    let log_message = `Download speed: ${progressObj.bytesPerSecond}`
    log_message = `${log_message} - Downloaded ${progressObj.percent}%`
    log_message = `${log_message} (progressObj.transferred/${progressObj.total})`
    log.info(log_message)
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_progress, info: progressObj })
  })
  autoUpdater.on('update-downloaded', info => {
    lastCheckIsManual = false
    log.info('Update downloaded.')
    handleSendEvent({ type: WIN_MAIN_RENDERER_EVENT_NAME.update_downloaded, info })
  })

  mainOn<boolean>(WIN_MAIN_RENDERER_EVENT_NAME.update_check, ({ params }) => {
    lastCheckIsManual = params === true
    checkUpdate(params === true)
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.update_download_update, () => {
    lastCheckIsManual = false
    if (!autoUpdater.isUpdaterActive()) return
    void autoUpdater.downloadUpdate().catch((err) => {
      log.warn('Download update failed:', err?.message || err)
    })
  })

  mainOn(WIN_MAIN_RENDERER_EVENT_NAME.quit_update, () => {
    global.lx.isSkipTrayQuit = true

    setTimeout(() => {
      autoUpdater.quitAndInstall(true, true)
    }, 1000)
  })
}

const checkUpdate = (isManual = false) => {
  // 由于集合安装包中不包含win arm版，这将会导致arm版更新失败
  if (isWin && process.arch.includes('arm')) {
    lastCheckIsManual = false
    handleSendEvent({
      type: WIN_MAIN_RENDERER_EVENT_NAME.update_error,
      info: { message: 'unsupported platform', isManual },
    })
    return
  }
  configureUpdateRequestTimeout()
  autoUpdater.autoDownload = global.lx.appSetting['common.tryAutoUpdate']
  void autoUpdater.checkForUpdates().catch((err) => {
    log.warn('Check for update failed:', err?.message || err)
  })
}
