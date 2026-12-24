<p align="center"><a href="https://github.com/Strangers1/lx-netease-music-desktop"><img width="200" src="./doc/images/icon.png" alt="LX-N logo"></a></p>

<h1 align="center">LX-N 桌面版</h1>

<p align="center">
  <a href="https://github.com/Strangers1/lx-netease-music-desktop/releases"><img src="https://img.shields.io/github/release/Strangers1/lx-netease-music-desktop" alt="Release version"></a>
  <a href="https://github.com/Strangers1/lx-netease-music-desktop/actions/workflows/release.yml"><img src="https://github.com/Strangers1/lx-netease-music-desktop/workflows/Build/badge.svg" alt="Build status"></a>
  <a href="https://github.com/Strangers1/lx-netease-music-desktop/actions/workflows/beta-pack.yml"><img src="https://github.com/Strangers1/lx-netease-music-desktop/workflows/Build%20Beta/badge.svg" alt="Build status"></a>
  <a href="https://electronjs.org/releases/stable"><img src="https://img.shields.io/github/package-json/dependency-version/Strangers1/lx-netease-music-desktop/master/electron/master" alt="Electron version"></a>
  <!-- <a href="https://github.com/Strangers1/lx-netease-music-desktop/releases"><img src="https://img.shields.io/github/downloads/Strangers1/lx-netease-music-desktop/latest/total" alt="Downloads"></a> -->
  <a href="https://github.com/Strangers1/lx-netease-music-desktop/tree/master"><img src="https://img.shields.io/github/package-json/v/Strangers1/lx-netease-music-desktop/master" alt="Branch version"></a>
  <!-- <a href="https://github.com/Strangers1/lx-netease-music-desktop/blob/master/LICENSE"><img src="https://img.shields.io/github/license/Strangers1/lx-netease-music-desktop" alt="License"></a> -->
</p>

<!-- [![GitHub release][1]][2]
[![Build status][3]][4]
[![GitHub Releases Download][5]][6]
[![dev branch][7]][8]
[![GitHub license][9]][10] -->

<!-- [1]: https://img.shields.io/github/release/souvenp/lx-netease-music-desktop
[2]: https://github.com/souvenp/lx-netease-music-desktop/releases
[3]: https://ci.appveyor.com/api/projects/status/flrsqd5ymp8fnte5?svg=true
[4]: https://ci.appveyor.com/project/souvenp/lx-netease-music-desktop
[5]: https://img.shields.io/github/downloads/souvenp/lx-netease-music-desktop/latest/total
[5]: https://img.shields.io/github/downloads/souvenp/lx-netease-music-desktop/total
[6]: https://github.com/souvenp/lx-netease-music-desktop/releases
[7]: https://img.shields.io/github/package-json/v/souvenp/lx-netease-music-desktop/master
[8]: https://github.com/souvenp/lx-netease-music-desktop/tree/master
[9]: https://img.shields.io/github/license/souvenp/lx-netease-music-desktop
[10]: https://github.com/souvenp/lx-netease-music-desktop/blob/master/LICENSE -->

<p align="center">一个基于 Electron & Vue 开发的音乐软件</p>

## 说明

所用技术栈：

- Electron 30+
- Vue 3

已支持的平台：

- Linux
- macOS
- Windows 7 及以上

*移动版项目地址：https://github.com/lyswhut/lx-music-mobile*

*LX-N 项目基于 LX Music 桌面版二次开发，增加网易云相关能力。*

## 个人修改版说明与免责声明

