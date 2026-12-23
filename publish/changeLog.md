# LX-N Desktop `v3.0.2-strangers.2`

本版本基于 `v3.0.2` 制作，为 `Strangers1/lx-netease-music-desktop` 分支的独立发布版本。版本号采用 `上游版本-strangers.序号` 格式，避免与原版仓库的 Release/Tag 冲突。

## 本版本修复

### WebDAV 跨端同步修复
- 修复桌面端上传的 `themes.zip`、`images.zip` 使用 DEFLATE 压缩导致 LX-X 移动端自定义 ZIP 解析器无法识别、提示 `themes.zip 缺少 themes.json` 的问题；桌面端现改为移动端兼容的 STORE（不压缩、无数据描述符）格式生成 ZIP，并避免生成多余目录项。
- `themes.zip`、`images.zip` 上传时会合并云端已有的主题、字体与图片数据，不再用桌面端空数据覆盖手机端内容；若检测到云端旧压缩包格式不兼容，即使本地无主题/图片也会自动用 STORE 格式重新编码修复。
- WebDAV 上传前增加空内容保护：拒绝上传空文件；本地歌单、自定义音源、Cookie、下载任务为空时跳过对应文件上传，避免覆盖云端有效数据。
- 歌单上传会合并并保留云端 `playHistory`、`playStats`、`downloadTasks`；读取云端歌单失败或云端文件为空时中止覆盖；下载到空歌单/空压缩包时不再覆盖本地数据。
- 统一各 WebDAV 手动同步、自动同步入口的互斥状态，避免并发同步造成文件相互覆盖；空 Cookie 不再写入云端。

## 历史改动（继承自 `v3.0.2-strangers.1`）

### 高音质解析与播放
- 全面修复酷我、酷狗、QQ、网易云、咪咕等平台最高音质解析，支持 Master、Atmos 2.0、Atmos、Hi-Res、SQ 等档位。
- 补齐网易云歌单、专辑及歌曲详情的音质档位元数据，旧歌单会在同步/刷新后补全母带与全景声信息。
- 播放栏、播放详情页支持音质切换与当前音质显示；设置页音质统一使用标准英文名。

### 搜索、封面与列表
- 修复各平台搜索及列表缺失封面或破图问题；聚合搜索支持跨平台补齐封面；无封面音频使用干净的 `♪` 占位图。

### WebDAV 同步（对齐 LX-X 移动端）
- 设置项与移动端保持一致：自动同步、更新频率、七类同步选项，以及上传所选/下载所选。
- 云端文件格式对齐移动端：`playlists.json`、`settings.json`、`user_apis.json`、`download-tasks.json`、`cookies.json`、`themes.zip`、`images.zip`、`play-stats.json`。

## 下载说明
- `lx-music-desktop-netease-v3.0.2-strangers.2-x64-Setup.exe`：Windows x64 安装包。
- `lx-music-desktop-netease-v3.0.2-strangers.2-win_x64-green.7z`：Windows x64 绿色免安装版。

## 声明
本项目仅用于个人学习、研究与兴趣爱好使用，请在试用后 24 小时内删除，并支持正版音乐。项目与上游作者及任何音乐平台无关。