# LX-N Desktop `v3.0.2-strangers.1`

本版本基于 `v3.0.2` 制作，为 `Strangers1/lx-netease-music-desktop` 分支的独立发布版本。版本号采用 `上游版本-strangers.序号` 格式，避免与原版仓库的 Release/Tag 冲突。

## 主要改动

### 高音质解析与播放
- 全面修复酷我、酷狗、QQ、网易云、咪咕等平台最高音质解析，支持 Master、Atmos 2.0、Atmos、Hi-Res、SQ 等档位。
- 补齐网易云歌单、专辑及歌曲详情的音质档位元数据，旧歌单会在同步/刷新后补全母带与全景声信息。
- 重复添加歌曲时合并封面、专辑及 `_qualitys` 各档位详情，避免旧缓存导致音质显示不同步。
- 播放栏、播放详情页支持音质切换与当前音质显示；修复下载队列、播放列表弹层、歌词时间戳等问题。
- 设置页音质统一使用标准英文名（`Master / Atmos 2.0 / Atmos / Hi-Res / SQ / HQ / 128K` 等），按音源设置的平台名称与下拉框对齐。

### 搜索、封面与列表
- 修复酷狗、酷我、咪咕、QQ 搜索及列表界面缺失封面或 404 破图问题。
- 聚合搜索支持同歌名、同歌手跨平台补齐封面；单平台搜索也会在需要时自动查询备用平台封面。
- 封面统一转为 HTTPS；完全无封面的极少数音频使用干净的 `♪` 占位图，不再显示破图。
- 修复酷我高音质解析、聚合音源音质降级、播放列表开关及封面懒加载问题。

### WebDAV 同步（对齐 LX-X 移动端）
- 设置项与移动端保持一致：自动同步、更新频率（实时/每次启动/每天/每周）、歌单/听歌统计/下载记录/设置与自定义音源/主题/导入的图片/Cookie。
- 支持“上传所选 / 下载所选”，同时兼容原有同步入口。
- 云端文件格式对齐移动端：`playlists.json`、`settings.json`、`user_apis.json`、`download-tasks.json`、`cookies.json`、`themes.zip`、`images.zip`、`play-stats.json`。
- 桌面端已支持 `themes.zip` 与 `images.zip` 的真实打包上传与解析恢复；`play-stats.json` 会保留移动端云端数据不被覆盖。
- 自动同步仅在明确开启“自动同步”后生效，避免升级后误触发自动上传。

## 下载说明
- `lx-music-desktop-netease-v3.0.2-strangers.1-x64-Setup.exe`：Windows x64 安装包。
- `lx-music-desktop-netease-v3.0.2-strangers.1-win_x64-green.7z`：Windows x64 绿色免安装版。

## 声明
本项目仅用于个人学习、研究与兴趣爱好使用，请在试用后 24 小时内删除，并支持正版音乐。项目与上游作者及任何音乐平台无关。