本仓库是 [souvenp/lx-netease-music-desktop](https://github.com/souvenp/lx-netease-music-desktop) 的个人兴趣 fork（当前地址：[Strangers1/lx-netease-music-desktop](https://github.com/Strangers1/lx-netease-music-desktop)），所有改动仅用于个人学习、技术研究与自用交流，并非官方版本，与原项目作者及任何音乐平台均无隶属或合作关系。

- 本项目不内置音乐源、不托管音频内容，也不提供任何绕过付费、版权保护或平台限制的破解服务；播放与下载均依赖使用者自行配置的音源返回的在线链接。
- 请勿将本项目用于商业用途、批量分发、公开传播或任何违反当地法律法规、平台服务条款的行为；使用前请自行确认所在地法律要求。
- 因使用或无法使用本项目产生的版权、账号、数据、设备及法律风险均由使用者自行承担；如喜欢相关音乐，请支持正版。
- 原项目自带的 Apache License 2.0 许可及下方「项目协议」继续适用；本说明不替代原协议，如存在冲突以原协议及适用法律为准。

## 本 fork 的改动与增强

以下内容为当前 fork 相对上游版本的主要改动，便于自行构建和排查问题：

### 音质等级与音源适配

- 扩展音质档位，支持 `master`（超清母带）、`atmos_plus`（沉浸环绕声）、`atmos`（高清臻音）、`hires / flac24bit`（高解析无损）以及原有 `flac / wav / ape / 320k / 192k / 128k` 等档位，并兼容新旧音质命名。
- 新增网易云、酷狗、QQ、酷我音质详情查询模块，用于补齐搜索、歌单和播放歌曲中的高音质档位信息。
- 酷我搜索、歌单、榜单、专辑解析补齐 `20900 → master`、`20501 → atmos_plus`、`20201 → atmos`、`4000 → hires` 档位，并补全搜索与歌单封面；对于旧歌单中缺少高音质元数据的酷我歌曲，打开音质菜单或播放时会按需搜索补全并回写歌单。
- 扩展自定义音源（用户 API）的 preload 适配：支持 `qs / git` 等扩展来源、高音质声明、对象形式链接返回以及 `ekey`、`spade_a`、`kid`、`format` 等字段透传。
- 新增播放栏与播放详情页「音质切换」按钮，按钮直接显示当前音质徽标（如 Master、Atmos 2.0、Atmos、Hi-Res、SQ、HQ、128K）；菜单展示当前歌曲可用档位及文件大小，悬停时自动补全音质详情。
- 音质遵循“所选档位向下兼容”：若全局设置为高解析无损（`hires`），酷我歌曲只有母带（`master`）和 SQ（`flac`）时会回退到 SQ；想播放母带请在设置中选择「臻品母带 / master」或在播放栏音质菜单中手动点击 MASTER。
- 切换音质时禁止静默切换到其他音源，切换过程保持播放进度与播放/暂停状态，并同步更新全局音质及各音源优先音质设置。
- 设置页新增各音源优先播放音质设置；下载弹窗和批量下载弹窗支持列出全部可用音质档位与文件大小。
- 播放栏/播放详情页的音质显示跟随当前实际播放资源；在设置页修改优先播放音质或按音源优先音质时，正在播放的歌曲会自动重新加载到新档位并保持播放进度，修复“显示已切换但实际仍播放旧音质”的问题。

### 搜索与歌单

- 网易云搜索切换新接口并保留旧接口回退，搜索结果批量补全高音质档位。
- QQ 搜索在移动端接口失败时自动回退到 PC 端 `DoSearchForQQMusicDesktop` 接口。
- 歌曲匹配加入版本后缀过滤，减少伴奏、Live、Remix 等版本误匹配。
- 酷狗歌曲补齐 `albumAudioId`（MixSongID）并沿新旧歌曲信息转换链路传递。
- 修复酷狗 `chain`、`global_collection_id` 混合歌单链接解析；QQ 歌单补上推荐列表接口及原详情接口异常时的回退接口。

### 播放与下载体验

- 新增播放列表弹层：播放栏和播放详情页均可打开，支持查看队列、双击播放、单曲移除、清空播放列表（二次确认）、保存为歌单以及拖拽排序；下载列表播放时以只读方式展示队列。
- 列表与播放栏统一音质标签和徽标显示，并补充简体中文、繁体中文、英文文案。
- 修复已完成下载任务在本地文件被手动删除后无法重新下载的问题。
- 修复歌词两位/三位毫秒时间解析；网易云歌词 JSON 时间轴补齐毫秒位数。

### 稳定性与同步

- 请求层对连接重置类错误自动重试一次；WebDAV 增加请求超时和 `423 Locked` 线性退避重试。
- WebSocket 同步客户端开启 `followRedirects`，改善反向代理或重定向环境下的连接。
- WebDAV 同步与 LX-X 移动端保持一致：使用 `playlists.json`（兼容读取旧 `lists.json`）、`settings.json`、`user_apis.json`、`download-tasks.json`、`cookies.json`、`themes.zip`、`images.zip`，其中 `themes.zip` / `images.zip` 采用移动端可解析的 STORE 模式 ZIP 并自动合并云端已有资源。
- 桌面端不再提供不存在的「听歌统计」同步选项，也不会读写或覆盖 `play-stats.json`；上传歌单时与云端取并集并补齐移动端 `origin` 字段、保留 `playHistory`/`playStats`/`downloadTasks`；桌面端运行期间每 15 秒用轻量 `PROPFIND` 检查云端歌单，检测到被 LX-X 自动同步覆盖时自动合并双方歌单并回写；上传设置时保留移动端专有设置键，下载设置时只应用桌面端存在的键并过滤敏感字段。
- 自动更新固定检查 `Strangers1/lx-netease-music-desktop` 的 Releases，不再使用原仓库更新地址；fork 版本号采用 `LX-N-plus-日期-序号` 的 Release 命名（内部 SemVer `4.0.0-LX-N-plus.日期.序号`）。

### 构建说明

- 安装依赖：`npm install`
- 生成资源与主/渲染进程构建：`npm run build`
- 生成 Windows 免安装目录：`npm run pack:dir`（输出到 `build/win-unpacked`）

软件变化请查看[更新日志](https://github.com/Strangers1/lx-netease-music-desktop/blob/master/CHANGELOG.md)。

软件下载请查看 [GitHub Releases](https://github.com/Strangers1/lx-netease-music-desktop/releases)。

使用常见问题请参阅[桌面版常见问题](https://lyswhut.github.io/lx-music-doc/desktop/faq)。

目前本项目的发布地址为 [**GitHub Releases**](https://github.com/Strangers1/lx-netease-music-desktop/releases)，其他渠道均为第三方转载发布，与本项目无关！

为了提高使用门槛，本软件内的默认设置、UI 操作不以新手友好为目标，所以使用前建议先根据你的喜好浏览调整一遍软件设置，阅读一遍[音乐播放列表机制](https://lyswhut.github.io/lx-music-doc/desktop/faq/playlist)及[可用的鼠标、键盘快捷操作](https://lyswhut.github.io/lx-music-doc/desktop/faq/hotkey)。

### Scheme URL 支持

从 v1.17.0 起支持 Scheme URL，可以使用此功能在浏览器等场景下调用 LX-N，我们开发了一个[油猴脚本](https://github.com/lyswhut/lx-music-script#readme)配套使用。

脚本安装地址：[LX-N 辅助脚本](https://greasyfork.org/zh-CN/scripts/438148)。

若你想自己调用 LX-N，可以参考文档「[Scheme URL 支持](https://lyswhut.github.io/lx-music-doc/desktop/scheme-url)」部分。

### 数据同步服务

从 v2.2.0 起，我们发布了一个独立的[数据同步服务](https://github.com/lyswhut/lx-music-sync-server#readme)。如果你有服务器，可以将其部署到服务器上作为私人多端同步服务使用，详情看该项目说明。

### 开放 API 支持

从 v2.7.0 起支持开放 API 服务。启用该功能后，将会在本地启动一个 HTTP 服务，提供播放器相关的接口供第三方软件调用，详情看文档「[开放 API 服务](https://lyswhut.github.io/lx-music-doc/desktop/open-api)」部分。

### 数据存储目录

默认情况下，软件的数据存储在：

- Linux：`$XDG_CONFIG_HOME/lx-music-desktop-netease` 或 `~/.config/lx-music-desktop-netease`
- macOS：`~/Library/Application Support/lx-music-desktop-netease`
- Windows：`%APPDATA%/lx-music-desktop-netease`

在 Windows 平台上，若程序文件夹中存在 `portable` 文件夹，则自动使用此文件夹作为数据存储文件夹（适用于 v1.17.0 及以上版本）。

## 用户界面

<p><img width="100%" src="./doc/images/app.png" alt="lx-music desktop UI"></p>

## 贡献代码

本项目欢迎 PR，但为了 PR 能顺利合并，需要注意以下几点：

- 对于添加新功能的 PR，建议在提交 PR 前先创建 Issue 进行说明，以确认该功能是否确实需要。
- 对于修复 bug 的 PR，请提供修复前后的说明及重现方式。
- 对于其他类型的 PR，则适当附上说明。

贡献代码步骤：

1. 参照[源码使用方法](https://lyswhut.github.io/lx-music-doc/desktop/use-source-code)设置开发环境；
2. 克隆本仓库代码并切换至 `dev` 分支进行开发；
3. 提交 PR 至 `dev` 分支。

## 源码使用方法

请参阅：<https://lyswhut.github.io/lx-music-doc/desktop/use-source-code>

## 项目协议

本项目基于 [Apache License 2.0](https://github.com/Strangers1/lx-netease-music-desktop/blob/master/LICENSE) 许可证发行，以下协议是对于 Apache License 2.0 的补充，如有冲突，以以下协议为准。

---

*词语约定：本协议中的“本项目”指 LX-N 桌面版项目；“使用者”指签署本协议的使用者；“官方音乐平台”指对本项目内置的包括酷我、酷狗、咪咕等音乐源的官方平台统称；“版权数据”指包括但不限于图像、音频、名字等在内的他人拥有所属版权的数据。*

### 一、数据来源

1.1 本项目的各官方平台在线数据来源原理是从其公开服务器中拉取数据（与未登录状态在官方平台 APP 获取的数据相同），经过对数据简单地筛选与合并后进行展示，因此本项目不对数据的合法性、准确性负责。

1.2 本项目本身没有获取某个音频数据的能力，本项目使用的在线音频数据来源来自软件设置内“自定义源”设置所选择的“源”返回的在线链接。例如播放某首歌，本项目所做的只是将希望播放的歌曲名、艺术家等信息传递给“源”，若“源”返回了一个链接，则本项目将认为这就是该歌曲的音频数据而进行使用，至于这是不是正确的音频数据本项目无法校验其准确性，所以使用本项目的过程中可能会出现希望播放的音频与实际播放的音频不对应或者无法播放的问题。

1.3 本项目的非官方平台数据（例如“我的列表”内列表）来自使用者本地系统或者使用者连接的同步服务，本项目不对这些数据的合法性、准确性负责。

### 二、版权数据

2.1 使用本项目的过程中可能会产生版权数据。对于这些版权数据，本项目不拥有它们的所有权。为了避免侵权，使用者务必在 **24 小时内** 清除使用本项目的过程中所产生的版权数据。

### 三、音乐平台别名

3.1 本项目内的官方音乐平台别名为本项目内对官方音乐平台的一个称呼，不包含恶意。如果官方音乐平台觉得不妥，可联系本项目更改或移除。

### 四、资源使用

4.1 本项目内使用的部分包括但不限于字体、图片等资源来源于互联网。如果出现侵权可联系本项目移除。

### 五、免责声明

5.1 由于使用本项目产生的包括由于本协议或由于使用或无法使用本项目而引起的任何性质的任何直接、间接、特殊、偶然或结果性损害（包括但不限于因商誉损失、停工、计算机故障或故障引起的损害赔偿，或任何及所有其他商业损害或损失）由使用者负责。

### 六、使用限制

6.1 本项目完全免费，且开源发布于 GitHub 面向全世界人用作对技术的学习交流。本项目不对项目内的技术可能存在违反当地法律法规的行为作保证。

6.2 **禁止在违反当地法律法规的情况下使用本项目。** 对于使用者在明知或不知当地法律法规不允许的情况下使用本项目所造成的任何违法违规行为由使用者承担，本项目不承担由此造成的任何直接、间接、特殊、偶然或结果性责任。

### 七、版权保护

7.1 音乐平台不易，请尊重版权，支持正版。

### 八、非商业性质

8.1 本项目仅用于对技术可行性的探索及研究，不接受任何商业（包括但不限于广告等）合作及捐赠。

### 九、接受协议

9.1 若你使用了本项目，即代表你接受本协议。

---

若对此有疑问请 mail to: lyswhut+qq.com (请将 `+` 替换为 `@`)
