# FastSave

[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-1.75%2B-000000?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-6f87a0)](#windows-与-macos-兼容性)
[![License: MIT](https://img.shields.io/badge/license-MIT-4c9f70)](LICENSE)

一个用 **Rust + [Tauri 2](https://tauri.app)** 写的跨平台桌面下载器：自带多线程分片引擎，整合 [aria2c](https://aria2.github.io)（磁力 / BT / 无 Range 直链）、[yt-dlp](https://github.com/yt-dlp/yt-dlp)（视频站点）与 Chrome 嗅探扩展。界面是一张单页工作台——顶栏是品牌、搜索与实时状态，左侧栏管核心功能、资源分类与存储，右侧是「嗅探与极速下载控制台」：虚线投放区、质量聚合卡、活动下载队列。

![FastSave 主界面](docs/main.png)

源码与问题反馈：[github.com/logicloop86/FastSave](https://github.com/logicloop86/FastSave) · [Issues](https://github.com/logicloop86/FastSave/issues)

---

## 下载安装（免编译）

从 [GitHub Releases](https://github.com/logicloop86/FastSave/releases) 获取对应平台的正式安装包。运行应用无需 Rust 或 Node。

| 平台 | 安装包 | 体积 | 系统要求 |
| --- | --- | --- | --- |
| Windows 10 / 11（x64） | `FastSave_0.4.1_x64-setup.exe`（NSIS） | ≈ 2 MB | 需要 WebView2（Win11 自带；Win10 安装器会引导补齐） |
| macOS（Apple Silicon / Intel） | `FastSave_0.4.1_universal.dmg` | 以发布页为准 | 在 Finder 中打开 DMG，将 FastSave 拖进「应用程序」 |

Windows 覆盖安装前请从系统托盘退出 FastSave，然后在安装向导中保留原安装范围与目录。Installer 会在写入前检查目录权限，并在覆盖时提示确认。

安装包本体不含 aria2c / yt-dlp / ffmpeg 三个外部内核（体积小、也方便单独升级）。首次使用视频站点或磁力前，把这三个 exe 放进：

- Windows：`%APPDATA%\FastSave\bin\`
- macOS：`~/Library/Application Support/FastSave/bin/`

直链多线程下载不依赖任何外部内核，装完就能用。检测逻辑见 [外部依赖](#外部依赖aria2c--yt-dlp--ffmpeg)。

> Windows 安装包未做 Authenticode 签名，macOS 安装包未做 Apple 公证。系统可能显示安全提示。

> 截图为本机 macOS 实际运行效果（1200×780）：276 MB 直链正在 8 线程分片下载（4.04 MB/s，分片条绿色为已完成、蓝色为传输中）；左栏是核心功能、资源分类与磁盘卡片，底部是引擎状态、全局速率与分片并发。

---

## 目录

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
- [开发路线](#开发路线)
- [致谢](#致谢)
- [作者](#作者)
- [许可](#许可)

---

## 功能

**下载**

- **多线程 Range 分片**：先探测 `Content-Length` 与 `Accept-Ranges`，再按「片数 = 连接数」均分（2–16 条连接，最少 2 条），所有分片同时起跑、同时收尾，不会出现「前八片先跑、后八片排队」。默认 8 条连接 → 8 片。
- **断点续传**：每个分片按已下载字节续传，暂停后恢复不会重新拉整段。
- **失败自动重连**：单个分片断了会自动重试（0.5 秒起翻倍退避，最多 200 次）；整轮全挂时任务级再退避重来 2 轮；yt-dlp 任务失败后自动重来 3 次（3 / 5 / 9 秒），期间卡片显示「重连中」和失败原因，3 次都失败才落「失败」。
- **同链接去重**：队列里已存在且未删除 / 未出错的同一 URL，不会重复建任务。
- **任务生命周期**：暂停 / 恢复 / 全部暂停 / 全部恢复 / 删除（进回收站）/ 还原 / 彻底删除 / 清空已完成。
- **磁力、BT、无 Range 直链**：交给内置 aria2c JSON-RPC（`--split` 按连接数、`--max-tries 30`）。
- **视频站点**：解析后先显示清晰度、格式和本次连接数，点击「开始下载」才入队。能识别为原文件的直链可直接下载。
- **网页视频并发下载**：HLS、DASH 和新建 YouTube 任务可按「每任务连接数」并行下载分片，再合并音画。实际并发受片数和源站限制。更新前的 YouTube 任务沿用原来的断点格式。
- **YouTube 所需的 JS 运行时自动补装**：新版 yt-dlp 解 YouTube 签名必须有一个 JS 运行时（默认只认 deno），启动时自动探测 bin 里的 deno / PATH 里的 node，都没有就后台静默下载 deno 到 bin 目录，之后调用 yt-dlp 一律显式带 `--js-runtimes`。
- **全局速率限制**：令牌桶，跨任务共享（设置里的「限速」）。
- **磁盘统计**：实时读取目标磁盘的总量 / 已用 / 可用，左侧存储卡按百分比渲染。
- **缩略图与角标**：ffmpeg 抽帧 + ffprobe 读时长 / 分辨率 / 编码，错误时静默降级。

**嗅探**

- 本地 HTTP 嗅探服务（`127.0.0.1:17890`），Chrome 扩展把页面里发现的媒体 URL 上报进「资源嗅探」列表。
- 列表项可一键「加入下载」；顶栏与左栏显示未处理数量。
- 手动粘贴任意链接也能解析：直链、网页、B 站 / YouTube 等站点 URL、磁力。

**界面**

- 单页三区：**顶栏**（品牌 / 全局搜索 / 嗅探队列、线程池、剪贴板三个状态 pill / 新建任务 / 头像）、**左栏**（核心功能 4 项 + 资源分类 3 项 + 本地存储卡 + 偏好设置）、**主区**（虚线投放区 → 质量聚合 → 活动下载队列）。
- 队列头保留**大图标大按钮**：`全部开始`（实心蓝）、`全部暂停`（描边）、`清空已完成`（图标按钮），点击高度 ≥38px，配 18–20px 图标，一眼可辨、鼠标好点。
- 左栏与队列 tab 共用同一份计数：侧栏 badge、tab 计数、队列标题的「N 个运行中」实时同步。
- 视图与格式筛选、搜索框可以叠加过滤，筛选状态有 chip 可一键清除。
- 设置、资源嗅探、回收站是毛玻璃遮罩弹窗；剪贴板历史是右上角轻量浮层。
- `⌘K` / `Ctrl+K` 聚焦全局搜索；搜索框里粘 URL 回车直接进解析面板。
- 窗口顶栏按平台自适应：macOS 用系统红绿灯留白，Windows 用普通窗口标题栏（`body.win`）。

---

## 下载引擎：三条通道

| 通道 | 触发条件 | 实现 | 进度来源 |
| --- | --- | --- | --- |
| `fast` | HEAD 探到长度且支持 Range | Rust 原生 `reqwest` 多线程分片，片数 = 连接数（2–16） | 每片 `done/total` 汇总 |
| `aria` | 磁力 / BT / 无 Range / 探测失败 | 内置 aria2c 的 JSON-RPC（自动挑空闲端口 17161 起） | `aria2.tellStatus` 轮询 |
| `ytdlp` | 命中视频站点（YouTube / B 站等） | yt-dlp 子进程 + 解析输出 + `--concurrent-fragments` + `--js-runtimes` | 进程 stdout / 文件大小估算 |

分片规则（`slice_count` / `conn_count`）：

- **片数 = 连接数**，1:1 对应。设置里「每任务连接数」范围 2–16，**填 1 也按 2 条跑**——单线程在真实网络里几乎总是更慢。
- 120 MB 文件 / 8 条连接 → 8 片 × 15 MB，八段同时起跑八段同时收尾；不会出现超订（16 片 8 连接）导致的「两波」。
- 小于 1 MB 的文件直接单连接写完，不再切片。

失败策略：

| 层级 | 重试 | 说明 |
| --- | --- | --- |
| 单个分片 | 0.5s 起翻倍退避，封顶 10s，最多 200 次 | 有数据进来就清零，进度保留 |
| 整个任务（fast） | 全部分片都 error 时退避 3s / 5s 再跑 2 轮 | 期间卡片写「第 N 次中断，X 秒后自动重连」 |
| 整个任务（yt-dlp） | 3 / 5 / 9 秒各重来一次，共 3 次 | 卡片变琥珀色「重连中」，附失败原因；3 次仍失败才落「失败」 |
| aria2 | `--max-tries 30 --retry-wait 2` | 交给 aria2 自己重试 |

暂停是软暂停（片边界退出、连接保留），删除是硬取消，两者都不触发自动重连。

---

## 界面结构

```
┌ 顶栏 72px ───────────────────────────────────────────────────────────────┐
│ logo FastSave 0.4 │ 搜索 ⌘K │ 嗅探队列 ⓪ │ 线程 8/24 │ 剪贴板 │ ⚙ │ + 新建任务 │ 头像 │
├───────────────┬──────────────────────────────────────────────────────────┤
│ 左栏 236px     │ 嗅探与极速下载控制台        ● 全协议加速引擎激活  线程 8/24 │
│ 核心功能       │ ┌ 虚线投放区 ───────────────────────────────────────────┐ │
│  下载与嗅探 ③  │ │ 松手即投递            URL 输入      粘贴 │ 一键极速解析 │ │
│  任务归档      │ │ 质量聚合：格式卡 × N                   添加并启动（深蓝）│ │
│  资源嗅探 ②    │ └───────────────────────────────────────────────────────┘ │
│  回收站        │ 活动下载队列  [全部③][下载中①][已完成②]  分片线程 8         │
│ 资源分类       │  全部开始（大图标蓝） │ 全部暂停 │ 清空已完成                │
│  视频与流媒体  │  任务卡：62px 缩略图 + 格式徽标 + 8 线程分块条 + 操作按钮组    │
│  音乐与无损音频│                                                            │
│  文档与压缩包  │                                                            │
│ 本地存储 80%   │                                                            │
│ 偏好设置       │                                                            │
├───────────────┴──────────────────────────────────────────────────────────┤
│ ● 引擎运行中 │ 全局总下行 4.04 MB/s │ 分片并发 8 线程 │ 目标磁盘 … 更改目录  │
└───────────────────────────────────────────────────────────────────────────┘
```

- **顶栏**：搜索框（`⌘K` / `Ctrl+K` 聚焦）、`嗅探队列`、`线程池 n/24`、`剪贴板历史` 三个 pill，右侧齿轮开设置、`+ 新建任务`、头像。状态 pill 只读展示，点击只做导航，不改任务。
- **左栏**：`下载与嗅探 / 任务归档 / 资源嗅探 / 回收站` 四项切视图或开弹窗，`视频 / 音频 / 文档` 三项是格式筛选，底部存储卡读 `stats.usedSpace / totalSpace`，`偏好设置` 与顶栏齿轮同一入口。
- **主区**：虚线投放区接受拖拽文件与 URL；解析结果是一组「质量卡」（格式 / 体积 / 是否直链），点「添加并启动」入队；队列卡下方的每个任务显示 62px 缩略图、格式徽标、`已载/总量`、剩余时间、来源域名与分片条。

![解析结果与质量聚合](docs/analyze.png)

![资源嗅探弹窗](docs/sniff.png)

![设置弹窗](docs/settings.png)

---

## 技术架构

```
┌────────────────────────────── Tauri 2 WebView（ui/） ─────────────────────────────┐
│ index.html + styles.css + app.js（原生 JS，无框架、无构建步骤）                        │
│   state: view / kinds / query  →  renderTasks / renderCounts / renderStats          │
└───────────────────────────────▲──────────────────────────────────────────────────┘
                                │ window.__TAURI__.core.invoke（20+ 个命令）
┌───────────────────────────────┴──────────────────── Rust（src-tauri/src/）─────────┐
│ lib.rs                                                                             │
│  ├─ Engine：tasks / settings / limiter / ctls / aria 句柄，持久化 tasks.json          │
│  ├─ fast 引擎：probe → slice → run_seg 并发写同一文件的不同偏移                      │
│  ├─ aria2 封装：spawn 子进程 + JSON-RPC（17161+，本地随机 secret）                  │
│  ├─ yt-dlp 封装：spawn / kill / 解析清晰度                                          │
│  ├─ 嗅探服务：tiny_http 127.0.0.1:17890，token 校验                                  │
│  └─ 缩略图：ffmpeg 抽帧 + ffprobe 元数据                                            │
│ platform.rs                                                                        │
│  └─ open / reveal / pick_dir / clipboard / disk / kill / tool_exe / ffmpeg 路径      │
└────────────────────────────────────────────────────────────────────────────────────┘
```

要点：

- **前端零构建**：`ui/` 是静态资源，`tauri.conf.json` 里 `frontendDist: "../ui"`。改 UI 只需 `cargo build`（资源会嵌进二进制）。
- **不打包二进制**：仓库不含 aria2c / yt-dlp，运行时按「内置 bin 目录 → 随包 resources → PATH」三级查找，找不到只降级不崩。
- **单实例**：绑定 `127.0.0.1:17899`，第二次启动直接退出。
- **安全边界**：嗅探服务只监听回环地址，要求 `X-DL-Token: fastsave-local`；CSP 关闭（本地静态页，无远程内容）。

---

## 目录结构

```
.
├── README.md
├── LICENSE
├── .gitignore
├── package.json                 # 只用于可选的 tauri CLI（npm run dev / build）
├── docs/                        # README 截图
├── extension/                   # Chrome MV3 嗅探扩展（加载已解压即可）
│   ├── manifest.json
│   ├── bg.js                    # webRequest 观察媒体请求，POST 给 17890
│   ├── content.js               # 视频右上角注入下载按钮
│   ├── overlay.css
│   └── test.html / test2.html    # 本地嗅探联调页
├── ui/
│   ├── index.html               # 顶栏 + 左栏 + 控制台 + 3 弹窗 + 剪贴板浮层
│   ├── styles.css               # 设计令牌、布局、分片条、弹窗、响应式
│   └── app.js                   # 状态、筛选、解析、队列、统计、弹窗、剪贴板
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── capabilities/default.json
    ├── icons/                   # icon.png + icon.ico（Windows 用）
    └── src/
        ├── main.rs
        ├── lib.rs               # 引擎 + 全部 IPC 命令 + 嗅探 HTTP 服务
        └── platform.rs          # macOS / Windows / Linux 平台差异
```

---

## 快速开始

### 前置

| 依赖 | 说明 |
| --- | --- |
| Rust（stable，1.77+） | <https://rustup.rs> |
| Tauri 2 系统依赖 | macOS 装 Xcode Command Line Tools；Windows 装 **MSVC Build Tools + WebView2**（Win10/11 通常自带） |
| Node.js（可选） | 只有想用 `npm run dev` / `npm run build` 时才需要 |

Linux 额外需要 `libwebkit2gtk-4.1-dev`、`libgtk-3-dev` 等（见 Tauri 官方文档），本项目代码已按 Linux 分支写好，但未做重点验证。

### 从源码编译运行

```bash
# macOS / Linux
cargo build --manifest-path src-tauri/Cargo.toml
./src-tauri/target/debug/fastsave-desktop

# Windows（PowerShell / cmd）
cargo build --manifest-path src-tauri\Cargo.toml
.\src-tauri\target\debug\fastsave-desktop.exe
```

### 打包正式版（安装包）

```bash
# Windows x64
npm ci
npm run build -- --bundles nsis

# macOS，同一 DMG 支持 Apple Silicon 和 Intel
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build -- --bundles dmg --target universal-apple-darwin
```

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| Windows | `src-tauri/target/release/bundle/nsis/FastSave_0.4.1_x64-setup.exe` | 可选择为当前用户或所有用户安装 |
| macOS | `src-tauri/target/universal-apple-darwin/release/bundle/dmg/FastSave_0.4.1_universal.dmg` | 通用磁盘映像 |

GitHub Actions 为版本标签分别打包 Windows 和 macOS，并检查 Windows 安装与覆盖、macOS 磁盘映像及应用架构。

> 说明：当前没有做代码签名与公证。macOS 首次打开会被 Gatekeeper 拦（右键 →「打开」放行，或 `xattr -dr com.apple.quarantine /Applications/FastSave.app`）；Windows 可能弹 SmartScreen（「更多信息 → 仍要运行」）。

### 可选：国内网络加速拉依赖

```bash
# 仅本机生效，仓库不附带该配置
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

程序不会自己下载这些二进制，按以下顺序查找：

1. **内置 bin 目录**
   - macOS：`~/Library/Application Support/FastSave/bin/`
   - Windows：`%APPDATA%\FastSave\bin\`
   - Linux：`~/.config/FastSave/bin/`
2. 随包 resources（自行打包时才需要）
3. 系统 `PATH`（Windows 会自动补 `.exe`）

建议放置：

| 工具 | 作用 | 缺失后果 |
| --- | --- | --- |
| `aria2c` | 磁力 / BT / 无 Range 直链 | 这些任务不可用，其余照常 |
| `yt-dlp` | YouTube / B 站等视频解析 | 视频站点解析失败，直链仍可用 |
| `ffmpeg` + `ffprobe` | 缩略图、时长 / 分辨率 / 编码角标 | 卡片不显示缩略图，其余照常 |

macOS 可用 `brew install aria2 yt-dlp ffmpeg`；Windows 从各自 release 页下载 exe 丢进 bin 目录。

---

## Windows 与 macOS 兼容性

平台差异集中在 `src-tauri/src/platform.rs`，业务代码不写 `cfg` 分支：

| 能力 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| 打开文件 / 目录 | `open` | `cmd /C start "" <path>` | `xdg-open` |
| 在访达 / 资源管理器里定位 | `open -R` | `explorer /select,<path>` | 打开父目录 |
| 选择目录 | `osascript choose folder` | PowerShell `FolderBrowserDialog` | `zenity` |
| 读剪贴板 | `pbpaste` | `Get-Clipboard -Raw` | `xclip` |
| 写剪贴板 | `pbcopy` | `Set-Clipboard` | `xclip` |
| 磁盘容量 | `df -k` + `statvfs` | `Win32_LogicalDisk` | `df -k` |
| 结束进程 | `kill -9` | `taskkill /F` | `kill -9` |
| 清理孤儿 aria2 | `pkill -f aria2c` | `taskkill /F /IM aria2c.exe` | `pkill -f aria2c` |
| 可执行名 | `aria2c` | 自动补 `.exe` | `aria2c` |
| 标题栏 | `titleBarStyle: Overlay` + 红绿灯留白 | 原生标题栏（`body.win` 改内边距） | 原生标题栏 |

**验证状态**：macOS 已完成编译 + 实机跑通（分片下载、解析、嗅探、设置、回收站）；Windows 已完成实机回归（多轮真机下载、断点续传、Hash 校验、扩展端到端、YouTube 落盘），并已产出正式安装包。

---

## 版本与更新日志

### v0.4.1

- 视频分片格显示固定分片组的累计进度，切换到音频时保留视频轨道的完成状态。
- 顶栏显示资源嗅探、实际版本和 GitHub 链接，扩展恢复向桌面端上报媒体。设置的「关于」页提供本地更新记录。
- Windows 安装器检查目录可写性并提示覆盖，支持当前用户及所有用户安装。

### v0.4.0

- **分片改成 1:1**：片数 = 连接数，最少 2 条，八段同起同落；设置项改名「每任务连接数」，填 1 也按 2 跑。
- **网页视频并发拉片**：yt-dlp 传 `--concurrent-fragments`，HLS / DASH 不再是单片顺序拉。
- **失败自动重连**：yt-dlp 任务 3 次退避重连、fast 任务整轮重来 2 轮，卡片显示「重连中」与原因。
- **YouTube 缺 JS 运行时自动补装**：自动探测 deno / node，缺则在后台下载 deno 到 bin 并显式传 `--js-runtimes`。
- **Chrome 扩展改名 FastSave（0.2.1）**：`/grab` 改为真实媒体地址优先，扩展认 `content-type` 与 `type=media`，ts / m4s 分片不记。
- **分片条去文字**：每块只做红→绿渐变色块与扫光动画，不显示编号和百分比。

### v0.3.x 及更早

界面重构为单页工作台（顶栏 + 左栏 + 主区）、动态工人池、断点续传、回收站、资源嗅探弹窗与本地嗅探接口。

---

## Chrome 嗅探扩展

`extension/` 是 MV3 扩展（**FastSave 0.2.4**，与主程序同名），不需要上架：

1. 打开 `chrome://extensions`，右上角开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选本仓库的 `extension/` 目录。
3. 打开视频页，视频右上角会出现下载按钮；扩展同时在后台记录页面里的媒体请求。

扩展做两件事：

- `content.js` 给 `<video>` 挂「下载当前视频」按钮（只在悬停的视频 / 正在播放的最大视频上出现），点击直接把 `src` + 页面标题发给本地服务；
- `bg.js` 用 `webRequest` 观察媒体 / XHR 响应，命中音视频就上报。
- 主程序没启动时，扩展会用 `fastsave://` 协议自动拉起 FastSave。Chrome 首次可能询问是否允许打开，视频解析完成后可在 FastSave 里选择清晰度和连接数。
- 视频右上角的按钮在鼠标移到上面时会钉住位置，不会跟着 YouTube 首页的悬停预览乱跑。

App 里「设置 → 复制扩展路径」会给到应用数据目录下的 `extension` 副本（用于把扩展拷出来加载）。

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

返回 `{"ok":true}`。缺 token 返回 403；body 不是合法 JSON 返回 400。上报项进入「资源嗅探」列表（内存 + 界面状态，重启清空），可一键加入下载。

自测：

```bash
curl -X POST http://127.0.0.1:17890/sniff \
  -H 'X-DL-Token: fastsave-local' \
  -H 'Content-Type: application/json' \
  -d '{"pageUrl":"https://example.com/a","src":"https://example.com/a.mp4","title":"测试"}'
```

---

## 数据目录、端口与快捷键

| 项目 | 位置 / 值 |
| --- | --- |
| 应用数据（`tasks.json` / `settings.json` / `aria2.pid`） | macOS `~/Library/Application Support/com.fastsave.desktop/`；Windows `%APPDATA%\com.fastsave.desktop\` |
| 内核 bin | macOS `~/Library/Application Support/FastSave/bin/`；Windows `%APPDATA%\FastSave\bin\` |
| 默认下载目录 | 系统下载目录（可在设置里改） |
| 嗅探服务 | `127.0.0.1:17890` |
| 单实例锁 | `127.0.0.1:17899` |
| aria2 RPC | `127.0.0.1:17161` 起，自动找空闲端口 |
| 全局搜索 | `⌘K`（macOS）/ `Ctrl+K`（Windows） |

`settings.json` 字段：`dir`（下载目录）、`concurrency`（同时任务数）、`limit`（全局限速 MB/s，0 为不限）、`threads`（每任务连接数 = 分片数，2–16，填 1 按 2 处理）。

IPC 命令一览（`window.__TAURI__.core.invoke`）：

```
add_task  analyze_url  list_tasks  pause_task  resume_task  remove_task  restore_task
purge_task  clear_completed  pause_all  resume_all  open_task_file  open_task_dir
pick_dir  clipboard_text  write_clipboard  open_download_dir  stats  get_settings
set_settings  list_sniff  add_sniff_task  clear_sniff  copy_extension_path  toggle_maximize
```

---

## 已知限制

- **没有代码签名**：macOS 需要右键打开，Windows 可能触发 SmartScreen。
- **DRM 加密流不支持**：奈飞、优酷、腾讯视频会员、爱奇艺等平台的加密流任何第三方下载器都解不了，重连也过不去。
- **需要登录态的站点要 cookies**：抖音、小红书、微博、Vimeo、Reddit、Instagram、TikTok 等，未接「从浏览器导入 cookies」前会报解析失败。
- **无提取器的站点**：快手这类 yt-dlp 没有对应 extractor 的站，只能靠扩展嗅到真实 m3u8 / mp4 再由 `fast` 通道下载。
- **扩展未上架**：只能开发者模式加载；Chrome 重启后若提示「已停用开发者模式扩展」，重新开启即可。
- **嗅探列表不持久化**：重启后清空（下载任务与设置会持久化）。
- **yt-dlp 进度是估算**：按输出文件大小推算，遇到分片流可能略跳。
- **aria2 子进程**：应用被强制结束时可能留下 aria2c 孤儿进程，下次启动会尝试清理；正常退出会带走。
- **不支持多边缘 IP 分绑**：同一 URL 通常只有一个 CDN 边缘，多连接共享同一条链路带宽，做不到 IDM 那种按 DNS 多 A 记录分 IP。

---

## 开发路线

- [ ] Windows / Linux 实机回归与 CI（GitHub Actions 双平台 `cargo check`）
- [ ] 嗅探列表持久化 + 按域名折叠
- [ ] 任务详情页（分片速度曲线、失败片重试）
- [ ] 代理设置、UA / Referer 自定义
- [ ] 代码签名与自动更新（Tauri updater）
- [ ] 扩展支持 Firefox / Edge

---

## 致谢

FastSave 站在这批开源项目的肩膀上，感谢作者与维护者：

| 项目 | 在本项目里的用途 | 许可证 | 链接 |
| --- | --- | --- | --- |
| **Tauri 2** | 桌面壳、窗口管理、系统托盘、打包 | MIT / Apache-2.0 | [tauri.app](https://tauri.app) |
| **Rust** | 下载引擎、探测、IPC 全部用 Rust 写 | MIT / Apache-2.0 | [rust-lang.org](https://www.rust-lang.org) |
| **reqwest** | HEAD 探测与多线程 Range 分片请求 | MIT / Apache-2.0 | [seanmonstar/reqwest](https://github.com/seanmonstar/reqwest) |
| **tokio** | 异步运行时（任务调度、限速、子进程） | MIT | [tokio.rs](https://tokio.rs) |
| **serde / serde_json** | `settings.json`、`tasks.json`、aria2 JSON-RPC 报文 | MIT / Apache-2.0 | [serde.rs](https://serde.rs) |
| **tiny_http** | 本地嗅探服务（`127.0.0.1:17890`） | MIT / Apache-2.0 | [tiny-http](https://github.com/tiny-http/tiny-http) |
| **aria2c** | 磁力 / BT / 无 Range 直链通道（随包分发） | GPL-2.0 | [aria2.github.io](https://aria2.github.io) |
| **yt-dlp** | 视频站点解析与下载 | Unlicense | [yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp) |
| **FFmpeg / ffprobe** | 抽帧缩略图、时长与编码探测 | LGPL-2.1+（官方构建可能含 GPL 组件） | [ffmpeg.org](https://ffmpeg.org) |

本仓库自身的代码是 MIT；上表里的外部程序是**独立进程 + 随包分发**，各自仍按其许可证授权。若你要二次分发带 `bin/` 的安装包，请一并保留 aria2c / yt-dlp / FFmpeg 的许可证文本与源码获取方式（后续会补一份 `THIRD_PARTY_NOTICES`）。

---

## 作者

- GitHub：[@logicloop86](https://github.com/logicloop86)
- 本项目：[logicloop86/FastSave](https://github.com/logicloop86/FastSave)
- 其他开源项目：[github.com/logicloop86?tab=repositories](https://github.com/logicloop86?tab=repositories)

发现 bug 或有功能建议，直接开 [Issue](https://github.com/logicloop86/FastSave/issues)；涉及嗅探扩展抓不到资源时，请附上目标页面 URL 与扩展的 Console 输出。

---

## 许可

MIT，见 [LICENSE](LICENSE)。第三方组件的许可见上方[致谢](#致谢)。


