# LX-N-plus-20261223-1（内部 SemVer：`4.0.0-LX-N-plus.20261223.1`）

本版本为 `Strangers1/lx-netease-music-desktop` 个人 fork 的独立发布版本。版本号采用 `LX-N-plus-日期-序号` 格式，内部构建/更新版本使用合法 SemVer `4.0.0-LX-N-plus.日期.序号`，避免与原仓库及历史版本冲突，同时兼容 electron-builder / electron-updater 的版本校验与自动更新比较。

## 本版本修复

### 1. WebDAV 同步（桌面端与 LX-X 移动端对齐）
- 移除桌面端不存在的「听歌统计」同步选项及相关开关、类型、文案与 `play-stats.json` 读写逻辑；桌面端不再下载、上传或覆盖 `play-stats.json`，同时在上传 `playlists.json` 时继续完整保留移动端写入的 `playHistory`、`playStats` 字段，以及 `downloadTasks`。
- 修复桌面端收藏/歌单无法可靠同步到 LX-X 手机端的问题：
  - 桌面端上传 `playlists.json` 前会读取云端歌单并与本地歌单取并集（保留双方独有的歌单、收藏与歌曲，按歌曲 ID 去重），同时把云端新增歌单合并回本地，避免上传时覆盖手机端歌单，也避免手机端列表在桌面端丢失。
  - 为 `userList` 中每个歌单补齐移动端识别的 `origin` 字段（`collected` / `created`），修复手机端恢复后把平台收藏歌单识别为自建歌单的问题；生成的 `playlists.json` 已通过 LX-X 移动端 `validateListBackup` 校验。
  - 针对 LX-X 移动端自动同步仅上传本地数据、会把桌面端收藏歌单重新覆盖回旧列表的问题：桌面端运行期间每 15 秒通过轻量 `PROPFIND` 检查云端 `playlists.json` 元信息变化，检测到被手机端覆盖或发生变更后自动将双方歌单合并（并同步合并回本地）后回写云端，持续保持两端收藏歌单不丢失。
  - 手动上传歌单与自动上传、旧版列表同步上传路径均接入同样的并集合并逻辑；云端读取失败时中止上传，避免空/异常数据覆盖。
- 上传 `settings.json` 前读取并合并云端已有设置：桌面端已有设置项使用本地值更新，移动端专有设置键（如 `sync.webdav.syncPlayStats`、`sync.webdav.uploadPath` 等）完整保留，不再被桌面端整文件覆盖；下载应用云端设置时只应用桌面端实际存在的设置项，并将 Cookie、WebDAV 账号密码等敏感字段排除在 `settings.json` 之外。
- 保留上一版本的移动端兼容 STORE 格式 `themes.zip` / `images.zip`、空文件保护、拒绝空内容上传、云端数据合并及并发同步互斥保护。

### 2. 优先播放音质与播放栏显示/实际播放不一致
- 播放栏与播放详情页的音质显示改为跟随当前实际播放资源记录的音质（`playedMusicQuality`），仅在 URL 解析/切换成功后更新，切歌或解析失败不会再错误显示未生效的档位。
- 在设置页修改「优先播放的音质」或「按音源优先音质」时，正在播放/已加载的当前歌曲会自动重新获取新音质资源并在原进度继续播放（保持原播放/暂停状态）；若该歌曲不支持目标档位则按原有向下兼容规则处理，不会只改显示不改实际音频。
- 手动点击音质菜单切换音质仍会保留播放进度、播放状态并同步设置；切换失败时保持原音频与显示，不产生错位。
- `getMusicUrl` 全链路透传实际解析出的音质（含缓存命中、网易云 Cookie 路径与 SDK 返回音质），保证播放栏显示与实际音频一致。

### 3. 自动更新地址切换为本 fork 仓库
- 自动更新启动时显式设置 GitHub feed 为 `Strangers1/lx-netease-music-desktop`，不再依赖旧的 `app-update.yml` 中指向原仓库 `souvenp/lx-netease-music-desktop` 的配置；修复启动日志中出现原仓库 `No published versions on GitHub` 的问题。
- 软件包 `repository`、`bugs`、`homepage` 同步更新为本 fork 地址；安装包与部署目录生成的更新配置统一指向本仓库的 Release。
- 使用本仓库的 Release 判断版本并进行自动更新，更新版本号格式采用 `LX-N-plus-日期-序号`（Release Tag），内部 SemVer 保证版本比较正确。
- 修复自定义 SemVer 预发布版本号（`4.0.0-LX-N-plus.日期.序号`）与自定义 Release Tag 在 electron-updater 预发布通道匹配失败导致 `No published versions on GitHub` 的问题：显式关闭 `allowPrerelease`，改为读取本仓库 `releases/latest` 与 `latest.yml`，已在客户端启动日志中验证可正确读取到 `4.0.0-LX-N-plus.20261223.1`。

### 4. Releases 清理与重新构建发布
- 删除此前 GitHub 上的全部历史 Releases，在本版本修复完成后重新构建并发布。
- 发布资产包含 Windows x64 安装包、绿色免安装版、blockmap 与 `latest.yml` 更新描述文件。

## 发布前验证摘要
- `npm run lint` 通过，`npm run build`、`npm run pack:dir` 构建成功。
- 使用独立便携数据目录 + 本地 Mock WebDAV 实测：无 0 字节 PUT；`play-stats.json` 未被读取或写入；桌面端上传歌单包含本地 16 个收藏/自建歌单 + 手机端 2 个歌单（共 18 个 `userList`），全部带合法 `origin`，通过 LX-X 移动端 `validateListBackup` 校验；云端 `playHistory`、`playStats`、`downloadTasks` 保留；桌面端本地数据库成功导入手机端歌单。
- 模拟手机端自动上传覆盖云端歌单（写入仅含 2 个手机歌单的 `playlists.json`）实测：桌面端 15 秒内自动感知云端变化，重新上传包含手机端 + 桌面端全部 18 个歌单的并集，且不会产生重复上传循环。
- 设置同步实测：`settings.json` 保留移动端专有键，桌面端设置正常更新，Cookie/WebDAV 凭据未泄漏；本地配置中已移除 `sync.webdav.syncPlayStats`，WebDAV 设置页同步选项与移动端对齐（6 项：歌单、下载记录、设置与自定义音源、主题、导入的图片、Cookie）。
- 便携客户端 CDP 实机播放实测：播放中修改全局优先音质 `128k → 320k` 后，音频资源实际重新加载且播放栏徽标由 `128K → HQ`，播放不中断；继续修改按源（kg）优先音质 `320k → flac` 后，音频再次重新加载且徽标变为 `SQ`，播放栏显示与实际播放一致。

## 下载说明
- `lx-music-desktop-netease-4.0.0-LX-N-plus.20261223.1-x64-Setup.exe`：Windows x64 安装包。
- `lx-music-desktop-netease-4.0.0-LX-N-plus.20261223.1-win_x64-green.7z`：Windows x64 绿色免安装版。

## 声明
本项目仅用于个人学习、研究与兴趣爱好使用，请在试用后 24 小时内删除，并支持正版音乐。项目与上游作者及任何音乐平台无关。