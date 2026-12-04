# FastSave

[简体中文](README.md) ｜ **English**

<p align="center"><img src="src-tauri/icons/icon.png" width="120" alt="FastSave"></p>

[![Release](https://img.shields.io/github/v/release/logicloop86/FastSave?label=version&color=2f6fed)](https://github.com/logicloop86/FastSave/releases)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-6f87a0)](#windows-and-macos-compatibility)
[![License: MIT](https://img.shields.io/badge/license-MIT-4c9f70)](LICENSE)

A cross-platform downloader built with **Rust + [Tauri 2](https://tauri.app)**, currently at **0.4.6**.

It puts three things in one window: **multi-threaded Range downloads for direct links**, **video-site parsing and downloading**, and **browser resource sniffing**. The UI is a task table: a custom title bar, a toolbar, categories on the left, and columns for name, size, status, progress, speed and time remaining. The status bar shows the task count, total speed, download folder and free disk space.

Source and feedback: [github.com/logicloop86/FastSave](https://github.com/logicloop86/FastSave) · [Releases](https://github.com/logicloop86/FastSave/releases) · [Issues](https://github.com/logicloop86/FastSave/issues)

---

## Screenshots

<p align="center"><img src="docs/main.png" alt="FastSave main window: toolbar, categories and task table" width="100%"></p>

<p align="center"><em>Main window. The bar is overall progress; an active task also shows one strip for each connection. The tasks in the picture are demo data.</em></p>

<table>
<tr>
<td width="50%"><img src="docs/settings.png" alt="Download settings: folder, concurrent tasks, connections per task, global speed limit"></td>
<td width="50%"><img src="docs/tray.png" alt="Background and tray: keep downloading after closing, autostart, magnet handler"></td>
</tr>
<tr>
<td align="center"><em>Download settings: folder, concurrency, connections and global limit, applied immediately</em></td>
<td align="center"><em>Background and tray: keep downloading after closing, autostart, <code>magnet:</code> handler</em></td>
</tr>
</table>

> The main screenshot is the current task table; the sample tasks are demo data. The settings and tray screenshots are from v0.4.1, and those two surfaces have not changed.

---

## Highlights

- **One window for the whole job**: the toolbar adds, pauses, resumes, opens and deletes; the sidebar filters by category and kind; the table shows progress. Settings and trash stay in the same window.
- **Shards are 1:1 with connections, all starting and finishing together**: shard count = connection count (2–16, default 8). A 120 MB file with 8 connections becomes 8 × 15 MB slices that all run and end together — never "first eight first, next eight waiting".
- **Three engines, chosen automatically**: direct links with Range support use Rust's native sharding; magnets / BT / failed probes go to the bundled aria2; video sites go to yt-dlp. The UI sees one task; the backend picks the lane.
- **Per-shard resume**: every shard continues from the bytes already written, so pausing and resuming never restarts a whole slice; unfinished tasks are marked paused after an app restart and continue on click.
- **Failures recover on their own**: a failed shard retries with exponential backoff from 0.6 s (capped at 10 s, up to 200 times), a fully failed round gets two more rounds, and the status says "Interrupted N times, reconnecting in X s".
- **Resources from your browser can join too**: a Chrome extension POSTs media URLs to a local sniff service, deduplicated by URL; modes are "notify only / queue without starting / start immediately", and automatic take-over only applies to explicit file types such as mp4, mkv, mp3, zip and iso — `m3u8` / `m4s` / `ts` fragments only ever land in the list.
- **Downloads keep running after you close the window**: it minimizes to the system tray by default, with optional "minimize to tray", autostart and "start hidden"; it also handles `magnet:` links, forwards to a single instance, and supports the `fastsave://` protocol.
- **External engines are optional, and missing ones degrade gracefully**: aria2c / yt-dlp / ffmpeg are not bundled; they are looked up in "bin folder → bundled resources → PATH", and whatever is missing only disables its own feature — direct-link sharding always works.
- **Same experience on Windows and macOS**: Windows gets a custom borderless title bar, macOS keeps the native traffic lights; `Ctrl+K` / `⌘K` both focus the search box.
- **Version and updates built in**: the title bar shows the real version. The About page checks GitHub Releases and, when a newer one exists, lists the notes and a download link.

---

## Install (no build required)

Official installers are published on [GitHub Releases](https://github.com/logicloop86/FastSave/releases). Running the app requires neither Rust nor Node.

| Platform | Installer | Size | Requirements |
| --- | --- | --- | --- |
| Windows 10 / 11 (x64) | `FastSave_0.4.6_x64-setup.exe` (NSIS) | ~2 MB | WebView2 required (bundled on Win11; the Win10 installer guides you to install it) |
| macOS (Apple Silicon + Intel) | `FastSave_0.4.6_universal.dmg` | see release page | Open the DMG in Finder and drag FastSave into Applications |

**Windows install**

The wizard offers "install for me only" or "install for all users". Installing into `Program Files` requests administrator rights; before copying files the installer checks that the target folder is writable, and if FastSave is already there it asks before overwriting (download history and settings are kept). Quit FastSave from the tray before an overwrite install so files are not locked.

**macOS install**

Open the DMG and drag `FastSave.app` into Applications. Gatekeeper blocks the first launch — right-click → Open, or run:

```bash
xattr -dr com.apple.quarantine /Applications/FastSave.app
```

**External engines are not in the installer**

The installer ships the app only. Drop these executables into the engine folder as needed; direct multi-threaded downloads do not require them:

- Windows: `%APPDATA%\FastSave\bin\`
- macOS: `~/Library/Application Support/FastSave/bin/`

| File | Purpose | If missing |
| --- | --- | --- |
| `aria2c` | Magnets / BT / direct links without Range support | Those tasks are unavailable; direct sharding still works |
| `yt-dlp` | YouTube / Bilibili and other video sites | Video-site parsing fails; direct links still work |
| `ffmpeg` + `ffprobe` | Thumbnails, audio/video merge, duration and codec badges | No thumbnails and no audio/video merge |

On macOS you can `brew install aria2 yt-dlp ffmpeg`; on Windows download each exe from its release page into the bin folder. Lookup order is described in [External dependencies](#external-dependencies-aria2c--yt-dlp--ffmpeg).

> The Windows installer is not Authenticode-signed and the macOS build is not notarized, so the OS may warn you (SmartScreen: "More info → Run anyway").

---

## Contents

- [Screenshots](#screenshots)
- [Highlights](#highlights)
- [Features](#features)
- [Download engine: three lanes](#download-engine-three-lanes)
- [UI layout](#ui-layout)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Quick start](#quick-start)
- [External dependencies (aria2c / yt-dlp / ffmpeg)](#external-dependencies-aria2c--yt-dlp--ffmpeg)
- [Windows and macOS compatibility](#windows-and-macos-compatibility)
- [Chrome sniffing extension](#chrome-sniffing-extension)
- [Local sniff API](#local-sniff-api)
- [Data folders, ports and shortcuts](#data-folders-ports-and-shortcuts)
- [Known limitations](#known-limitations)
- [Changelog](#changelog)
- [Roadmap](#roadmap)
- [Acknowledgements](#acknowledgements)
- [Author and license](#author-and-license)

---

## Features

### Downloads

- **Multi-threaded Range sharding**: a `HEAD` request probes `Content-Length` and `Accept-Ranges` (falling back to `Range: bytes=0-0`), then the file is split by "shards = connections". Connections range from 2 to 16, default 8; every shard starts and finishes together.
- **Resume**: each shard continues from the bytes already written, so resuming after a pause never re-downloads a whole slice; unfinished tasks are set to paused after a restart and continue on click.
- **Automatic retry**: a failed shard retries from 0.6 s with exponential backoff (capped at 10 s, up to 200 tries); if a whole round fails the task backs off 3 s / 5 s for two more rounds; yt-dlp tasks retry twice (3 s / 5 s). Status shows "Interrupted N times, reconnecting in X s" or "Retrying in X s · reason".
- **Deduplication**: the same URL already queued and neither deleted nor errored will not create another task.
- **Task lifecycle**: pause / resume / start all / pause all / move to trash / restore / delete permanently / clear completed; failed or completed tasks can be re-downloaded.
- **Global speed limit**: a token bucket shared across tasks; set 0 in settings for unlimited.
- **Disk stats**: the status bar reads free space on the download folder's volume.
- **Type icons**: the table marks a task as video, audio or file. ffmpeg / ffprobe still extract frames, merge audio and video, and read duration, resolution and codec; if they are missing, only that extra information is absent and the download still runs.

### Videos and web video

- "Add URL" opens "New download". Paste or type an address and click "Identify": a direct file shows its name and size, a web video lists qualities, and you can change the connection count for this task. The save folder can be overridden for this download only. "Start download" begins immediately; "Download later" adds the task paused.
- HLS, DASH and new YouTube tasks download fragments concurrently per task (`--concurrent-fragments`), then ffmpeg merges audio and video. Real concurrency depends on fragment count and the origin.
- **JS runtime for YouTube**: recent yt-dlp needs deno (or node) to solve YouTube signatures. On Windows the first launch downloads deno into the bin folder (~45 MB, via the system proxy, skipped on failure) and passes `--js-runtimes` explicitly. On macOS install `deno` yourself or put `node` on PATH.
- Progress while downloading is one overall bar, with the percent written on it. When there are two or more connections, a strip underneath shows each one: green is finished, blue is receiving, gray has not started, and a failed slice is marked red. Finished tasks and tasks whose file was deleted hide that strip.

### Resource sniffing

- A local sniff service listens on `127.0.0.1:17890`; the Chrome extension POSTs media URLs from pages, they are deduplicated by URL and appear on the "Resource sniffing" page.
- The left sidebar's Categories include "Sniff" and show the pending count. The table still shows a banner "The extension sniffed N resources, waiting for you" with "Add all" or "Ignore this batch".
- Three handling modes (Settings → Resource sniffing):
  - **Notify me only**: only adds to the list, download on click (default).
  - **Queue without starting**: creates tasks but leaves them paused until you start.
  - **Start immediately**: creates tasks and starts downloading.
- Automatic take-over only applies to explicit file extensions (mp4 / mkv / mp3 / flac / zip / pdf / iso, etc.); pages, images and `m3u8` / `m4s` / `ts` fragments only ever land in the list, so you never pull a pile of fragments.

### Background and system integration

- **System tray**: closing the window sends it to the tray and keeps downloading by default; optional "minimize to tray" and "start hidden in tray". The tray menu has show window, start all, pause all, quit.
- **Autostart** and **`magnet:` handler** (double-click a magnet link anywhere and FastSave takes it). Both are Windows-only today; on macOS the toggles do not create system registrations.
- **Single instance**: a second launch does not open another window; links are forwarded to the running instance.
- **`fastsave://` protocol**: when the app is closed, the extension's "Download this video" launches it via the protocol and starts the task directly.
- **Clipboard history**: keeps the last 8 links read from the clipboard. Open it from the title bar and click one to fill the new-download address.
- **Update check**: reads the latest GitHub Releases version (6-hour cache). When a newer version exists, About lists the notes and a download link. The title bar only shows the current version.
- **Component status**: settings show the actual aria2c / yt-dlp / ffmpeg versions, and yt-dlp can self-update with one `-U`.

### UI

- Title bar: brand and real version, clipboard and window buttons. Windows uses a custom borderless title bar (drag, maximize and close all in-app), not the system title bar, and there is no File / Tasks application menu. macOS keeps the native traffic lights and hides the custom window buttons. GitHub lives on the About page.
- Toolbar: Add URL, Resume, Pause, Pause all, Delete, Open, Open folder, Clear, Options, and a search box on the right. Pause, Delete and Open enable according to the selected task. Double-clicking a finished task opens the file.
- Sidebar: Categories are All downloads, Downloading, Completed, Sniff and Trash; Kinds are Video, Audio and Files.
- Table columns: name, size, status, progress, speed, time remaining. Progress is one overall bar; an unfinished task with more than one connection also shows a strip for each connection.
- "New download": address, paste, identify, qualities, connections for this task, save folder, plus Cancel, Download later and Start download.
- Settings is a modal with five panes: download, background & tray, resource sniffing, engines & components, about.
- Folder picking is an in-app browser: parent, breadcrumbs, common locations, new folder. Opened from New download, the chosen folder applies only to that task.
- `⌘K` (macOS) / `Ctrl+K` (Windows) focuses search; window size is remembered.

---

## Download engine: three lanes

| Lane | Trigger | Implementation | Progress source |
| --- | --- | --- | --- |
| `fast` | HEAD / Range found a length and Range is supported | Native Rust `reqwest` multi-threaded sharding, shards = connections (2–16) | Sum of each shard's `done/total` |
| `aria` | Magnet / BT / no Range / probe failed | Bundled aria2c JSON-RPC (random local secret, port from 17161, first free) | `aria2.tellStatus` polling |
| `ytdlp` | A video site matched | yt-dlp child process + `--concurrent-fragments` + `--js-runtimes` + `--retry-sleep` | Process output / output file size |

Sharding rules:

- **Shards = connections, 1:1**. "Connections per task" ranges 2–16; a value of 1 still runs 2.
- 120 MB file / 8 connections → 8 × 15 MB slices, all starting and ending together.
- Files under 1 MB are written on a single connection, no slicing.
- Each shard is at least 1 MB: if the file is smaller than "connections × 1 MB", only the shards that can actually be cut are used.

Failure policy:

| Level | Retry | Notes |
| --- | --- | --- |
| Single shard | Exponential backoff from 0.6 s, capped at 10 s, up to 200 tries | Reset when data arrives; downloaded bytes are kept |
| Whole task (`fast`) | When every shard errors, two more rounds at 3 s / 5 s | Status says "Interrupted N times, reconnecting in X s" |
| Whole task (`yt-dlp`) | Retryable errors get 2 more tries at 3 s / 5 s | Status says "Retrying in X s · reason" |
| aria2 | `--max-tries=30 --retry-wait=2` | aria2 retries by itself |

Pause is soft (shards exit at slice boundaries and keep their connections); delete is a hard cancel. Neither triggers automatic reconnects.

---

## UI layout

```
┌ Title bar ────────────────────────────────────────────────────────────────┐
│ FastSave v0.4.6                                          Clipboard  ─ □ ✕ │
├ Toolbar ──────────────────────────────────────────────────────────────────┤
│ Add URL  Resume  Pause  Pause all │ Delete  Open  Folder  Clear │ Options   │
├ Sidebar ────────┬ Task table ─────────────────────────────────────────────┤
│ Categories      │ Name      Size   Status   Progress        Speed   ETA   │
│  All            │ file      …      Active   ████ 72%                      │
│  Downloading    │                             ▓▓▓▓▒░░░  connections        │
│  Completed      │                                                          │
│  Sniff          │                                                          │
│  Trash          │                                                          │
│ Kinds           │                                                          │
│  Video Audio Files│                                                     │
├─────────────────┴─────────────────────────────────────────────────────────┤
│ N tasks    Total speed    folder                            free space    │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Title bar**: version, clipboard history and window buttons. Sniff is in the sidebar; GitHub is on About.
- **Toolbar**: resume, pause, delete and open the selected task. "Add URL" opens New download; "Options" opens settings.
- **Task table**: one row per task. Overall progress sits on the green bar; an unfinished task with at least two connections also shows each connection underneath.
- **Status bar**: always shows the task count, total speed, download folder and free space. The folder button changes the default save location.

---

## Architecture

```
┌──────────────────────── Tauri 2 WebView (ui/) ────────────────────────┐
│ index.html + styles.css + app.js (plain JS, no framework, no build)    │
│  state: view / kinds / query / page  →  renderTasks / renderCounts …   │
│  version & updates: __TAURI__.app.getVersion() + GitHub releases/latest│
└───────────────────────────────▲───────────────────────────────────────┘
                                │ window.__TAURI__.core.invoke
┌───────────────────────────────┴────────── Rust (src-tauri/src/) ──────┐
│ lib.rs                                                                 │
│  ├─ Engine: tasks / settings / limiter / ctls / aria handles            │
│  ├─ fast engine: probe → slice → concurrent writes at file offsets      │
│  ├─ aria2 wrapper: child process + JSON-RPC (17161+, random secret)     │
│  ├─ yt-dlp wrapper: spawn / kill / parse formats / retries / deno setup │
│  ├─ sniff service: tiny_http 127.0.0.1:17890, fixed token check         │
│  ├─ single instance & protocol: 17899 forwarding, fastsave:// launch    │
│  ├─ tray, autostart, magnet handler, window size memory                 │
│  └─ thumbnails: ffmpeg frame + ffprobe metadata                         │
│ platform.rs                                                            │
│  └─ open / reveal / pick_dir / clipboard / disk / kill / tool_exe / paths│
└────────────────────────────────────────────────────────────────────────┘
```

Key points:

- **No frontend build**: `ui/` is static, `tauri.conf.json` uses `frontendDist: "../ui"`. Changing the UI only needs `cargo build` (assets are embedded in the binary).
- **Engines are not bundled**: the repo contains no aria2c / yt-dlp / ffmpeg; at runtime they are looked up in "bin folder → bundled resources → PATH", and absence only degrades features instead of crashing.
- **Security boundaries**: the sniff service binds to loopback only and requires `X-DL-Token: fastsave-local`; the single-instance lock holds `127.0.0.1:17899`; CSP is disabled (local static page, no remote content).

---

## Repository layout

```
.
├── README.md                     # Chinese README
├── README.en.md                  # English README
├── LICENSE
├── .gitignore
├── package.json                  # only for the tauri CLI (npm run dev / build)
├── docs/                         # screenshots used by the READMEs
├── .github/workflows/release.yml # dual-platform build + install checks on tags
├── extension/                    # Chrome MV3 sniffing extension (load unpacked)
│   ├── manifest.json
│   ├── bg.js                     # context menus, download takeover, webRequest to 17890
│   ├── content.js                # video button; clicked download links go to FastSave
│   ├── overlay.css
│   └── test.html / test2.html    # local sniff test pages
├── ui/
│   ├── index.html                # title bar + toolbar + task table + new download / settings
│   ├── styles.css                # design tokens, layout, progress bars, modals, responsive
│   └── app.js                    # state, filters, parsing, task table, sniffing, updates
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── tauri.windows.conf.json    # Windows borderless window + NSIS installMode
    ├── installer-hooks.nsh        # folder write check, overwrite prompt, fastsave://
    ├── capabilities/default.json
    ├── icons/                     # icon.png / icon.ico / icon.icns
    └── src/
        ├── main.rs
        ├── lib.rs                 # engine + IPC commands + sniff HTTP server
        └── platform.rs            # platform differences
```

---

## Quick start

### Prerequisites

| Dependency | Notes |
| --- | --- |
| Rust stable | <https://rustup.rs> |
| Tauri 2 system deps | macOS: Xcode Command Line Tools; Windows: **MSVC Build Tools + WebView2** |
| Node.js (optional) | Only needed for `npm run dev` / `npm run build` |
| aria2c / yt-dlp / ffmpeg (optional) | Missing ones degrade their features, see [External dependencies](#external-dependencies-aria2c--yt-dlp--ffmpeg) |

Linux additionally needs `libwebkit2gtk-4.1-dev`, `libgtk-3-dev` and more (see Tauri docs). Linux code paths exist but are not heavily tested.

### Build and run from source

```bash
# macOS / Linux
cargo build --manifest-path src-tauri/Cargo.toml
./src-tauri/target/debug/fastsave-desktop

# Windows (PowerShell)
cargo build --manifest-path src-tauri\Cargo.toml
.\src-tauri\target\debug\fastsave-desktop.exe
```

### Build release packages

```bash
# Windows x64
npm ci
npm run build -- --bundles nsis

# macOS, one DMG for Apple Silicon and Intel
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run build -- --bundles dmg --target universal-apple-darwin
```

| Platform | Artifact | Notes |
| --- | --- | --- |
| Windows | `src-tauri/target/release/bundle/nsis/FastSave_0.4.6_x64-setup.exe` | Current user / all users |
| macOS | `src-tauri/target/universal-apple-darwin/release/bundle/dmg/FastSave_0.4.6_universal.dmg` | Universal disk image |

`.github/workflows/release.yml` builds Windows and macOS on a `v*` tag (or a manual tag) and verifies:

- Windows: silently installs into a temp folder, checks the installed exe hash and bundled extension, corrupts a file and overwrites once more to prove it can restore the correct version.
- macOS: verifies the DMG, mounts it and checks that `fastsave-desktop` contains both arm64 and x86_64, plus the bundled extension and `CFBundleShortVersionString`.

> There is no code signing or notarization. macOS blocks the first launch via Gatekeeper; Windows may show SmartScreen.

### Optional: faster crates download in mainland China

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

## External dependencies (aria2c / yt-dlp / ffmpeg)

The app never downloads these binaries itself (only deno on Windows is fetched automatically). Lookup order:

1. **Engine bin folder**
   - Windows: `%APPDATA%\FastSave\bin\`
   - macOS: `~/Library/Application Support/FastSave/bin/`
   - Linux: `~/.config/FastSave/bin/`
2. Bundled resources (only when you package them yourself)
3. System `PATH` (Windows appends `.exe`)

| Tool | Purpose | If missing |
| --- | --- | --- |
| `aria2c` | Magnets / BT / direct links without Range | Those tasks fail; everything else works |
| `yt-dlp` | YouTube / Bilibili and other video parsing | Video-site parsing fails; direct links still work |
| `ffmpeg` + `ffprobe` | Frame capture, audio/video merge, duration / resolution / codec | No audio/video merge, and no duration or codec info |
| `deno` / `node` | Solving YouTube signatures for yt-dlp | Windows fetches deno automatically; macOS needs a manual install |

Network uses the system proxy: the app reads `FASTSAVE_PROXY`, `HTTPS_PROXY` and similar variables, and on Windows also reads WinINET (the settings Clash / v2rayN write).

---

## Windows and macOS compatibility

Platform differences live in `src-tauri/src/platform.rs` and the window config; business code has no `cfg` branches:

| Capability | macOS | Windows |
| --- | --- | --- |
| Window chrome | `titleBarStyle: Overlay`, native traffic lights | Borderless custom title bar, rounded corners + shadow |
| Open file / folder | `open` | `cmd /C start "" <path>` |
| Reveal in Finder / Explorer | `open -R` | `explorer /select,<path>` |
| Folder picker | In-app browser (Rust) | In-app browser (Rust) |
| Clipboard read / write | `pbpaste` / `pbcopy` | `Get-Clipboard` / `Set-Clipboard` |
| Disk capacity | `df -k` + `statvfs` | `Win32_LogicalDisk` |
| Kill process | `kill -9` | `taskkill /F` |
| Clean orphan aria2 | `pkill -f aria2c` | `taskkill /F /IM aria2c.exe` |
| Executable name | `aria2c` | `.exe` appended automatically |
| Autostart | Not implemented (toggle is Windows-only) | HKCU Run |
| Magnet handler | Not implemented (toggle is Windows-only) | HKCU protocol registration |
| deno auto-install | No (install manually) | Background download on first launch |

**Verification status**: macOS has been compiled and exercised on real hardware (sharded downloads, parsing, sniffing, settings, trash); Windows has gone through multiple real downloads, resume, hash checks, end-to-end extension tests and YouTube saves, and produces the 0.4.1 installer. GitHub Actions re-verifies both installers on every release.

---

## Chrome sniffing extension

`extension/` is an MV3 extension (**FastSave 0.2.8**, same name as the app) that does not need a store listing:

1. Open `chrome://extensions` and enable Developer mode.
2. Click "Load unpacked" and select the repo's `extension/` folder (or use "Settings → Engines & components → Copy extension path" for the packaged copy).
3. Open a video page and a download button appears at the top-right of the video. The context menu can also send a link, media, image or selected text to FastSave.

The extension does the following:

- Context menu: right-click a normal web page and choose「使用 FastSave 下载」. A link, image, video or selected address is sent as that item; empty page space downloads the page.
- Clicking a typical file-download link cancels the browser's own download and hands the address to FastSave. If the app is closed, the click itself launches it; if it is already running, the address goes straight to the local port. A download the browser already started is cancelled only after FastSave confirms it. Hold Alt and click to leave that one to the browser. Ordinary web pages and "save image as" are left alone.
- `content.js` adds a "Download this video" button to `<video>` elements, shown only on the hovered video or the largest playing one, pinned in place so it does not wander with YouTube home previews. Clicking sends the page URL and the real `src` to FastSave.
- `bg.js` uses `webRequest` to watch media and XHR responses, POSTing audio/video hits to `/sniff`, deduplicated by URL.
- When the app is not running, the extension launches it with `fastsave://grab?...` and the download starts on arrival; the server rejects reports from extensions older than 0.2.2.

If nothing is captured: first make sure FastSave is running (tray icon present), then check the extension's Service Worker console for 403 / network errors.

---

## Local sniff API

```
POST http://127.0.0.1:17890/sniff
Content-Type: application/json
X-DL-Token: fastsave-local

{
  "pageUrl": "https://www.bilibili.com/video/BV1xx411c7mD",
  "src":     "https://upos-sz-mirrorcos.bilivideo.com/ugc/abc.mp4",
  "title":   "Demo video"
}
```

Returns `{"ok":true}`. A missing token returns 403; a body that is not valid JSON or has both links empty returns 400; the body limit is 1 MB. Reports appear on the "Resource sniffing" page (in memory, cleared on restart) and can be added to downloads in one click.

Self-test:

```bash
curl -X POST http://127.0.0.1:17890/sniff \
  -H 'X-DL-Token: fastsave-local' \
  -H 'Content-Type: application/json' \
  -d '{"pageUrl":"https://example.com/a","src":"https://example.com/a.mp4","title":"test"}'
```

The extension's "Download this video" takes another path: `POST http://127.0.0.1:17899/grab` (the single-instance port), launching the app with `fastsave://grab` when needed.

---

## Data folders, ports and shortcuts

| Item | Location / value |
| --- | --- |
| App data (`tasks.json` / `settings.json` / `window.json`) | macOS `~/Library/Application Support/com.fastsave.desktop/`; Windows `%APPDATA%\com.fastsave.desktop\` |
| Engine bin | macOS `~/Library/Application Support/FastSave/bin/`; Windows `%APPDATA%\FastSave\bin\` |
| Default download folder | `~/Downloads` (change in settings or the status bar) |
| Sniff service | `127.0.0.1:17890` |
| Single instance / extension grab | `127.0.0.1:17899` |
| aria2 RPC | From `127.0.0.1:17161`, first free port, random local secret |
| Search | `⌘K` (macOS) / `Ctrl+K` (Windows) |

`settings.json` fields:

| Field | Meaning |
| --- | --- |
| `dir` | Download folder |
| `concurrency` | Concurrent tasks (1–8) |
| `limit` | Global speed limit in MB/s, 0 = unlimited |
| `threads` | Connections per task = shard count (2–16; 1 is treated as 2) |
| `close_to_tray` | Keep running in the tray after closing (default on) |
| `min_to_tray` | Also hide to tray when minimized |
| `autostart` | Start on login |
| `start_hidden` | Start directly in the tray |
| `magnet_handler` | Handle `magnet:` links |
| `sniff_mode` | `ask` / `queue` / `auto` |

IPC commands (`window.__TAURI__.core.invoke`):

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

## Known limitations

- **No code signing**: macOS needs a right-click open, Windows may show SmartScreen.
- **Install permissions**: installing into `Program Files` needs administrator rights; if the installer is launched by a low-privilege process (some remote desktop / automation setups), Windows may refuse to write — double-click the installer from Explorer instead.
- **DRM streams unsupported**: encrypted streams from Netflix, Youku, Tencent Video VIP, iQiyi and similar cannot be parsed, and retries will not help.
- **Login-gated sites need cookies**: Douyin, Xiaohongshu, Weibo, Vimeo, Reddit, Instagram, TikTok and others fail to parse until "import cookies from browser" exists.
- **Sites without extractors**: sites like Kuaishou that yt-dlp has no extractor for can only be downloaded by sniffing the real m3u8 / mp4 with the extension and using the `fast` lane.
- **Extension not published**: load `extension/` from the Chrome or Edge extensions page with Developer mode on. Turning Developer mode off disables the extension, and the context menu and download handoff disappear with it.
- **Sniff list is not persisted**: cleared on restart (download tasks and settings are persisted).
- **yt-dlp progress is estimated**: derived from the output file size and may jump on fragment streams.
- **aria2 child process**: force-quitting the app may leave an orphan aria2c, cleaned up on the next launch; a normal quit takes it along.
- **No multi-edge IP binding**: a URL usually maps to one CDN edge, so connections share one link. 8-way concurrency means "8 shards at once", not 8 server nodes; the speedup depends on whether a single connection is throttled.

---

## Changelog

### v0.4.6 (current)

- Restore the GitHub source link in the title bar.
- Sort downloads by name, size, status, progress, speed, or time remaining.
- Show labels for common task actions and move link copying and removal into the More menu.

### v0.4.5

- Keep the new download controls visible in small windows and process links from the browser and clipboard in order.
- Decode HTTP download filenames and identify share links that return HTML pages.
- Add status-aware task shortcuts and a desktop context menu. Browser extension 0.2.8 adds a direct FastSave download command.

### v0.4.4

- Extension 0.2.7: clicking a download link cancels the browser's own download and hands the address to FastSave. A closed app is launched by that click; a running app receives the address directly. A download the browser already started is cancelled only after FastSave confirms it.
- The context menu stays as「使用 FastSave 下载」and is no longer cleared when the extension background wakes up.
- The same external link is accepted only once within a few seconds. Magnet links and direct files with no quality list start downloading immediately.

### v0.4.3

- The main window shrinks with its width: all six task columns stay inside the window, and "time remaining" is no longer cut off at the right edge.
- Sidebar icons no longer take width away from the labels, so "All downloads" and "Downloading" stay fully visible in a narrow window. A selected kind uses a different background from the current view.

### v0.4.2

- The main window is now a custom title bar, a toolbar, sidebar categories and a task table. Progress is one overall bar; an unfinished task with more than one connection also shows a strip for each connection.
- "Add URL" opens New download: identify the address, pick a quality, choose a folder for this task, then start now or download later (the task is created paused).
- Extension 0.2.5: the context menu sends the target to FastSave, and clicking a typical download link does too. Hold Alt and click to keep the browser download.

### v0.4.1

- The top bar now always shows the resource-sniffing entry, the real version and a GitHub link; the extension reports media to the desktop again and the sniff list deduplicates by URL.
- The About page checks for updates: reads the latest GitHub Releases version, flips the top-bar badge when one exists, and shows release notes with a download link.
- Video shard cells show the accumulated progress of their fixed shard group, and switching to audio keeps the completed video track's state.
- Windows installer: supports current-user / all-users installs, checks folder permissions before writing, asks before overwriting, and fixes low-privilege installers failing to write the target folder.
- Added `installer-hooks.nsh` (folder checks, `fastsave://` registration) and the Windows borderless window config.
- The release workflow now verifies Windows silent/overwrite installs and the macOS universal architecture.

### v0.4.0

- **Shards are now 1:1**: shards = connections, at least 2, all eight slices starting and ending together; the setting is renamed "Connections per task", and 1 is treated as 2.
- **Concurrent web-video fragments**: yt-dlp gets `--concurrent-fragments`, so HLS / DASH no longer download fragment by fragment.
- **Automatic retry**: yt-dlp tasks retry twice with backoff, fast tasks run two more rounds, and cards show the reason.
- **Automatic deno install when YouTube lacks a JS runtime**: Windows detects deno / node and downloads deno into bin if missing, passing `--js-runtimes` explicitly.
- **Chrome extension renamed to FastSave (0.2.x)**: `/grab` prefers the real media URL, the extension honors `content-type` and `type=media`, and ts / m4s fragments are not recorded.
- **Shard progress cells redesigned**: each cell shows the accumulated percentage of its shard group (100% / 99% / 50% / 0%), completed cells stay green and unfinished ones fill by progress.

### v0.3.x and earlier

The UI became a single-page workbench, adding a dynamic worker pool, resume, trash, the resource sniffing service and the settings modal.

---

## Roadmap

- [ ] Code signing and notarization (Windows Authenticode / macOS notarization)
- [ ] In-app auto-update (Tauri updater)
- [ ] Persist the sniff list + group by domain
- [ ] Import cookies from the browser
- [ ] Task detail page (per-shard speed curves, retry a failed shard)
- [ ] Proxy settings, custom UA / Referer
- [ ] Edge / Firefox extension support

---

## Acknowledgements

FastSave stands on the shoulders of these open-source projects:

| Project | Used for | License | Link |
| --- | --- | --- | --- |
| **Tauri 2** | Desktop shell, window management, tray, packaging | MIT / Apache-2.0 | [tauri.app](https://tauri.app) |
| **Rust** | Download engine, probing, IPC | MIT / Apache-2.0 | [rust-lang.org](https://www.rust-lang.org) |
| **reqwest** | HEAD probes and multi-threaded Range sharding | MIT / Apache-2.0 | [seanmonstar/reqwest](https://github.com/seanmonstar/reqwest) |
| **tokio** | Async runtime (scheduling, rate limiting, child processes) | MIT | [tokio.rs](https://tokio.rs) |
| **serde / serde_json** | `settings.json`, `tasks.json`, aria2 JSON-RPC | MIT / Apache-2.0 | [serde.rs](https://serde.rs) |
| **tiny_http** | Local sniff service (`127.0.0.1:17890`) | MIT / Apache-2.0 | [tiny-http](https://github.com/tiny-http/tiny-http) |
| **aria2c** | Magnet / BT / no-Range direct links | GPL-2.0 | [aria2.github.io](https://aria2.github.io) |
| **yt-dlp** | Video-site parsing and downloading | Unlicense | [yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp) |
| **FFmpeg / ffprobe** | Frame thumbnails, audio/video merge, duration and codec probing | LGPL-2.1+ | [ffmpeg.org](https://ffmpeg.org) |

This repository's own code is MIT. The external programs above are separate processes placed by the user and remain under their own licenses; if you redistribute an installer with a `bin/` folder, keep the license texts and source links for aria2c / yt-dlp / FFmpeg.

---

## Author and license

- GitHub: [@logicloop86](https://github.com/logicloop86)
- This project: [logicloop86/FastSave](https://github.com/logicloop86/FastSave)
- Other projects: [github.com/logicloop86?tab=repositories](https://github.com/logicloop86?tab=repositories)

Found a bug or have a feature request? Open an [Issue](https://github.com/logicloop86/FastSave/issues); if the sniffing extension cannot capture resources, include the target page URL and the extension's Service Worker errors.

Licensed under MIT, see [LICENSE](LICENSE).
