# FastSave

**简体中文** ｜ [English](README.en.md)

<p align="center"><img src="src-tauri/icons/icon.png" width="120" alt="FastSave"></p>

[![Release](https://img.shields.io/github/v/release/logicloop86/FastSave?label=version&color=2f6fed)](https://github.com/logicloop86/FastSave/releases)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-6f87a0)](#windows-与-macos-兼容性)
[![License: MIT](https://img.shields.io/badge/license-MIT-4c9f70)](LICENSE)

一个用 **Rust + [Tauri 2](https://tauri.app)** 写的跨平台下载器，当前版本 **0.4.6**。

它把三件事放进同一个窗口：**直链多线程分片下载**、**视频站点解析下载**、**浏览器资源嗅探**。界面是一张下载任务表：自绘标题栏下面是工具栏，左边是类别和分类，中间列出名称、大小、状态、进度、速度和剩余时间。底部状态栏显示任务数、总速度、下载目录和剩余空间。

源码与问题反馈：[github.com/logicloop86/FastSave](https://github.com/logicloop86/FastSave) · [Releases](https://github.com/logicloop86/FastSave/releases) · [Issues](https://github.com/logicloop86/FastSave/issues)

---

## 截图

<p align="center"><img src="docs/main.png" alt="FastSave 主界面：工具栏、左侧类别和任务表" width="100%"></p>

<p align="center"><em>主界面。进度条上是总进度，下载中的任务下面还有一排连接色条。示例任务是演示数据。</em></p>

<table>
<tr>
<td width="50%"><img src="docs/settings.png" alt="下载设置：目录、同时下载数、每任务连接数、全局限速"></td>
<td width="50%"><img src="docs/tray.png" alt="后台与托盘：关窗继续下载、开机自启、磁力接管"></td>
</tr>
<tr>
<td align="center"><em>下载设置：目录、并发、连接数与全局限速，改完立即生效</em></td>
<td align="center"><em>后台与托盘：关窗继续下载、开机自启、<code>magnet:</code> 接管</em></td>
</tr>
</table>

> 主界面截图对应当前任务表，示例任务是演示数据。设置页和托盘截图来自 v0.4.1，这两处结构没有改。

---

## 特色功能

- **一个窗口做完所有事**：工具栏负责添加、暂停、恢复、打开和删除；左侧按类别和分类筛选；任务表看进度。设置和回收站也在同一窗口里。
- **分片 1:1，同起同落**：片数 = 连接数（2–16，默认 8）。120 MB 文件配 8 条连接就是 8 片 × 15 MB，八段同时起跑同时收尾，不会「前八片先跑、后八片排队」。
- **三条通道自动选路**：支持 Range 的直链走 Rust 原生分片；磁力 / BT / 探测失败交给内置 aria2；视频站点交给 yt-dlp。前端只看到一个任务，通道由后端决定。
- **分片级断点续传**：每片按已写入字节续传，暂停再恢复不会重拉整段；应用重启后未完成任务自动置为暂停，点继续接着下。
- **失败自己爬起来**：单分片 0.6 秒起翻倍退避（封顶 10 秒、最多 200 次），整轮全挂再来两轮，状态会写「第 N 次中断，X 秒后自动重连」。
- **浏览器里的资源也能接**：Chrome 扩展把页面媒体地址 POST 到本地嗅探服务，按 URL 去重；「只提醒 / 先入队 / 直接开始」三种模式，只对 mp4、mkv、mp3、zip、iso 这类明确文件自动接手，`m3u8` / `m4s` / `ts` 分片永远只进列表。
- **关掉窗口也在下**：默认收进系统托盘继续跑，可选最小化也收起、开机自启、启动即隐藏；还能接管 `magnet:` 链接、单实例转发、`fastsave://` 协议拉起。
- **内核按需放置，缺了不崩**：aria2c / yt-dlp / ffmpeg 不进安装包，运行时按「bin 目录 → 随包 resources → PATH」查找，缺哪个就降级哪个，直链分片始终可用。
- **Windows 与 macOS 同一套体验**：Windows 自绘无边框标题栏，macOS 用系统红绿灯；`Ctrl+K` / `⌘K` 都能直接聚焦搜索。
- **版本与更新内建**：标题栏显示真实版本号。「关于」页读 GitHub Releases，有新版本时列出更新说明和下载入口。

---

## 下载安装（免编译）

正式安装包在 [GitHub Releases](https://github.com/logicloop86/FastSave/releases) 发布。运行应用不需要 Rust 或 Node。

| 平台 | 安装包 | 体积 | 系统要求 |
| --- | --- | --- | --- |
| Windows 10 / 11（x64） | `FastSave_0.4.6_x64-setup.exe`（NSIS） | 约 2 MB | 需要 WebView2（Win11 自带；Win10 安装器会引导补齐） |
| macOS（Apple Silicon + Intel） | `FastSave_0.4.6_universal.dmg` | 以发布页为准 | 在 Finder 中打开 DMG，把 FastSave 拖进「应用程序」 |

**Windows 安装**

安装向导可以选择「仅为我安装」或「为所有用户安装」。装到 `Program Files` 时会向 Windows 申请管理员权限；安装器在复制文件前会检查目标目录是否可写，目录里已有 FastSave 时会先问是否覆盖（下载记录和设置保留）。覆盖安装前请从系统托盘退出 FastSave，避免文件被占用。

**macOS 安装**

打开 DMG，把 `FastSave.app` 拖进「应用程序」。首次启动会被 Gatekeeper 拦，右键 →「打开」放行，或执行：

```bash
xattr -dr com.apple.quarantine /Applications/FastSave.app
```

**外部内核不在安装包里**

安装包只含应用本体。下面三个可执行文件按需放进内核目录，直链多线程下载不需要它们：

- Windows：`%APPDATA%\FastSave\bin\`
- macOS：`~/Library/Application Support/FastSave/bin/`

| 文件 | 用途 | 缺失后果 |
| --- | --- | --- |
| `aria2c` | 磁力 / BT / 不支持 Range 的直链 | 这几类任务不可用，直链分片照常 |
| `yt-dlp` | YouTube / B 站等视频站点解析 | 视频站点无法解析，直链照常 |
| `ffmpeg` + `ffprobe` | 抽帧缩略图、音画合并、时长与编码角标 | 不显示缩略图、不合并音画 |

macOS 可以 `brew install aria2 yt-dlp ffmpeg`；Windows 从各自 release 页下载 exe 放进 bin 目录。查找顺序见[外部依赖](#外部依赖aria2c--yt-dlp--ffmpeg)。

> Windows 安装包未做 Authenticode 签名，macOS 安装包未做 Apple 公证，系统可能显示安全提示（SmartScreen「更多信息 → 仍要运行」）。

---

## 目录

- [截图](#截图)
- [特色功能](#特色功能)
- [功能](#功能)
- [下载引擎：三条通道](#下载引擎三条通道)
- [界面结构](#界面结构)
- [技术架构](#技术架构)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [外部依赖（aria2c / yt-dlp / ffmpeg）](#外部依赖aria2c--yt-dlp--ffmpeg)
- [Windows 与 macOS 兼容性](#windows-与-macos-兼容性)
- [Chrome 嗅探扩展](#chrome-嗅探扩展)
- [本地嗅探接口](#本地嗅探接口)
- [数据目录、端口与快捷键](#数据目录端口与快捷键)
- [已知限制](#已知限制)
- [更新日志](#更新日志)
- [开发路线](#开发路线)
- [致谢](#致谢)
- [作者与许可](#作者与许可)

---

## 功能

### 下载

- **多线程 Range 分片**：先 `HEAD` 探 `Content-Length` 与 `Accept-Ranges`（拿不到就补一次 `Range: bytes=0-0`），再按「片数 = 连接数」切分。连接数 2–16，默认 8；所有分片同时起跑、同时收尾。
- **断点续传**：每个分片按已写入的字节续传。暂停后恢复不会重拉整段；应用重启后未完成的分片任务会置为暂停，点继续接着下。
- **失败自动重连**：单个分片失败按 0.6 秒起翻倍退避（封顶 10 秒，最多 200 次）；整轮分片全挂时任务级退避 3 秒 / 5 秒再来两轮；yt-dlp 任务自动重来两次（3 秒 / 5 秒）。状态会写「第 N 次中断，X 秒后自动重连」或「X 秒后重试 · 原因」。
- **同链接去重**：队列里已有且未删除、未出错的同一 URL 不会重复建任务。
- **任务生命周期**：暂停 / 继续 / 全部开始 / 全部暂停 / 删除进回收站 / 还原 / 彻底删除 / 清空已完成；失败或已完成的任务可以重新下载。
- **全局限速**：令牌桶跨任务共享，设置里填 0 为不限速。
- **磁盘统计**：状态栏实时读取下载目录所在磁盘的可用空间。
- **类型图标**：任务表按视频、音频、文件显示图标。ffmpeg / ffprobe 仍负责抽帧、合并音画和读取时长、分辨率、编码；缺了只是没有这些附加信息，下载照常。

### 视频与网页视频

- 点「添加 URL」打开「新建下载」。粘贴或输入地址后点「识别」：普通文件给出文件名和大小，网页视频列出清晰度，也可以改这次的连接数。保存位置可以只改这一次。「开始下载」立刻开始，「稍后下载」先放进列表并暂停。
- HLS、DASH 和新建的 YouTube 任务按每任务连接数并发拉分片（`--concurrent-fragments`），再由 ffmpeg 合并音画。实际并发受片数与源站限制。
- **YouTube 需要的 JS 运行时**：新版 yt-dlp 解 YouTube 签名需要 deno（或 node）。Windows 首次启动会自动把 deno 下到 bin 目录（约 45 MB，走系统代理，失败就跳过），调用 yt-dlp 时显式带 `--js-runtimes`。macOS 需要自行安装 `deno` 或在 PATH 里放 `node`。
- 下载中的进度是一条总进度，百分比写在条上。有两个及以上连接时，下面再排一排色条：绿色是已完成，蓝色是正在接收，灰色是还没开始，出错的一段会标红。已完成和文件已删除的任务不再显示这排色条。

### 资源嗅探

- 本地嗅探服务监听 `127.0.0.1:17890`，Chrome 扩展把页面里的媒体地址 POST 过来，按 URL 去重后进入「资源嗅探」页。
- 左侧「类别」里有「嗅探」，并显示未处理数量。任务表上方仍会出提示条「扩展嗅探到 N 个资源，等你确认」，可以「全部加入」或「这批先忽略」。
- 三种处理模式（设置 → 资源嗅探）：
  - **只提醒我**：只进列表，点了才下（默认）。
  - **先入队不下载**：自动建任务但先暂停，等你开始。
  - **直接开始**：自动建任务并立刻下载。
- 自动接手只针对扩展名明确的文件（mp4 / mkv / mp3 / flac / zip / pdf / iso 等）；网页、图片、`m3u8` / `m4s` / `ts` 分片永远只进列表，避免拉回一堆碎片。

### 后台与系统集成

- **系统托盘**：关掉窗口默认收进托盘继续下载；可选「最小化也收进托盘」「启动后直接待在托盘」。托盘菜单有显示主窗口、全部开始、全部暂停、退出。
- **开机自启**和**接管 `magnet:` 链接**（在别处双击磁力链直接交给 FastSave）。这两项目前只有 Windows 生效，macOS 上开关不产生系统级注册。
- **单实例**：第二次启动不会开出第二个窗口，链接转交给已运行的实例。
- **`fastsave://` 协议**：扩展在主程序没开时点「下载当前视频」，用协议把应用拉起来并直接开始任务。
- **剪贴板历史**：保留最近 8 条从剪贴板读到的链接。点标题栏的剪贴板按钮，再点一条就能填进新建下载。
- **检查更新**：读取 GitHub Releases 的最新版本（6 小时缓存）。有新版本时「关于」页列出更新说明和下载入口。标题栏只显示当前版本。
- **组件状态**：设置里显示 aria2c / yt-dlp / ffmpeg 的实际版本，yt-dlp 支持一键 `-U` 自更新。

### 界面

- 标题栏：品牌与真实版本号、剪贴板、窗口按钮。Windows 用无边框自绘标题栏（拖动、最大化、关闭都在应用内），不用系统标题栏，也没有「任务 / 文件」一类应用菜单。macOS 用系统红绿灯，自绘窗口按钮会藏起来。GitHub 在「关于」页。
- 工具栏：添加 URL、恢复、暂停、全部暂停、删除、打开、打开文件夹、清空、选项，右侧是搜索框。选中任务后，暂停、删除、打开才会按状态启用。双击已完成的任务会打开文件。
- 左侧：类别是所有下载、正在下载、已完成、嗅探、回收站；分类是视频、音频、文件。
- 任务表列：名称、大小、状态、进度、速度、剩余时间。进度是总进度条；还没完成且有多个连接时，条下再显示各连接色条。
- 「新建下载」：地址、粘贴、识别、清晰度、这次的连接数、保存位置，以及取消、稍后下载、开始下载。
- 设置弹窗分五页：下载、后台与托盘、资源嗅探、引擎与组件、关于。
- 选择下载目录是应用内浏览器：上一级、面包屑、常用位置、新建文件夹。从新建下载里打开时，选中的目录只用于这一次。
- `⌘K`（macOS）/ `Ctrl+K`（Windows）聚焦搜索框；窗口大小自动记忆。

---

## 下载引擎：三条通道

| 通道 | 触发条件 | 实现 | 进度来源 |
| --- | --- | --- | --- |
| `fast` | HEAD / Range 探测到长度且支持 Range | Rust 原生 `reqwest` 多线程分片，片数 = 连接数（2–16） | 每片 `done/total` 汇总 |
| `aria` | 磁力 / BT / 不支持 Range / 探测失败 | 内置 aria2c JSON-RPC（本地随机 secret，端口 17161 起自动找空闲） | `aria2.tellStatus` 轮询 |
| `ytdlp` | 命中视频站点 | yt-dlp 子进程 + `--concurrent-fragments` + `--js-runtimes` + `--retry-sleep` | 进程输出 / 成品文件大小 |

分片规则：

- **片数 = 连接数，1:1**。设置里「每任务连接数」范围 2–16，填 1 也按 2 条跑。
- 120 MB 文件 / 8 条连接 → 8 片 × 15 MB，八段同起同落。
- 小于 1 MB 的文件直接单连接写完，不再切片。
- 每片至少 1 MB：文件小于「连接数 × 1 MB」时按实际能切出的片数走。

失败策略：

| 层级 | 重试 | 说明 |
| --- | --- | --- |
| 单个分片 | 0.6s 起翻倍退避，封顶 10s，最多 200 次 | 有数据进来就清零，已下字节保留 |
| 整个任务（fast） | 全部片都 error 时 3s / 5s 各重跑一轮 | 状态写「第 N 次中断，X 秒后自动重连」 |
| 整个任务（yt-dlp） | 可重试错误重来 2 次，间隔 3s / 5s | 状态写「X 秒后重试 · 原因」 |
| aria2 | `--max-tries=30 --retry-wait=2` | 交给 aria2 自己重试 |

暂停是软暂停（片边界退出、连接保留），删除是硬取消，两者都不触发自动重连。

---

## 界面结构

```
┌ 标题栏 ───────────────────────────────────────────────────────────────────┐
│ FastSave v0.4.6                                              剪贴板  ─ □ ✕ │
├ 工具栏 ───────────────────────────────────────────────────────────────────┤
│ 添加 URL  恢复  暂停  全部暂停 │ 删除  打开  打开文件夹  清空 │ 选项   搜索 │
├ 左侧 ──────────┬ 任务表 ──────────────────────────────────────────────────┤
│ 类别            │ 名称        大小    状态    进度           速度   剩余时间 │
│  所有下载       │ 文件名      …      下载中   ████ 72%                      │
│  正在下载       │                              ▓▓▓▓▒░░░  各连接             │
│  已完成         │                                                          │
│  嗅探           │                                                          │
│  回收站         │                                                          │
│ 分类            │                                                          │
│  视频 音频 文件 │                                                          │
├────────────────┴──────────────────────────────────────────────────────────┤
│ N 个任务    总速度    下载目录                               可用空间       │
└───────────────────────────────────────────────────────────────────────────┘
```

- **标题栏**：版本号、剪贴板历史和窗口按钮。嗅探在左侧类别里，GitHub 在「关于」页。
- **工具栏**：对选中任务做恢复、暂停、删除、打开；「添加 URL」打开新建下载，「选项」打开设置。
- **任务表**：一行一个任务。总进度写在绿色条上；还没完成且连接数不少于 2 时，条下再显示各连接。
- **状态栏**：始终显示任务数、总速度、下载目录和可用空间。点目录可以改默认保存位置。

---

## 技术架构

```
┌──────────────────────── Tauri 2 WebView（ui/） ────────────────────────┐
│ index.html + styles.css + app.js（原生 JS，无框架、无构建步骤）           │
│  state: view / kinds / query / page  →  renderTasks / renderCounts …      │
│  版本与更新：__TAURI__.app.getVersion() + GitHub releases/latest          │
└───────────────────────────────▲────────────────────────────────────────┘
                                │ window.__TAURI__.core.invoke
┌───────────────────────────────┴──────────── Rust（src-tauri/src/）──────┐
│ lib.rs                                                                  │
│  ├─ Engine：tasks / settings / limiter / ctls / aria 句柄                  │
│  ├─ fast 引擎：probe → slice → 并发写同一文件的不同偏移                    │
│  ├─ aria2 封装：子进程 + JSON-RPC（17161+，本地随机 secret）               │
│  ├─ yt-dlp 封装：spawn / kill / 解析清晰度 / 自动重连 / deno 补装           │
│  ├─ 嗅探服务：tiny_http 127.0.0.1:17890，固定 token 校验                   │
│  ├─ 单实例与协议：17899 转发链接，fastsave:// 拉起应用                     │
│  ├─ 托盘、开机自启、magnet 接管、窗口尺寸记忆                              │
│  └─ 缩略图：ffmpeg 抽帧 + ffprobe 元数据                                  │
│ platform.rs                                                              │
│  └─ open / reveal / pick_dir / clipboard / disk / kill / tool_exe / 路径   │
└──────────────────────────────────────────────────────────────────────────┘
```

要点：

- **前端零构建**：`ui/` 是静态资源，`tauri.conf.json` 里 `frontendDist: "../ui"`。改 UI 只需重新 `cargo build`（资源会嵌进二进制）。
- **不打包内核二进制**：仓库不含 aria2c / yt-dlp / ffmpeg，运行时按「bin 目录 → 随包 resources → PATH」三级查找，找不到只降级不崩。
- **安全边界**：嗅探服务只监听回环地址，要求 `X-DL-Token: fastsave-local`；单实例锁占 `127.0.0.1:17899`；CSP 关闭（本地静态页，无远程内容）。

---

## 目录结构

```
.
├── README.md                     # 中文说明
├── README.en.md                  # English README
├── LICENSE
├── .gitignore
├── package.json                  # 只用于 tauri CLI（npm run dev / build）
├── docs/                         # README 使用的界面截图
├── .github/workflows/release.yml # 打标签时双平台打包 + 安装校验
├── extension/                    # Chrome MV3 嗅探扩展（加载已解压即可）
│   ├── manifest.json
│   ├── bg.js                     # 右键菜单、下载接管、webRequest 上报 17890
│   ├── content.js                # 视频按钮、点击下载链接交给 FastSave
│   ├── overlay.css
│   └── test.html / test2.html    # 本地嗅探联调页
├── ui/
│   ├── index.html                # 标题栏 + 工具栏 + 任务表 + 新建下载 / 设置
│   ├── styles.css                # 设计令牌、布局、进度条、弹窗、响应式
│   └── app.js                    # 状态、筛选、解析、任务表、嗅探、更新检查
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── tauri.windows.conf.json    # Windows 无边框窗口 + NSIS installMode
    ├── installer-hooks.nsh        # 目录可写检查、覆盖提示、fastsave:// 注册
    ├── capabilities/default.json
    ├── icons/                     # icon.png / icon.ico / icon.icns
    └── src/
        ├── main.rs
        ├── lib.rs                 # 引擎 + IPC 命令 + 嗅探 HTTP 服务
        └── platform.rs            # 平台差异
```

---

## 快速开始

### 前置

| 依赖 | 说明 |
| --- | --- |
| Rust stable | <https://rustup.rs> |
| Tauri 2 系统依赖 | macOS 装 Xcode Command Line Tools；Windows 装 **MSVC Build Tools + WebView2** |
| Node.js（可选） | 只有想用 `npm run dev` / `npm run build` 时才需要 |
| aria2c / yt-dlp / ffmpeg（可选） | 缺失时相应用途降级，见[外部依赖](#外部依赖aria2c--yt-dlp--ffmpeg) |

Linux 额外需要 `libwebkit2gtk-4.1-dev`、`libgtk-3-dev` 等（见 Tauri 文档）。代码里有 Linux 分支，但没有重点验证。

### 从源码编译运行

```bash
# macOS / Linux
cargo build --manifest-path src-tauri/Cargo.toml
./src-tauri/target/debug/fastsave-desktop

# Windows（PowerShell）
cargo build --manifest-path src-tauri\Cargo.toml
.\src-tauri\target\debug\fastsave-desktop.exe
```

### 打包正式版

```bash
# Windows x64
npm ci
npm run build -- --bundles nsis

# macOS，同一 DMG 支持 Apple Silicon 和 Intel
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build -- --bundles dmg --target universal-apple-darwin
```

| 平台 | 产物 | 说明 |
| --- | --- | --- |
| Windows | `src-tauri/target/release/bundle/nsis/FastSave_0.4.6_x64-setup.exe` | 当前用户 / 所有用户二选一 |
| macOS | `src-tauri/target/universal-apple-darwin/release/bundle/dmg/FastSave_0.4.6_universal.dmg` | 通用磁盘映像 |

`.github/workflows/release.yml` 在推送 `v*` 标签或手动指定标签时，分别构建 Windows 与 macOS，并校验：

- Windows：静默安装到临时目录、校验安装后的 exe 哈希与内置扩展、改坏文件后再覆盖安装一次，确认能覆盖回正确版本。
- macOS：校验 DMG、挂载后检查 `fastsave-desktop` 同时含 arm64 与 x86_64、检查内置扩展与 `CFBundleShortVersionString`。

> 当前没有代码签名与公证。macOS 首次打开会被 Gatekeeper 拦；Windows 可能弹 SmartScreen。

### 可选：国内网络加速拉依赖

```bash
mkdir -p .cargo && cat > .cargo/config.toml <<'EOF'
[source.crates-io]
replace-with = "rsproxy-sparse"
[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"
[net]
git-fetch-with-cli = true
EOF
```

---

## 外部依赖（aria2c / yt-dlp / ffmpeg）

程序不会自己下载这些二进制（只有 Windows 上的 deno 会自动补），按以下顺序查找：

1. **内核 bin 目录**
   - Windows：`%APPDATA%\FastSave\bin\`
   - macOS：`~/Library/Application Support/FastSave/bin/`
   - Linux：`~/.config/FastSave/bin/`
2. 随包 resources（自行打包时才需要）
3. 系统 `PATH`（Windows 自动补 `.exe`）

| 工具 | 作用 | 缺失后果 |
| --- | --- | --- |
| `aria2c` | 磁力 / BT / 不支持 Range 的直链 | 这些任务不可用，其余照常 |
| `yt-dlp` | YouTube / B 站等视频解析 | 视频站点解析失败，直链仍可用 |
| `ffmpeg` + `ffprobe` | 抽帧、音画合并、时长 / 分辨率 / 编码 | 不合并音画，也读不到时长和编码 |
| `deno` / `node` | yt-dlp 解 YouTube 签名 | Windows 会自动补 deno；macOS 需自行安装 |

网络走系统代理：程序会读 `FASTSAVE_PROXY`、`HTTPS_PROXY` 等环境变量，Windows 上还会读 WinINET（Clash / v2rayN 写的那份）。

---

## Windows 与 macOS 兼容性

平台差异集中在 `src-tauri/src/platform.rs` 和窗口配置，业务代码不写 `cfg` 分支：

| 能力 | macOS | Windows |
| --- | --- | --- |
| 窗口外观 | `titleBarStyle: Overlay`，系统红绿灯 | 无边框自绘标题栏，圆角 + 阴影 |
| 打开文件 / 目录 | `open` | `cmd /C start "" <path>` |
| 在访达 / 资源管理器定位 | `open -R` | `explorer /select,<path>` |
| 选择目录 | 应用内目录浏览器（Rust 实现） | 应用内目录浏览器（Rust 实现） |
| 读 / 写剪贴板 | `pbpaste` / `pbcopy` | `Get-Clipboard` / `Set-Clipboard` |
| 磁盘容量 | `df -k` + `statvfs` | `Win32_LogicalDisk` |
| 结束进程 | `kill -9` | `taskkill /F` |
| 清理孤儿 aria2 | `pkill -f aria2c` | `taskkill /F /IM aria2c.exe` |
| 可执行名 | `aria2c` | 自动补 `.exe` |
| 开机自启 | 未实现（开关仅 Windows 生效） | HKCU Run |
| 磁力接管 | 未实现（开关仅 Windows 生效） | HKCU 协议注册 |
| deno 自动补装 | 不自动（需自装） | 首次启动后台下载 |

**验证状态**：macOS 已完成编译与实机跑通（分片下载、解析、嗅探、设置、回收站）；Windows 已完成多轮实机下载、断点续传、哈希校验、扩展端到端与 YouTube 落盘，并产出 0.4.1 安装包。GitHub Actions 会在发版时对两个平台的安装包再做一次自动校验。

---

## Chrome 嗅探扩展

`extension/` 是 MV3 扩展（**FastSave 0.2.8**，与主程序同名），不需要上架：

1. 打开 `chrome://extensions`，右上角开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选本仓库的 `extension/` 目录（或在应用里「设置 → 引擎与组件 → 复制扩展路径」拿打包后的副本）。
3. 打开视频页，视频右上角会出现下载按钮。右键链接、媒体、图片或选中的文字，也能交给 FastSave。

扩展做这些事：

- 右键菜单：在普通网页上右键可以看到「使用 FastSave 下载」。点链接、图片、视频或选中的地址时交给对应内容，点空白处是下载此页。
- 点击常见的文件下载链接时，先拦住浏览器的默认下载，再把地址交给 FastSave。程序没开时用这次点击拉起；已经在运行时直接发给本机端口。浏览器里已经开始的下载，要等 FastSave 确认收到后再取消。按住 Alt 再点，这一次仍由浏览器下载。普通网页和图片另存为不会被抢走。
- `content.js` 给 `<video>` 挂「下载当前视频」按钮，只在鼠标悬停的视频或正在播放的最大视频上出现，位置钉住，不跟着 YouTube 首页预览乱跑。点击后把页面地址与真实 `src` 发给 FastSave。
- `bg.js` 用 `webRequest` 观察媒体与 XHR 响应，命中音视频就 `POST /sniff` 上报，按 URL 去重。
- 主程序没启动时，扩展用 `fastsave://grab?...` 拉起应用，落地即开始下载；服务端会拒绝低于 0.2.2 的旧扩展上报。

如果抓不到资源：先确认 FastSave 正在运行（托盘里有图标），再在扩展的 Service Worker 控制台看有没有 403 / 网络错误。

---

## 本地嗅探接口

```
POST http://127.0.0.1:17890/sniff
Content-Type: application/json
X-DL-Token: fastsave-local

{
  "pageUrl": "https://www.bilibili.com/video/BV1xx411c7mD",
  "src":     "https://upos-sz-mirrorcos.bilivideo.com/ugc/abc.mp4",
  "title":   "演示视频"
}
```

返回 `{"ok":true}`。缺 token 返回 403，body 不是合法 JSON 或两个链接都为空返回 400，请求体上限 1 MB。上报项进入「资源嗅探」列表（内存态，重启清空），可一键加入下载。

自测：

```bash
curl -X POST http://127.0.0.1:17890/sniff \
  -H 'X-DL-Token: fastsave-local' \
  -H 'Content-Type: application/json' \
  -d '{"pageUrl":"https://example.com/a","src":"https://example.com/a.mp4","title":"测试"}'
```

扩展点「下载当前视频」走另一条路：`POST http://127.0.0.1:17899/grab`（单实例端口），应用没开时用 `fastsave://grab` 拉起。

---

## 数据目录、端口与快捷键

| 项目 | 位置 / 值 |
| --- | --- |
| 应用数据（`tasks.json` / `settings.json` / `window.json`） | macOS `~/Library/Application Support/com.fastsave.desktop/`；Windows `%APPDATA%\com.fastsave.desktop\` |
| 内核 bin | macOS `~/Library/Application Support/FastSave/bin/`；Windows `%APPDATA%\FastSave\bin\` |
| 默认下载目录 | `~/Downloads`（可在设置或状态栏改） |
| 嗅探服务 | `127.0.0.1:17890` |
| 单实例 / 扩展 grab | `127.0.0.1:17899` |
| aria2 RPC | `127.0.0.1:17161` 起自动找空闲端口，本地随机 secret |
| 搜索 | `⌘K`（macOS）/ `Ctrl+K`（Windows） |

`settings.json` 字段：

| 字段 | 含义 |
| --- | --- |
| `dir` | 下载目录 |
| `concurrency` | 同时下载的任务数（1–8） |
| `limit` | 全局限速 MB/s，0 为不限 |
| `threads` | 每任务连接数 = 分片数（2–16，填 1 按 2 处理） |
| `close_to_tray` | 关窗后收进托盘继续下载（默认开） |
| `min_to_tray` | 最小化也收进托盘 |
| `autostart` | 开机自动启动 |
| `start_hidden` | 启动后直接待在托盘 |
| `magnet_handler` | 接管 `magnet:` 链接 |
| `sniff_mode` | `ask` / `queue` / `auto` |

IPC 命令（`window.__TAURI__.core.invoke`）：

```
add_task  analyze_url  list_tasks  redownload_task  pause_task  resume_task
remove_task  restore_task  purge_task  clear_completed  pause_all  resume_all
open_task_file  open_task_dir  open_download_dir  open_url  stats  get_settings
set_settings  pick_dir  list_dirs  create_download_folder  clipboard_text
write_clipboard  list_sniff  add_sniff_task  add_all_sniff  clear_sniff
copy_extension_path  tool_versions  update_ytdlp  take_pending_links
toggle_maximize  win_drag_begin  win_drag_to  win_drag_end  hide_to_tray  quit_app
```

---

## 已知限制

- **没有代码签名**：macOS 需要右键打开，Windows 可能触发 SmartScreen。
- **安装权限**：装到 `Program Files` 需要管理员权限；如果安装器被低权限进程启动（部分远程桌面 / 自动化环境），Windows 可能拒绝写入，请从资源管理器手动双击安装包。
- **DRM 加密流不支持**：奈飞、优酷、腾讯视频会员、爱奇艺等平台的加密流无法解析，重连也过不去。
- **需要登录态的站点要 cookies**：抖音、小红书、微博、Vimeo、Reddit、Instagram、TikTok 等，未接「从浏览器导入 cookies」前会解析失败。
- **无提取器的站点**：快手这类 yt-dlp 没有对应 extractor 的站，只能靠扩展嗅到真实 m3u8 / mp4 再由 `fast` 通道下载。
- **扩展未上架**：只能在 Chrome 或 Edge 的扩展页里用开发者模式加载 `extension/`。开发者模式关掉后，浏览器会停用这份扩展，右键和下载拦截会一起消失。
- **嗅探列表不持久化**：重启后清空（下载任务与设置会持久化）。
- **yt-dlp 进度是估算**：按输出文件大小推算，遇到分片流可能略跳。
- **aria2 子进程**：应用被强制结束时可能留下 aria2c 孤儿进程，下次启动会尝试清理；正常退出会带走。
- **不支持多边缘 IP 分绑**：同一 URL 通常只有一个 CDN 边缘，多连接共享同一条链路带宽。8 路并发是「同时下 8 个分片」，不等于连了 8 个服务器节点，提速幅度取决于单连接是否被限速。

---

## 更新日志

### v0.4.6（当前）

- 在标题栏恢复 GitHub 开源仓库入口。
- 下载列表支持按名称、大小、状态、进度、速度和剩余时间排序。
- 行内常用操作显示文字，复制链接和回收站操作放入「更多」。

### v0.4.5

- 新建下载窗口在较小尺寸下保留操作按钮，按顺序处理来自浏览器和剪贴板的链接。
- 解码 HTTP 下载的中文文件名，并识别返回 HTML 的网盘分享页。
- 任务列表增加随状态变化的快捷按钮和桌面右键菜单。浏览器扩展 0.2.8 提供可直接点击的「使用 FastSave 下载」。

### v0.4.4

- 扩展 0.2.7：点击下载链接时拦住浏览器默认下载，并把地址交给 FastSave。程序没开时在这次点击里拉起；已经开着时直接送进当前程序。浏览器里已经开始的下载，确认收到后才取消。
- 右键菜单固定为「使用 FastSave 下载」，不再在扩展后台被唤醒时消失。
- 几秒内的同一条外部链接只收一次。磁力链和没有清晰度可选的直链会直接开始下载。

### v0.4.3

- 主窗口跟着宽度收缩：任务表六列都留在窗口里，「剩余时间」不再被右缘裁掉。
- 左侧菜单图标不再抢走文字宽度，窄窗口里「所有下载」「正在下载」也能完整显示。分类选中和当前视图用不同的底色。

### v0.4.2

- 主窗口改为自绘标题栏、工具栏、左侧类别 / 分类和任务表。进度是一条总进度；还没完成且有多个连接时，条下再显示各连接色条。
- 「添加 URL」打开新建下载：识别地址、选择清晰度、指定这次的保存位置，可以开始下载，也可以稍后下载（先暂停）。
- 扩展 0.2.5：右键菜单交给 FastSave；点击常见下载链接也会交给 FastSave。按住 Alt 再点，仍由浏览器下载。

### v0.4.1

- 顶栏常驻「资源嗅探」入口、真实版本号与 GitHub 链接；扩展恢复向桌面端上报媒体，嗅探列表按 URL 去重。
- 「关于」页新增检查更新：读 GitHub Releases 最新版本，有新版本时顶栏徽标提示，并可查看更新说明。
- 视频分片进度格显示固定分片组的累计进度，切换到音频时保留已完成视频轨道的状态。
- Windows 安装器：支持当前用户 / 所有用户安装，写入前检查目录权限，覆盖时提示确认，修复低权限安装器无法写入目标目录的问题。
- 新增 `installer-hooks.nsh`（目录检查、`fastsave://` 协议注册）与 Windows 无边框窗口配置。
- release 工作流补上 Windows 静默安装 / 覆盖安装校验与 macOS 通用架构校验。

### v0.4.0

- **分片改成 1:1**：片数 = 连接数，最少 2 条，八段同起同落；设置项改名「每任务连接数」，填 1 也按 2 跑。
- **网页视频并发拉片**：yt-dlp 传 `--concurrent-fragments`，HLS / DASH 不再是单片顺序拉。
- **失败自动重连**：yt-dlp 任务 2 次退避重连、fast 任务整轮重来 2 轮，卡片显示原因。
- **YouTube 缺 JS 运行时自动补装**：Windows 自动探测 deno / node，缺则后台下载 deno 到 bin 并显式传 `--js-runtimes`。
- **Chrome 扩展改名 FastSave（0.2.x）**：`/grab` 优先真实媒体地址，扩展认 `content-type` 与 `type=media`，ts / m4s 分片不记。
- **分片进度格改版**：每个格子显示所负责分片组的累计百分比（100% / 99% / 50% / 0%），完成格保持绿色，未完成格按进度填充。

### v0.3.x 及更早

界面重构为单页工作台，加入动态工人池、断点续传、回收站、资源嗅探服务与设置弹窗。

---

## 开发路线

- [ ] 代码签名与公证（Windows Authenticode / macOS notarization）
- [ ] 应用内自动更新（Tauri updater）
- [ ] 嗅探列表持久化 + 按域名折叠
- [ ] 从浏览器导入 cookies
- [ ] 任务详情页（分片速度曲线、失败片单独重试）
- [ ] 代理设置、UA / Referer 自定义
- [ ] 扩展支持 Edge / Firefox

---

## 致谢

FastSave 站在这批开源项目的肩膀上：

| 项目 | 在本项目里的用途 | 许可证 | 链接 |
| --- | --- | --- | --- |
| **Tauri 2** | 桌面壳、窗口管理、托盘、打包 | MIT / Apache-2.0 | [tauri.app](https://tauri.app) |
| **Rust** | 下载引擎、探测、IPC | MIT / Apache-2.0 | [rust-lang.org](https://www.rust-lang.org) |
| **reqwest** | HEAD 探测与多线程 Range 分片 | MIT / Apache-2.0 | [seanmonstar/reqwest](https://github.com/seanmonstar/reqwest) |
| **tokio** | 异步运行时（任务调度、限速、子进程） | MIT | [tokio.rs](https://tokio.rs) |
| **serde / serde_json** | `settings.json`、`tasks.json`、aria2 JSON-RPC | MIT / Apache-2.0 | [serde.rs](https://serde.rs) |
| **tiny_http** | 本地嗅探服务（`127.0.0.1:17890`） | MIT / Apache-2.0 | [tiny-http](https://github.com/tiny-http/tiny-http) |
| **aria2c** | 磁力 / BT / 无 Range 直链通道 | GPL-2.0 | [aria2.github.io](https://aria2.github.io) |
| **yt-dlp** | 视频站点解析与下载 | Unlicense | [yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp) |
| **FFmpeg / ffprobe** | 抽帧缩略图、音画合并、时长与编码探测 | LGPL-2.1+ | [ffmpeg.org](https://ffmpeg.org) |

本仓库自身的代码是 MIT。上表里的外部程序是独立进程、由用户自行放置，各自仍按其许可证授权；若你要二次分发带 `bin/` 的安装包，请一并保留 aria2c / yt-dlp / FFmpeg 的许可证文本与源码获取方式。

---

## 作者与许可

- GitHub：[@logicloop86](https://github.com/logicloop86)
- 本项目：[logicloop86/FastSave](https://github.com/logicloop86/FastSave)
- 其他开源项目：[github.com/logicloop86?tab=repositories](https://github.com/logicloop86?tab=repositories)

发现 bug 或有功能建议，直接开 [Issue](https://github.com/logicloop86/FastSave/issues)；涉及嗅探扩展抓不到资源时，请附上目标页面 URL 与扩展的 Service Worker 报错。

代码以 MIT 授权，见 [LICENSE](LICENSE)。
