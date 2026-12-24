import { closeWindow } from './main'
import {
  getUserApis,
  getUserApisForSync,
  importApi as handleImportApi,
  overwriteUserApisForSync,
  removeApi as handleRemoveApi,
  setAllowShowUpdateAlert as saveAllowShowUpdateAlert,
} from './utils'
import { loadApi, setAllowShowUpdateAlert as setRendererEventAllowShowUpdateAlert, init } from './rendererEvent/rendererEvent'

let userApiId: string | null

export const getApiList = getUserApis
export const getApiDataForSync = getUserApisForSync
export const overwriteApiDataForSync = overwriteUserApisForSync

export const importApi = async(script: string): Promise<LX.UserApi.ImportUserApi> => {
  const result = {
    apiInfo: await handleImportApi(script),
    apiList: getUserApis(),
  }
  global.lx.event_app.user_apis_changed()
  return result
}
export const removeApi = async(ids: string[]): Promise<LX.UserApi.UserApiInfo[]> => {
  if (userApiId && ids.includes(userApiId)) {
    userApiId = null
    await closeWindow()
  }
  handleRemoveApi(ids)
  global.lx.event_app.user_apis_changed()
  return getUserApis()
}

export const setApi = async(id: string) => {
  if (userApiId) {
    userApiId = null
    await closeWindow()
  }
  const apiList = getUserApis()
  if (!apiList.some(a => a.id === id)) return
  userApiId ||= id
  await loadApi(id)
}

export const setAllowShowUpdateAlert = (id: string, enable: boolean) => {
  saveAllowShowUpdateAlert(id, enable)
  setRendererEventAllowShowUpdateAlert(id, enable)
  global.lx.event_app.user_apis_changed()
}


export * from './rendererEvent/rendererEvent'

export default () => {
  init()

  global.lx.event_app.on('main_window_close', () => {
    void closeWindow()
  })
}
