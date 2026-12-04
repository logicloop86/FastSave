// FastSave 桌面端（Tauri 2 + Rust）
// 引擎：aria2c（JSON-RPC）+ yt-dlp（子进程），扩展嗅探接口 127.0.0.1:17890

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

mod platform;

/* ============================ 数据模型 ============================ */

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub idx: u32,
    pub start: u64,
    pub end: u64,
    pub gid: String,
    #[serde(default)]
    pub done: u64,
    #[serde(default)]
    pub total: u64,
    #[serde(default)]
    pub speed: u64,
    #[serde(default)]
    pub status: String, // waiting | active | done | error
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub name: String,
    pub url: String,
    pub kind: String,
    pub fmt: String,
    pub status: String,
    #[serde(default)]
    pub total: u64,
    #[serde(default)]
    pub done: u64,
    #[serde(default)]
    pub speed: u64,
    #[serde(default)]
    pub dir: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub res: Option<String>,
    #[serde(default)]
    pub thumb: Option<String>,
    #[serde(default)]
    pub segments: Vec<Segment>,
    /// 直链分段数，或网页视频已观察到的分片并发上限。
    #[serde(default)]
    pub threads: u32,
    #[serde(default, skip_deserializing)]
    web_segments: Vec<WebTrackProgress>,
    #[serde(default)]
    total_estimated: bool,
    #[serde(default)]
    current_media_file: Option<PathBuf>,
    #[serde(default)]
    output_file: Option<PathBuf>,
    #[serde(default)]
    http_output_name: Option<String>,
    #[serde(default)]
    connection_limit: Option<u32>,
    /// 带明确画质的下载使用独立文件名，避免与同一视频的其他画质共用断点。
    #[serde(default)]
    label_video_output: bool,
    /// YouTube 原生分片和整轨下载使用不同的断点格式，任务创建后保持一致。
    #[serde(default)]
    youtube_fragments: bool,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub gid: Option<String>,
    #[serde(default)]
    pub sel: Option<String>, // yt-dlp 指定的清晰度/格式 id
    #[serde(default)]
    pub added_at: i64,
    /// 微信视频号这次播放地址对应的解密密钥。密钥和地址必须来自同一次响应。
    #[serde(default)]
    pub decode_key: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SniffItem {
    pub id: String,
    pub title: String,
    pub url: String,
    pub kind: String,
    #[serde(default)]
    pub page: String,
    pub at: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Settings {
    pub dir: String,
    pub concurrency: u32,
    pub limit: f64, // MB/s，0 为不限
    #[serde(default = "default_threads")]
    pub threads: u32, // 每个任务的切片（并发连接）数
    /// 关闭窗口时不退出，收进托盘继续下载
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    /// 最小化时也收进托盘
    #[serde(default)]
    pub min_to_tray: bool,
    /// 开机自动启动
    #[serde(default)]
    pub autostart: bool,
    /// 启动后直接待在托盘，不弹主窗口
    #[serde(default)]
    pub start_hidden: bool,
    /// 接管 magnet: 磁力链接（系统里双击磁力链直接丢进本软件）
    #[serde(default)]
    pub magnet_handler: bool,
    /// 嗅探到资源后怎么处理：ask=只进嗅探列表等确认 / queue=自动入队但先暂停 / auto=直接开始下载
    #[serde(default = "default_sniff_mode")]
    pub sniff_mode: String,
}

fn default_sniff_mode() -> String {
    "ask".to_string()
}

fn default_true() -> bool {
    true
}

fn default_threads() -> u32 {
    8
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            dir: String::new(),
            concurrency: 3,
            limit: 0.0,
            threads: 8,
            close_to_tray: true,
            min_to_tray: false,
            autostart: false,
            start_hidden: false,
            magnet_handler: false,
            sniff_mode: default_sniff_mode(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub download_speed: u64,
    pub upload_speed: u64,
    pub free_space: u64,
    pub total_space: u64,
    pub used_space: u64,
    pub engine: bool,
    pub ytdlp: bool,
    pub sniff_port: u16,
    pub dir: String,
}

/* ============================ 引擎状态 ============================ */

pub struct Engine {
    pub port: u16,
    pub secret: String,
    pub client: reqwest::Client,
    pub tasks: Mutex<Vec<Task>>,
    pub sniff: Mutex<Vec<SniffItem>>,
    pub settings: Mutex<Settings>,
    pub aria: Mutex<Option<Child>>,
    pub ytdlp_pids: Mutex<HashMap<String, u32>>,
    /// 每个 yt-dlp 任务已经自动重连了几次（成功一次就清零）
    pub ytdlp_tries: Mutex<HashMap<String, u32>>,
    pub alive: AtomicBool,
    pub bin_dir: PathBuf,
    pub data_dir: PathBuf,
    pub ctls: Mutex<HashMap<String, Arc<Ctl>>>,
    pub permits: Mutex<Arc<tokio::sync::Semaphore>>,
    pub limiter: Arc<Limiter>,
    /// 上次把进度落盘的时间（断点续传：掉电/崩溃后最多丢几秒进度）
    pub last_save: Mutex<Option<Instant>>,
    /// 由第二个实例 / magnet 协议转发过来的链接，等前端取走
    pending_links: Mutex<Vec<IncomingLink>>,
    /// 手动拖窗的原点（窗口左上角的物理坐标），按下时记一次
    pub drag_origin: Mutex<Option<(i32, i32)>>,
}

impl Engine {
    fn aria_exe(&self) -> PathBuf {
        self.bin_dir.join(if cfg!(windows) { "aria2c.exe" } else { "aria2c" })
    }
    fn ytdlp_exe(&self) -> Option<PathBuf> {
        let p = self.bin_dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
        if p.exists() {
            return Some(p);
        }
        which("yt-dlp")
    }
    fn download_dir(&self) -> String {
        self.settings.lock().unwrap().dir.clone()
    }
    fn save_tasks(&self) {
        if let Ok(s) = serde_json::to_string_pretty(&*self.tasks.lock().unwrap()) {
            let _ = fs::write(self.data_dir.join("tasks.json"), s);
        }
    }
    fn save_settings(&self) {
        if let Ok(s) = serde_json::to_string_pretty(&*self.settings.lock().unwrap()) {
            let _ = fs::write(self.data_dir.join("settings.json"), s);
        }
    }
}

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let p = dir.join(name);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

/* ============================ 工具函数 ============================ */

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn rand_id(prefix: &str) -> String {
    use rand::Rng;
    let n: u32 = rand::thread_rng().gen();
    format!("{}{:08x}", prefix, n)
}

/// 只用路径分隔符取末段，不按 '?' / '#' 切——视频标题里 " #hearts2hearts #h2h"
/// 这种标签非常常见，按 '#' 切会把标题从中间斩断
fn file_base(p: &str) -> String {
    p.trim().rsplit(&['/', '\\'][..]).next().unwrap_or(p).to_string()
}

fn ext_of_file(name: &str) -> String {
    match file_base(name).rsplit_once('.') {
        Some((_, e)) if e.len() <= 5 => e.to_lowercase(),
        _ => String::new(),
    }
}
fn base_name(p: &str) -> String {
    let p = p.split('?').next().unwrap_or(p);
    let p = p.split('#').next().unwrap_or(p);
    p.rsplit(&['/', '\\'][..]).next().unwrap_or(p).to_string()
}

fn strip_query(u: &str) -> String {
    u.split('?').next().unwrap_or(u).to_string()
}

fn ext_of(name: &str) -> String {
    let base = base_name(&strip_query(name));
    match base.rsplit_once('.') {
        Some((_, e)) if e.len() <= 5 => e.to_lowercase(),
        _ => String::new(),
    }
}

fn kind_of_ext(ext: &str) -> (&'static str, String) {
    let kind = match ext {
        "mp4" | "mkv" | "webm" | "avi" | "mov" | "flv" | "ts" | "m4v" | "wmv" | "m3u8" | "mpd" => "video",
        "mp3" | "flac" | "m4a" | "aac" | "wav" | "ogg" | "opus" | "wma" => "audio",
        "iso" | "img" => "iso",
        "torrent" => "torrent",
        _ => "doc",
    };
    (kind, if ext.is_empty() { "URL".into() } else { ext.to_uppercase() })
}

/// 取 URL 的 host（去掉协议、用户信息、端口和路径）。站点判断只认 host：
/// 拿整条 URL 做 contains 会被查询串里的 "youtube.com" 骗到。
fn host_of(url: &str) -> String {
    let rest = url.split("://").nth(1).unwrap_or(url);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let host = host.split(':').next().unwrap_or(host);
    host.trim_end_matches('.').to_ascii_lowercase()
}

fn is_youtube_host(host: &str) -> bool {
    ["youtube.com", "youtu.be", "youtube-nocookie.com"].iter().any(|domain|
        host == *domain || host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.')))
}

fn host_in(url: &str, hosts: &[&str]) -> bool {
    let host = host_of(url);
    hosts.iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

/// 和浏览器里点播放时一致。国内视频 CDN 看到 reqwest 默认标识、又没有来源页，
/// 仍会回 200 和 video/mp4，正文却是一段 JSON，存下来无法播放。
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// 只对播放地址补来源页。页面链接仍交给 yt-dlp 自己带，避免盖掉它的站点逻辑。
fn playback_referer(url: &str) -> Option<&'static str> {
    const DOUYIN: &[&str] = &[
        "douyinvod.com", "douyincdn.com", "byteimg.com", "ibyteimg.com", "bytecdn.cn", "pstatp.com", "snssdk.com",
    ];
    const XHS: &[&str] = &["xhscdn.com", "xhscdn.net"];
    const KUAISHOU: &[&str] = &["kwimgs.com", "yximgs.com", "kwaicdn.com", "gifshow.com", "kuaishou.com"];
    const WECHAT: &[&str] = &["video.qq.com", "wxapp.tc.qq.com", "qpic.cn", "weixin.qq.com"];
    const BILI: &[&str] = &["bilivideo.com", "bilivideo.cn", "hdslb.com"];
    if host_in(url, DOUYIN) {
        Some("https://www.douyin.com/")
    } else if host_in(url, XHS) {
        Some("https://www.xiaohongshu.com/")
    } else if host_in(url, KUAISHOU) {
        Some("https://www.kuaishou.com/")
    } else if host_in(url, WECHAT) {
        Some("https://channels.weixin.qq.com/")
    } else if host_in(url, BILI) {
        Some("https://www.bilibili.com/")
    } else if host_in(url, &["googlevideo.com"]) {
        Some("https://www.youtube.com/")
    } else {
        None
    }
}

fn with_playback(req: reqwest::RequestBuilder, url: &str) -> reqwest::RequestBuilder {
    match playback_referer(url) {
        Some(referer) => req.header("Referer", referer).header("Origin", referer.trim_end_matches('/')),
        None => req,
    }
}

fn playable_header(bytes: &[u8]) -> bool {
    if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        return true;
    }
    bytes.starts_with(b"RIFF")
        || bytes.starts_with(b"OggS")
        || bytes.starts_with(b"ID3")
        || bytes.starts_with(b"fLaC")
        || bytes.starts_with(b"FLV")
        || bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3])
        || bytes.starts_with(b"#EXT")
        || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
        || bytes.first() == Some(&0x47)
}

/// 站点拒绝时常见的正文：纯文本 JSON 或 HTML，文件名却是 .mp4。
fn payload_is_text(path: &Path) -> bool {
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return false,
    };
    let mut buf = [0u8; 64];
    let n = std::io::Read::read(&mut file, &mut buf).unwrap_or(0);
    if n == 0 {
        return true;
    }
    let sample = &buf[..n];
    !playable_header(sample) && sample.iter().all(u8::is_ascii)
}

fn is_wechat_video_cdn(url: &str) -> bool {
    host_in(url, &["finder.video.qq.com", "findermp.video.qq.com", "wxapp.tc.qq.com"])
}

fn parse_decode_key(raw: &str) -> Option<u64> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    text.parse().ok()
}

fn wechat_file_name(url: &str) -> String {
    let mut hash = 0u32;
    for byte in url.bytes() {
        hash = hash.wrapping_mul(167).wrapping_add(byte as u32);
    }
    format!("微信视频-{hash:08x}.mp4")
}

fn file_starts_playable(path: &Path) -> bool {
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return false,
    };
    let mut buf = [0u8; 16];
    let n = std::io::Read::read(&mut file, &mut buf).unwrap_or(0);
    n >= 8 && playable_header(&buf[..n])
}

/// 视频号文件是普通 MP4，但开头 128KB 用 decode_key 生成的 ISAAC64 密钥流异或过。
const CHANNELS_PREFIX_BYTES: usize = 128 * 1024;

fn channels_prefix_keystream(seed: u64) -> Vec<u8> {
    const MASK_GOLDEN: u64 = 0x9e37_79b9_7f4a_7c13;
    const WORDS: usize = 256;
    fn mix(v: &mut [u64; 8]) {
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *v;
        a = a.wrapping_sub(e);
        f ^= h >> 9;
        h = h.wrapping_add(a);
        b = b.wrapping_sub(f);
        g ^= a << 9;
        a = a.wrapping_add(b);
        c = c.wrapping_sub(g);
        h ^= b >> 23;
        b = b.wrapping_add(c);
        d = d.wrapping_sub(h);
        a ^= c << 15;
        c = c.wrapping_add(d);
        e = e.wrapping_sub(a);
        b ^= d >> 14;
        d = d.wrapping_add(e);
        f = f.wrapping_sub(b);
        c ^= e << 20;
        e = e.wrapping_add(f);
        g = g.wrapping_sub(c);
        d ^= f >> 17;
        f = f.wrapping_add(g);
        h = h.wrapping_sub(d);
        e ^= g << 14;
        g = g.wrapping_add(h);
        *v = [a, b, c, d, e, f, g, h];
    }
    let mut result = [0u64; WORDS];
    result[0] = seed;
    let mut memory = [0u64; WORDS];
    let mut state = [MASK_GOLDEN; 8];
    for _ in 0..4 {
        mix(&mut state);
    }
    for pass in 0..2 {
        for start in (0..WORDS).step_by(8) {
            for (j, word) in state.iter_mut().enumerate() {
                let source = if pass == 0 { result[start + j] } else { memory[start + j] };
                *word = word.wrapping_add(source);
            }
            mix(&mut state);
            memory[start..start + 8].copy_from_slice(&state);
        }
    }
    let (mut aa, mut bb, mut cc) = (0u64, 0u64, 0u64);
    let mut output = vec![0u8; CHANNELS_PREFIX_BYTES];
    let mut written = 0;
    while written < CHANNELS_PREFIX_BYTES {
        cc = cc.wrapping_add(1);
        bb = bb.wrapping_add(cc);
        for i in 0..WORDS {
            let x = memory[i];
            let transformed = match i % 4 {
                0 => !(aa ^ (aa << 21)),
                1 => aa ^ (aa >> 5),
                2 => aa ^ (aa << 12),
                _ => aa ^ (aa >> 33),
            };
            aa = transformed.wrapping_add(memory[(i + 128) % WORDS]);
            let y = memory[((x >> 3) & 255) as usize].wrapping_add(aa).wrapping_add(bb);
            memory[i] = y;
            bb = memory[((y >> 11) & 255) as usize].wrapping_add(x);
            result[i] = bb;
        }
        for word in result.iter().rev() {
            if written == CHANNELS_PREFIX_BYTES {
                break;
            }
            output[written..written + 8].copy_from_slice(&word.to_be_bytes());
            written += 8;
        }
    }
    output
}

fn apply_channels_prefix(data: &mut [u8], offset: u64, stream: &[u8]) {
    let Ok(start) = usize::try_from(offset) else {
        return;
    };
    if start >= CHANNELS_PREFIX_BYTES || start >= stream.len() {
        return;
    }
    let count = data.len().min(CHANNELS_PREFIX_BYTES - start).min(stream.len() - start);
    for (byte, key) in data[..count].iter_mut().zip(&stream[start..start + count]) {
        *byte ^= *key;
    }
}

fn decrypt_channels_prefix(path: &Path, key: u64) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let mut file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
    let mut buf = vec![0u8; CHANNELS_PREFIX_BYTES];
    let n = file.read(&mut buf)?;
    if n == 0 {
        return Ok(());
    }
    let stream = channels_prefix_keystream(key);
    apply_channels_prefix(&mut buf[..n], 0, &stream);
    file.seek(SeekFrom::Start(0))?;
    file.write_all(&buf[..n])?;
    Ok(())
}

/// 有密钥就解开视频号文件头。已经是可播放文件时不再异或，避免解两次又变回去。
fn finish_wechat_file(path: &Path, key: Option<u64>) -> Result<Option<PathBuf>, String> {
    if !path.is_file() {
        return Err("找不到下载好的微信视频".into());
    }
    if let Some(key) = key {
        if !file_starts_playable(path) {
            decrypt_channels_prefix(path, key).map_err(|error| format!("微信视频解密失败：{error}"))?;
        }
    }
    if !file_starts_playable(path) {
        return Err(if key.is_some() {
            "微信视频解密后仍然不能播放。请回到页面重新播放，再用下载按钮试一次。".into()
        } else {
            "这是加密的微信视频。请先在视频号页面播放，再用视频上的下载按钮保存，这样才会带上解密密钥。".into()
        });
    }
    let name = path.file_name().and_then(|item| item.to_str()).unwrap_or("");
    if matches!(ext_of_file(name).as_str(), "mp4" | "mkv" | "webm" | "mov" | "m4v") {
        return Ok(None);
    }
    let dest = path.with_extension("mp4");
    if dest != path {
        std::fs::rename(path, &dest).map_err(|error| format!("无法把微信视频改成 mp4：{error}"))?;
        return Ok(Some(dest));
    }
    Ok(None)
}

/// yt-dlp 能按页面地址解析出完整视频的站点。短链（v.douyin.com、xhslink.com）也算在内。
fn is_extractor_site(url: &str) -> bool {
    const HOSTS: &[&str] = &[
        "youtube.com", "youtu.be", "youtube-nocookie.com", "bilibili.com", "b23.tv",
        "douyin.com", "iesdouyin.com", "xiaohongshu.com", "xhslink.com", "ixigua.com", "weibo.com",
        "tiktok.com", "vimeo.com", "twitter.com", "x.com", "instagram.com", "facebook.com",
        "twitch.tv", "dailymotion.com", "acfun.cn", "douyu.com", "huya.com", "youku.com",
        "iqiyi.com", "v.qq.com", "sohu.com", "pearvideo.com", "cctv.com",
    ];
    host_in(url, HOSTS)
}

/// 这些页面 yt-dlp 还没有提取器。播放器里的真实地址靠浏览器扩展嗅探。
fn is_sniff_only_site(url: &str) -> bool {
    const HOSTS: &[&str] = &["kuaishou.com", "gifshow.com", "weixin.qq.com"];
    host_in(url, HOSTS)
}

fn is_media_site(url: &str) -> bool {
    is_extractor_site(url) || is_sniff_only_site(url)
}

fn is_direct_media_ext(url: &str) -> bool {
    matches!(
        ext_of(url).as_str(),
        "mp4" | "webm" | "m4v" | "mkv" | "mov" | "flv" | "avi" | "wmv" | "ts" | "m4s"
            | "mp3" | "m4a" | "aac" | "opus" | "flac" | "wav" | "ogg"
    )
}

fn wants_ytdlp(url: &str) -> bool {
    let ext = ext_of(url);
    // 清单文件：必须交给 yt-dlp 拉分片、合并音画
    if matches!(ext.as_str(), "m3u8" | "mpd") {
        return true;
    }
    // 直接指向媒体文件：走 fast/aria 通道，能按 Range 拆多线程；
    // 同时避免 youtube.com 上的 success.mp3 这类提示音被当成「视频站页面」去解析。
    if is_direct_media_ext(url) {
        return false;
    }
    is_extractor_site(url)
}

/// 抖音、小红书、微博这些站，公开页经常也要浏览器里的登录态才能解析。
fn needs_browser_cookies(url: &str) -> bool {
    const HOSTS: &[&str] = &[
        "douyin.com", "iesdouyin.com", "xiaohongshu.com", "xhslink.com", "weibo.com", "tiktok.com",
        "instagram.com", "twitter.com", "x.com", "youku.com", "iqiyi.com", "v.qq.com",
    ];
    host_in(url, HOSTS)
}

fn is_direct_file(url: &str) -> bool {
    let ext = ext_of(url);
    matches!(
        ext.as_str(),
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "iso" | "img" | "dmg" | "pkg"
            | "exe" | "msi" | "apk" | "deb" | "rpm" | "pdf" | "doc" | "docx" | "xls" | "xlsx"
            | "ppt" | "pptx" | "mp4" | "mkv" | "webm" | "avi" | "mov" | "mp3" | "flac" | "m4a"
            | "wav" | "jpg" | "jpeg" | "png" | "gif" | "webp" | "gguf" | "bin" | "torrent"
    )
}

/* ============================ aria2 JSON-RPC ============================ */

async fn rpc(engine: &Engine, method: &str, params: Value) -> Result<Value, String> {
    let mut arr: Vec<Value> = vec![json!(format!("token:{}", engine.secret))];
    if let Value::Array(items) = params {
        arr.extend(items);
    }
    let body = json!({ "jsonrpc": "2.0", "id": "fastsave", "method": method, "params": arr });
    let res = engine
        .client
        .post(format!("http://127.0.0.1:{}/jsonrpc", engine.port))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("rpc 连接失败: {e}"))?;
    let data: Value = res.json().await.map_err(|e| format!("rpc 解析失败: {e}"))?;
    if let Some(err) = data.get("error") {
        return Err(err.get("message").and_then(|m| m.as_str()).unwrap_or("aria2 错误").to_string());
    }
    Ok(data.get("result").cloned().unwrap_or(Value::Null))
}

async fn aria_add_uri(engine: &Engine, url: &str, dir: &str, referer: Option<&str>, pause: bool, output_name: Option<&str>) -> Result<String, String> {
    // 每个任务按当前「连接数」设置切片，8 连接就是 8 个分片
    let threads = conn_count(engine.settings.lock().unwrap().threads);
    let mut opts = json!({
        "dir": dir,
        "split": threads.to_string(),
        "max-connection-per-server": threads.to_string(),
        "min-split-size": "1M",
        "continue": "true",
        "user-agent": BROWSER_UA,
    });
    if let Some(name) = output_name {
        opts["out"] = json!(name);
    }
    let referer = referer.filter(|r| !r.is_empty()).or_else(|| playback_referer(url));
    if let Some(r) = referer {
        opts["referer"] = json!(r);
    }
    if pause {
        opts["pause"] = json!("true");
    }
    let r = rpc(engine, "aria2.addUri", json!([[url], opts])).await?;
    r.as_str().map(|s| s.to_string()).ok_or_else(|| "aria2 未返回 gid".to_string())
}

async fn aria_add_torrent(engine: &Engine, url: &str, dir: &str, pause: bool) -> Result<String, String> {
    let mut opts = json!({ "dir": dir, "seed-time": "0", "bt-save-metadata": "true" });
    if pause {
        opts["pause"] = json!("true");
    }
    let r = rpc(engine, "aria2.addUri", json!([[url], opts])).await?;
    r.as_str().map(|s| s.to_string()).ok_or_else(|| "aria2 未返回 gid".to_string())
}

/* ======================== 多线程切片下载器 ======================== */

struct Probe {
    len: u64,
    ranges: bool,
    name: Option<String>,
    content_type: Option<String>,
    url_name: Option<String>,
}

async fn probe(url: &str) -> Option<Probe> {
    let client = reqwest::Client::builder()
        .user_agent(BROWSER_UA)
        .timeout(std::time::Duration::from_secs(25))
        .danger_accept_invalid_certs(true)
        .build()
        .ok()?;
    let mut probe = Probe { len: 0, ranges: false, name: None, content_type: None, url_name: None };
    let mut found = false;
    if let Ok(res) = with_playback(client.head(url), url).send().await {
        found = res.status().is_success();
        probe.len = res
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);
        probe.ranges = res
            .headers()
            .get("accept-ranges")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.contains("bytes"))
            .unwrap_or(false);
        probe.name = res
            .headers()
            .get("content-disposition")
            .and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
            .and_then(disposition_name);
        if found {
            probe.url_name = response_url_name(res.url());
            probe.content_type = res.headers().get("content-type").and_then(|v| v.to_str().ok()).map(str::to_string);
        }
        if found && probe.len > 0 && probe.ranges {
            return Some(probe);
        }
    }
    // HEAD 不给长度时用 Range: bytes=0-0 探一次
    if !found {
        probe = Probe { len: 0, ranges: false, name: None, content_type: None, url_name: None };
    }
    let Ok(res) = with_playback(client.get(url).header("Range", "bytes=0-0"), url).send().await else {
        return found.then_some(probe);
    };
    if res.status().is_success() {
        found = true;
        probe.url_name = response_url_name(res.url()).or(probe.url_name);
        if let Some(content_type) = res.headers().get("content-type").and_then(|v| v.to_str().ok()) {
            probe.content_type = Some(content_type.to_string());
        }
        if let Some(name) = res.headers().get("content-disposition").and_then(|v| std::str::from_utf8(v.as_bytes()).ok()).and_then(disposition_name) {
            probe.name = Some(name);
        }
    }
    probe.ranges = false;
    if res.status().as_u16() != 206 {
        if res.status().as_u16() == 200 {
            probe.len = res.content_length().unwrap_or(probe.len);
        }
        return found.then_some(probe);
    }
    let total = res
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('/').next().map(|s| s.to_string()))
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    if total > 0 {
        probe.len = total;
        probe.ranges = true;
        Some(probe)
    } else {
        found.then_some(probe)
    }
}

fn disposition_name(value: &str) -> Option<String> {
    let mut quoted = false;
    let mut escaped = false;
    let mut fallback = None;
    for part in value.split(|ch| {
        if escaped {
            escaped = false;
        } else if quoted && ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            quoted = !quoted;
        } else if ch == ';' && !quoted {
            return true;
        }
        false
    }).skip(1) {
        let Some((key, raw)) = part.split_once('=') else { continue };
        let key = key.trim();
        let raw = raw.trim().trim_matches('"');
        if key.eq_ignore_ascii_case("filename*") {
            if let Some((charset, _, encoded)) = extended_filename_parts(raw) {
                let decoded = if charset.eq_ignore_ascii_case("UTF-8") {
                    percent_decode(encoded)
                } else if charset.eq_ignore_ascii_case("ISO-8859-1") {
                    percent_bytes(encoded).map(|bytes| bytes.into_iter().map(char::from).collect())
                } else {
                    None
                };
                if let Some(name) = decoded.as_deref().and_then(safe_http_name) {
                    return Some(name);
                }
            }
        } else if key.eq_ignore_ascii_case("filename") && fallback.is_none() {
            fallback = safe_http_name(&decoded_http_name(raw));
        }
    }
    fallback
}

fn extended_filename_parts(raw: &str) -> Option<(&str, &str, &str)> {
    let mut parts = raw.splitn(3, '\'');
    Some((parts.next()?, parts.next()?, parts.next()?))
}

fn percent_bytes(s: &str) -> Option<Vec<u8>> {
    let mut bytes = s.bytes();
    let mut out = Vec::with_capacity(s.len());
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let hi = char::from(bytes.next()?).to_digit(16)?;
            let lo = char::from(bytes.next()?).to_digit(16)?;
            out.push((hi * 16 + lo) as u8);
        } else {
            out.push(byte);
        }
    }
    Some(out)
}

fn percent_decode(s: &str) -> Option<String> {
    String::from_utf8(percent_bytes(s)?).ok()
}

fn decoded_http_name(raw: &str) -> String {
    percent_decode(raw).unwrap_or_else(|| raw.to_owned())
}

fn safe_http_name(raw: &str) -> Option<String> {
    let name = file_base(raw)
        .chars()
        .map(|ch| if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { ch })
        .collect::<String>();
    let name = name.trim().trim_end_matches('.');
    if name.is_empty() {
        return None;
    }
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && stem.ends_with(['1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³']);
    Some(if reserved { format!("_{name}") } else { name.to_string() })
}

fn response_url_name(url: &reqwest::Url) -> Option<String> {
    let segment = url.path_segments()?.next_back()?;
    if segment.contains('%') {
        return safe_http_name(&decoded_http_name(segment));
    }
    None
}

fn is_unattached_html(probe: &Probe, url: &str) -> bool {
    let mime = probe.content_type.as_deref().unwrap_or("").split(';').next().unwrap_or("").trim();
    let html = mime.eq_ignore_ascii_case("text/html") || mime.eq_ignore_ascii_case("application/xhtml+xml");
    html && probe.name.is_none() && !matches!(ext_of(url).as_str(), "html" | "htm" | "xhtml")
}

const SHARE_PAGE_HINT: &str = "这个链接打开的是网页，请在网盘页面点击下载，或把文件的实际下载链接交给 FastSave。";

/// 一条文件真正并发的连接数：最少 2 条（设置里填 1 也不再用单连接慢慢爬），上限 16 条
fn conn_count(threads: u32) -> u32 {
    threads.clamp(2, 16)
}

fn slice_count(len: u64, threads: u32) -> u32 {
    if len < 1024 * 1024 {
        return 1;
    }
    // 片数 = 连接数，1:1：每条连接从头到尾负责自己那一段，八条同起同落。
    // 片比连接多（超订）虽然抗拖尾，但视觉上会分成"前八片先跑、后八片排队"两波，
    // 用户要的是"一起动"，所以这里回到严格一一对应，代价是最慢那条连接会拖住自己那一段。
    let by_size = (len / (1024 * 1024)).max(1) as u32; // 每片至少 1MB
    conn_count(threads).min(by_size).max(1)
}

#[derive(Default)]
pub(crate) struct Ctl {
    paused: AtomicBool,
    cancel: AtomicBool,
    running: AtomicBool,
}

/// 全局限速（令牌桶，跨任务共享）
pub(crate) struct Limiter {
    bps: std::sync::atomic::AtomicU64,
    st: tokio::sync::Mutex<(Instant, f64)>,
}

impl Limiter {
    fn new() -> Self {
        Limiter {
            bps: std::sync::atomic::AtomicU64::new(0),
            st: tokio::sync::Mutex::new((Instant::now(), 0.0)),
        }
    }
    fn set_mbps(&self, mb: f64) {
        self.bps.store((mb * 1024.0 * 1024.0) as u64, Ordering::SeqCst);
    }
    async fn take(&self, bytes: u64) {
        let bps = self.bps.load(Ordering::SeqCst);
        if bps == 0 {
            return;
        }
        let wait;
        {
            let mut s = self.st.lock().await;
            let now = Instant::now();
            let dt = now.duration_since(s.0).as_secs_f64();
            s.1 = (s.1 + dt * bps as f64).min(bps as f64);
            s.0 = now;
            let need = bytes as f64;
            if s.1 >= need {
                s.1 -= need;
                return;
            }
            wait = (need - s.1) / bps as f64;
            s.1 = 0.0;
        }
        tokio::time::sleep(Duration::from_secs_f64(wait.min(1.0))).await;
    }
}

fn ctl_of(engine: &Engine, id: &str) -> Arc<Ctl> {
    let mut map = engine.ctls.lock().unwrap();
    map.entry(id.to_string())
        .or_insert_with(|| Arc::new(Ctl::default()))
        .clone()
}

fn start_fast(engine: Arc<Engine>, id: String) {
    let ctl = ctl_of(&engine, &id);
    ctl.paused.store(false, Ordering::SeqCst);
    if ctl.running.load(Ordering::SeqCst) {
        // 上一次「暂停」还在收尾：等它真正退出后再启动，避免重复写入同一个文件
        let eng = engine.clone();
        let ctl2 = ctl.clone();
        tauri::async_runtime::spawn(async move {
            for _ in 0..80 {
                if !ctl2.running.load(Ordering::SeqCst) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            if ctl2.running.swap(true, Ordering::SeqCst) {
                return;
            }
            ctl2.cancel.store(false, Ordering::SeqCst);
            run_task(eng, id, ctl2).await;
        });
        return;
    }
    ctl.running.store(true, Ordering::SeqCst);
    ctl.cancel.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn(async move {
        run_task(engine, id, ctl).await;
    });
}

fn seg_mark(engine: &Engine, id: &str, idx: u32, status: &str) {
    let mut tasks = engine.tasks.lock().unwrap();
    if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
        if let Some(sg) = t.segments.iter_mut().find(|s| s.idx == idx) {
            sg.status = status.to_string();
        }
        if status == "active" {
            t.status = "active".into();
        }
    }
}

fn seg_advance(engine: &Engine, id: &str, idx: u32, add: u64, speed: u64) {
    {
        let mut tasks = engine.tasks.lock().unwrap();
        if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
            let mut sum = 0u64;
            let mut spd = 0u64;
            for sg in t.segments.iter_mut() {
                if sg.idx == idx {
                    sg.done = (sg.done + add).min(sg.total);
                    sg.speed = speed;
                    sg.status = "active".into();
                }
                sum += sg.done;
                spd += sg.speed;
            }
            t.done = sum;
            t.speed = spd;
            t.status = "active".into();
        }
    }
    // 断点续传：每 3 秒把分片进度落盘，进程被杀也最多回退几秒
    if engine
        .last_save
        .lock()
        .unwrap()
        .map(|t| t.elapsed().as_secs() >= 3)
        .unwrap_or(true)
    {
        *engine.last_save.lock().unwrap() = Some(Instant::now());
        engine.save_tasks();
    }
}

/// 单个切片的下载循环（断点续传按 done 偏移继续）
#[allow(clippy::too_many_arguments)]
async fn run_seg(
    engine: Arc<Engine>,
    id: String,
    ctl: Arc<Ctl>,
    path: PathBuf,
    url: String,
    idx: u32,
    start: u64,
    end: u64,
    mut done: u64,
    seg_total: u64,
) {
    use std::io::{Seek, SeekFrom, Write};
    let client = match reqwest::Client::builder()
        .user_agent(BROWSER_UA)
        .connect_timeout(Duration::from_secs(20))
        .danger_accept_invalid_certs(true)
        .build()
    {
        Ok(c) => c,
        Err(_) => return,
    };
    let mut fails = 0u32;
    let mut spd_start = Instant::now();
    let mut spd_bytes = 0u64;
    let mut speed = 0u64;
    loop {
        if done >= seg_total {
            seg_mark(&engine, &id, idx, "done");
            return;
        }
        if ctl.cancel.load(Ordering::SeqCst) {
            seg_mark(&engine, &id, idx, "paused");
            return;
        }
        if ctl.paused.load(Ordering::SeqCst) {
            seg_mark(&engine, &id, idx, "paused");
            return;
        }
        let from = start + done;
        let req = with_playback(client.get(&url).header("Range", format!("bytes={}-{}", from, end)), &url);
        let res = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                // 网络类错误：退避重试，不放弃（暂停/取消随时可打断）
                fails += 1;
                if fails > 200 {
                    let msg = format!("连接失败：{}", e);
                    seg_mark_err(&engine, &id, idx, &msg);
                    return;
                }
                tokio::time::sleep(Duration::from_millis(retry_wait(fails))).await;
                continue;
            }
        };
        let st = res.status().as_u16();
        if st != 206 && !(st == 200 && done == 0) {
            // 4xx（除超时/限流）视为链接失效，重试无意义；5xx 与 429 继续退避重试
            let permanent = (400..500).contains(&st) && st != 408 && st != 429;
            fails += 1;
            if permanent || fails > 200 {
                let msg = format!("服务器返回 HTTP {}，重试已停止", st);
                seg_mark_err(&engine, &id, idx, &msg);
                return;
            }
            tokio::time::sleep(Duration::from_millis(retry_wait(fails))).await;
            continue;
        }
        let mut file = match std::fs::OpenOptions::new().write(true).open(&path) {
            Ok(f) => f,
            Err(_) => {
                seg_mark(&engine, &id, idx, "error");
                return;
            }
        };
        let mut res = res;
        while let Ok(Some(chunk)) = res.chunk().await {
            if ctl.cancel.load(Ordering::SeqCst) || ctl.paused.load(Ordering::SeqCst) {
                let _ = file.flush();
                seg_mark(&engine, &id, idx, "paused");
                return;
            }
            let n = chunk.len() as u64;
            let left = seg_total - done;
            let n = n.min(left);
            if n == 0 {
                break;
            }
            // 写到 start + done 位置
            let off = start + done;
            if file.seek(SeekFrom::Start(off)).is_err() || file.write_all(&chunk[..n as usize]).is_err() {
                seg_mark(&engine, &id, idx, "error");
                return;
            }
            done += n;
            spd_bytes += n;
            fails = 0; // 有数据进来就重置重试计数
            if spd_start.elapsed().as_millis() >= 900 {
                let secs = spd_start.elapsed().as_secs_f64().max(0.2);
                speed = (spd_bytes as f64 / secs) as u64;
                spd_bytes = 0;
                spd_start = Instant::now();
            }
            seg_advance(&engine, &id, idx, n, speed);
            engine.limiter.take(n).await;
            if done >= seg_total {
                break;
            }
        }
        let _ = file.flush();
        if done >= seg_total {
            seg_mark(&engine, &id, idx, "done");
            return;
        }
        // 连接中途断开：退避重试，已有进度保留
        fails += 1;
        if fails > 200 {
            seg_mark_err(&engine, &id, idx, "连接多次中断，重试已停止");
            return;
        }
        tokio::time::sleep(Duration::from_millis(retry_wait(fails))).await;
    }
}

/// 失败重试的退避间隔：0.5s 起翻倍，封顶 10s
fn retry_wait(fails: u32) -> u64 {
    (600u64.saturating_mul(1u64 << fails.min(4))).min(10_000)
}

/// 给分片打上 error 并记录可读原因
fn seg_mark_err(engine: &Engine, id: &str, idx: u32, msg: &str) {
    let mut tasks = engine.tasks.lock().unwrap();
    if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
        if let Some(sg) = t.segments.iter_mut().find(|s| s.idx == idx) {
            sg.status = "error".into();
        }
        t.error = Some(msg.to_string());
    }
    drop(tasks);
    engine.save_tasks();
}

/// 一个下载工人：反复从任务的分片队列里领下一片，下完再领，直到没有可领的
async fn chunk_worker(
    engine: Arc<Engine>,
    id: String,
    ctl: Arc<Ctl>,
    path: PathBuf,
    url: String,
) {
    loop {
        if ctl.cancel.load(Ordering::SeqCst) || ctl.paused.load(Ordering::SeqCst) {
            return;
        }
        let job = {
            let mut tasks = engine.tasks.lock().unwrap();
            match tasks.iter_mut().find(|t| t.id == id) {
                Some(t) => {
                    let mut job = None;
                    for s in t.segments.iter_mut() {
                        if s.status == "waiting" || s.status == "paused" {
                            if s.done >= s.total {
                                s.status = "done".into();
                                continue;
                            }
                            s.status = "active".into();
                            job = Some((s.idx, s.start, s.end, s.done.min(s.total), s.total));
                            break;
                        }
                    }
                    if job.is_some() {
                        t.status = "active".into();
                    }
                    job
                }
                None => None,
            }
        };
        let Some((idx, start, end, done, seg_total)) = job else {
            return;
        };
        run_seg(
            engine.clone(),
            id.clone(),
            ctl.clone(),
            path.clone(),
            url.clone(),
            idx,
            start,
            end,
            done,
            seg_total,
        )
        .await;
    }
}

async fn run_task(engine: Arc<Engine>, id: String, ctl: Arc<Ctl>) {
    let sem = engine.permits.lock().unwrap().clone();
    let def_threads = conn_count(engine.settings.lock().unwrap().threads);
    let (url, dir, name, total, kind, threads, decode_key) = {
        let tasks = engine.tasks.lock().unwrap();
        match tasks.iter().find(|t| t.id == id) {
            Some(t) => (
                t.url.clone(),
                t.dir.clone(),
                t.name.clone(),
                t.total,
                t.kind.clone(),
                if t.threads > 0 { conn_count(t.threads) } else { def_threads },
                t.decode_key,
            ),
            None => {
                ctl.running.store(false, Ordering::SeqCst);
                return;
            }
        }
    };
    {
        // 上次进程被强杀时留下的 "active" 片其实是半截，改回 paused 才允许重领
        let mut tasks = engine.tasks.lock().unwrap();
        if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
            for sg in t.segments.iter_mut() {
                if sg.status == "active" {
                    sg.status = "paused".into();
                }
            }
        }
    }
    let path = Path::new(&dir).join(&name);
    if !Path::new(&dir).exists() {
        let _ = fs::create_dir_all(&dir);
    }
    match fs::OpenOptions::new().create(true).read(true).write(true).open(&path) {
        Ok(f) => {
            if let Ok(m) = f.metadata() {
                if m.len() < total {
                    let _ = f.set_len(total);
                }
            }
        }
        Err(e) => {
            let mut tasks = engine.tasks.lock().unwrap();
            if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
                t.status = "error".into();
                t.error = Some(format!("无法创建文件: {}", e));
            }
            drop(tasks);
            engine.save_tasks();
            ctl.running.store(false, Ordering::SeqCst);
            return;
        }
    }

    let mut rounds = 0u32;
    loop {
        if ctl.cancel.load(Ordering::SeqCst) {
            break;
        }
        // 每轮现取并发许可：挂着暂停的任务不该占着并发位，否则拖三条暂停就能堵死整个队列
        let permit = sem.clone().acquire_owned().await;
        if ctl.cancel.load(Ordering::SeqCst) {
            break;
        }
        let (pending, done_all) = {
            let tasks = engine.tasks.lock().unwrap();
            match tasks.iter().find(|t| t.id == id) {
                Some(t) => (
                    t.segments.iter().any(|s| s.status != "done" && s.status != "error"),
                    !t.segments.is_empty() && t.segments.iter().all(|s| s.status == "done"),
                ),
                None => (false, false),
            }
        };
        if done_all || !pending {
            break;
        }
        // 连接池：起 threads 个工人，谁空出来谁从队列里领下一片
        let mut handles = Vec::new();
        for _ in 0..threads.max(1) {
            handles.push(tauri::async_runtime::spawn(chunk_worker(
                engine.clone(),
                id.clone(),
                ctl.clone(),
                path.clone(),
                url.clone(),
            )));
        }
        for h in handles {
            let _ = h.await;
        }
        let (has_err, all_done) = {
            let tasks = engine.tasks.lock().unwrap();
            match tasks.iter().find(|t| t.id == id) {
                Some(t) => (
                    t.segments.iter().any(|s| s.status == "error"),
                    !t.segments.is_empty() && t.segments.iter().all(|s| s.status == "done"),
                ),
                None => (false, false),
            }
        };
        if all_done {
            break;
        }
        if has_err {
            // 整轮都栽了（403、连接被重置、源站临时抽风）：把出错的分片复位，退避几秒再来一轮，
            // 最多重连 2 次；用户手动暂停/移除时不算失败
            rounds += 1;
            if rounds > 2 || ctl.cancel.load(Ordering::SeqCst) || ctl.paused.load(Ordering::SeqCst) {
                break;
            }
            let wait = 2u64.pow(rounds) + 1;
            {
                let mut tasks = engine.tasks.lock().unwrap();
                if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
                    for sg in t.segments.iter_mut() {
                        if sg.status == "error" {
                            sg.status = "paused".into();
                        }
                    }
                    t.status = "active".into();
                    t.error = Some(format!("第 {rounds} 次中断，{wait} 秒后自动重连"));
                }
            }
            engine.save_tasks();
            drop(permit);
            tokio::time::sleep(Duration::from_secs(wait)).await;
            continue;
        }
        if ctl.cancel.load(Ordering::SeqCst) {
            break;
        }
        if ctl.paused.load(Ordering::SeqCst) {
            // 挂起：先放开并发位，线程自己留着等——用户点「继续」只需要清掉 paused 标志，
            // 不必再重启一次 run_task（原来那套"退出再拉起"就是继续按钮失灵的病根）
            drop(permit);
            while ctl.paused.load(Ordering::SeqCst) && !ctl.cancel.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            continue;
        }
        drop(permit);
        tokio::time::sleep(Duration::from_millis(400)).await;
    }

    let (paused, cancel, all_done, has_err) = {
        let tasks = engine.tasks.lock().unwrap();
        match tasks.iter().find(|t| t.id == id) {
            Some(t) => (
                ctl.paused.load(Ordering::SeqCst),
                ctl.cancel.load(Ordering::SeqCst),
                !t.segments.is_empty() && t.segments.iter().all(|s| s.status == "done"),
                t.segments.iter().any(|s| s.status == "error"),
            ),
            None => (false, true, false, false),
        }
    };
    let wechat_file = if all_done && !cancel && is_wechat_video_cdn(&url) {
        Some(finish_wechat_file(&path, decode_key))
    } else {
        None
    };
    {
        let mut tasks = engine.tasks.lock().unwrap();
        if let Some(t) = tasks.iter_mut().find(|t| t.id == id) {
            if cancel {
                // 移除任务时不改状态，由命令侧处理
            } else if paused {
                t.status = "paused".into();
                t.speed = 0;
                for sg in t.segments.iter_mut() {
                    if sg.status != "done" {
                        sg.status = "paused".into();
                    }
                    sg.speed = 0;
                }
            } else if all_done && matches!(wechat_file, Some(Err(_))) {
                t.status = "error".into();
                t.speed = 0;
                t.error = match &wechat_file {
                    Some(Err(message)) => Some(message.clone()),
                    _ => None,
                };
            } else if all_done && matches!(kind.as_str(), "video" | "audio") && payload_is_text(&path) {
                t.status = "error".into();
                t.speed = 0;
                t.error = Some("下到的不是可播放的视频。站点拒绝了这个地址，或播放地址已经失效。请回到页面重新播放后再下载。".into());
            } else if all_done {
                if let Some(Ok(Some(renamed))) = &wechat_file {
                    if let Some(name) = renamed.file_name().and_then(|item| item.to_str()) {
                        t.name = name.to_string();
                    }
                    t.output_file = Some(renamed.clone());
                    t.kind = "video".into();
                    t.fmt = "MP4".into();
                }
                t.status = "done".into();
                t.done = t.total;
                t.speed = 0;
                t.error = None;
            } else if has_err {
                t.status = "error".into();
                t.speed = 0;
                t.error = Some("部分分片下载失败，点继续可重试".into());
            } else {
                t.status = "waiting".into();
                t.speed = 0;
            }
        }
    }
    engine.save_tasks();
    if all_done && !cancel && kind == "video" {
        let tasks = engine.tasks.lock().unwrap();
        let is_done = tasks
            .iter()
            .find(|t| t.id == id)
            .map(|t| t.status == "done" && t.thumb.is_none())
            .unwrap_or(false);
        drop(tasks);
        if is_done {
            spawn_thumb(engine.clone(), id.clone());
        }
    }
    ctl.running.store(false, Ordering::SeqCst);
}

/* ============================ aria2 启动 ============================ */

fn free_port() -> u16 {
    for p in 17161..17261u16 {
        if std::net::TcpListener::bind(("127.0.0.1", p)).is_ok() {
            return p;
        }
    }
    17161
}

fn start_aria2(engine: &Arc<Engine>) -> Result<(), String> {
    let exe = engine.aria_exe();
    if !exe.exists() {
        return Err(format!("缺少 aria2c：{}", exe.display()));
    }
    // 清掉上次异常退出留下的 aria2 孤儿进程（同一可执行文件）
    platform::kill_aria_orphans(&exe);
    std::thread::sleep(Duration::from_millis(120));
    let port = engine.port;
    let concurrency = engine.settings.lock().unwrap().concurrency;
    let limit = engine.settings.lock().unwrap().limit;
    let threads = conn_count(engine.settings.lock().unwrap().threads);
    let mut cmd = Command::new(&exe);
    cmd.args([
        "--enable-rpc",
        &format!("--rpc-listen-port={port}"),
        "--rpc-listen-all=false",
        &format!("--rpc-secret={}", engine.secret),
        // 断点续传：文件已下载部分直接续上
        "--continue=true",
        "--auto-file-renaming=false",
        "--auto-save-interval=5",
        &format!("--max-concurrent-downloads={concurrency}"),
        // 切片数跟随「线程」设置，保证 4 线程就是 4 片
        &format!("--split={threads}"),
        &format!("--max-connection-per-server={threads}"),
        "--min-split-size=1M",
        // 连接失败自动重试：最长等待 25 秒，失败间隔 2 秒，最多 30 次
        "--max-tries=30",
        "--retry-wait=2",
        "--timeout=25",
        "--connect-timeout=10",
        "--file-allocation=none",
        "--summary-interval=0",
        "--quiet=true",
        "--check-certificate=false",
    ]);
    if limit > 0.0 {
        cmd.arg(format!("--max-overall-download-limit={}K", (limit * 1024.0) as u32));
    }
    if let Some(px) = system_proxy() {
        cmd.arg(format!("--all-proxy={px}"));
    }
    platform::hide_console(&mut cmd);
    let child = cmd.stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    let _ = fs::write(engine.data_dir.join("aria2.pid"), child.id().to_string());
    *engine.aria.lock().unwrap() = Some(child);
    Ok(())
}

async fn wait_aria(engine: &Arc<Engine>) {
    for _ in 0..40 {
        if rpc(engine, "aria2.getVersion", json!([])).await.is_ok() {
            engine.alive.store(true, Ordering::SeqCst);
            return;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

/* ============================ yt-dlp ============================ */

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct WebTrackProgress {
    id: String,
    audio: bool,
    count: u32,
    committed: u32,
    completed: u32,
    buffered: Vec<u32>,
    rows: Vec<Segment>,
}

#[derive(Default)]
struct VideoTrack {
    downloaded: u64,
    exact_size: Option<u64>,
    estimate: u64,
    fragment_bytes: Option<u64>,
    fragments: WebTrackProgress,
    buffered_fragments: std::collections::HashSet<u32>,
    last_scan: Option<Instant>,
}

impl VideoTrack {
    fn from_format(format: &Value) -> Self {
        let size = |key| format.get(key).and_then(Value::as_u64).filter(|size| *size > 0);
        let first_url = format.get("fragments.0.url").and_then(Value::as_str);
        let fragment_bytes = if format.get("protocol").and_then(Value::as_str) == Some("http_dash_segments") {
            first_url.and_then(|url| reqwest::Url::parse(url).ok()).and_then(|url| {
                let host = url.host_str()?;
                if host != "googlevideo.com" && !host.ends_with(".googlevideo.com") { return None; }
                let (_, range) = url.query_pairs().find(|(key, _)| key == "range")?;
                range.strip_prefix("0-")?.parse::<u64>().ok()?.checked_add(1)
            })
        } else {
            None
        };
        Self {
            exact_size: size("filesize"),
            estimate: size("filesize_approx").unwrap_or(0),
            fragment_bytes,
            fragments: WebTrackProgress {
                id: format.get("format_id").and_then(Value::as_str).unwrap_or("").to_owned(),
                audio: format.get("vcodec").and_then(Value::as_str) == Some("none"),
                ..WebTrackProgress::default()
            },
            ..Self::default()
        }
    }

    fn total(&self) -> u64 {
        self.exact_size.unwrap_or(self.estimate).max(self.downloaded)
    }
}

struct VideoProgress<'a> {
    track: &'a str,
    downloaded: u64,
    total: Option<u64>,
    estimate: Option<u64>,
    speed: u64,
    fragment_count: u32,
    temporary: Option<PathBuf>,
    finished: bool,
}

fn ytdlp_progress(line: &str) -> Option<VideoProgress<'_>> {
    let mut fields = line.strip_prefix("[FS]")?.splitn(8, '|');
    let track = fields.next()?;
    let number = |value: Option<&str>| value?.parse::<f64>().ok()
        .filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as u64);
    let downloaded = number(fields.next())?;
    let total = number(fields.next()).filter(|n| *n > 0);
    let estimate = number(fields.next()).filter(|n| *n > 0);
    let speed = number(fields.next()).unwrap_or(0);
    let fragment_count = fields.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let finished = fields.next() == Some("finished");
    let temporary = fields.next().and_then(|raw| serde_json::from_str::<String>(raw).ok())
        .map(PathBuf::from).filter(|path| path.is_absolute());
    Some(VideoProgress { track, downloaded, total, estimate, speed, fragment_count, temporary, finished })
}

fn committed_video_fragments(path: &Path) -> Option<u32> {
    let leaf = path.file_name()?.to_str()?.strip_suffix(".part")?;
    let checkpoint = fs::read(path.with_file_name(format!("{leaf}.ytdl"))).ok()?;
    let state: Value = serde_json::from_slice(&checkpoint).ok()?;
    u32::try_from(state.pointer("/downloader/current_fragment/index")?.as_u64()?).ok()
}

fn video_fragment_total(track: &VideoTrack, index: u32) -> u64 {
    track.fragment_bytes.zip(track.exact_size)
        .filter(|&(chunk, size)| size.div_ceil(chunk) == u64::from(track.fragments.count))
        .map(|(chunk, size)| size.saturating_sub(chunk.saturating_mul(u64::from(index))).min(chunk))
        .unwrap_or(0)
}

fn update_video_fragments(path: &Path, track: &mut VideoTrack) {
    let Some((folder, leaf)) = path.parent().zip(path.file_name().and_then(|leaf| leaf.to_str())) else { return };
    let count = track.fragments.count;
    if count == 0 { return; }
    let committed = committed_video_fragments(path)
        .unwrap_or(track.fragments.committed).min(count).max(track.fragments.committed);
    track.fragments.committed = committed;
    track.buffered_fragments.retain(|index| *index >= committed);
    let prefix = format!("{leaf}-Frag");
    let mut observed: HashMap<u32, u64> = HashMap::new();
    if let Ok(entries) = fs::read_dir(folder) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(suffix) = name.to_str().and_then(|name| name.strip_prefix(&prefix)) else { continue };
            let incomplete = suffix.ends_with(".part");
            let Some(index) = suffix.strip_suffix(".part").unwrap_or(suffix).parse::<u32>().ok()
                .and_then(|number| number.checked_sub(1)) else { continue };
            if index >= count || index < committed { continue; }
            // Directory listings can cache the size of an open file on Windows.
            let Ok(metadata) = fs::File::open(entry.path()).and_then(|file| file.metadata()) else { continue };
            if !metadata.is_file() { continue; }
            let bytes = metadata.len();
            if incomplete {
                observed.insert(index, bytes);
            } else if bytes > 0 {
                track.buffered_fragments.insert(index);
            }
        }
    }
    track.fragments.completed = (committed + track.buffered_fragments.len() as u32).min(count);
    track.fragments.buffered = track.buffered_fragments.iter().copied().collect();
    track.fragments.buffered.sort_unstable();

    let mut indices: Vec<u32> = observed.keys().copied().chain(track.fragments.rows.iter().map(|part| part.idx))
        .filter(|index| *index >= committed && !track.buffered_fragments.contains(index)).collect();
    indices.sort_unstable();
    indices.dedup();
    track.fragments.rows = indices.into_iter().map(|index| {
        let previous = track.fragments.rows.iter().find(|part| part.idx == index);
        let previous_bytes = previous.map(|part| part.done).unwrap_or(0);
        let bytes = observed.get(&index).copied().unwrap_or(0);
        let done = bytes.max(previous_bytes);
        let expected = video_fragment_total(track, index);
        let total = if expected >= done { expected } else { 0 };
        let status = if observed.contains_key(&index) { "active" } else { "waiting" };
        Segment { idx: index, done, total, status: status.into(), speed: bytes.saturating_sub(previous_bytes),
            ..Segment::default() }
    }).collect();
}

fn finish_video_fragments(track: &mut WebTrackProgress) {
    track.committed = track.count;
    track.completed = track.count;
    track.buffered.clear();
    track.rows.clear();
}

fn spawn_ytdlp(engine: Arc<Engine>, task_id: String) {
    let mut jobs = engine.ytdlp_pids.lock().unwrap();
    if jobs.contains_key(&task_id) {
        return;
    }
    let (url, dir, sel, fmt, youtube_fragments, connection_limit, label_video_output) = {
        let tasks = engine.tasks.lock().unwrap();
        let Some(task) = tasks.iter().find(|t| t.id == task_id && matches!(t.status.as_str(), "active" | "waiting")) else {
            return;
        };
        (task.url.clone(), task.dir.clone(), task.sel.clone(), task.fmt.clone(),
            task.youtube_fragments, task.connection_limit, task.label_video_output)
    };
    let Some(exe) = engine.ytdlp_exe() else {
        update_task(&engine, &task_id, |t| {
            t.status = "error".into();
            t.error = Some("找不到 yt-dlp，无法下载网页视频".into());
        });
        return;
    };

    let output = if label_video_output {
        "%(title).170B [%(height)sp-%(format_id)s].%(ext)s"
    } else {
        "%(title)s.%(ext)s"
    };
    let mut cmd = Command::new(exe);
    cmd.args([
        "--newline", "--progress", "--progress-delta", "0.25", "--no-color",
        "--encoding", "utf-8", "--no-playlist", "--no-simulate",
        "--continue", "--part", "--retries", "2", "--fragment-retries", "2",
        "--abort-on-unavailable-fragments",
        "--retry-sleep", "2", "--socket-timeout", "15",
        "--progress-template",
        "download:[FS]%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.fragment_count)s|%(progress.status)s|%(progress.tmpfilename)j",
        "--progress-template", "postprocess:[FSPOST]%(progress.postprocessor)s",
        "--print", "before_dl:[FSPLAN]%(requested_formats.:.{format_id,vcodec,protocol,filesize,filesize_approx,fragments.0.url})j",
        "--print", "before_dl:[FSMETA]%(.{title,ext,format_id,vcodec,protocol,filesize,filesize_approx,fragments.0.url})j",
        "--print", "after_move:[FSFILE]%(filepath)s",
        "-o", output, "--paths", &dir,
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let fragments = conn_count(connection_limit.unwrap_or_else(|| engine.settings.lock().unwrap().threads));
    cmd.arg("--concurrent-fragments").arg(fragments.to_string());
    if youtube_fragments {
        cmd.args(["--extractor-args", "youtube:formats=dashy"]);
    } else if is_youtube_host(&host_of(&url)) {
        // 整轨格式（包括更新前已开始的任务）继续使用原来的 HTTP 断点格式。
        cmd.args(["--http-chunk-size", "8M"]);
    }
    if let Some(id) = sel.as_deref().filter(|id| !id.trim().is_empty()) {
        let format = if fmt.eq_ignore_ascii_case("mp4") {
            format!("{id}[acodec!=none]/{id}+bestaudio[ext=m4a]/{id}+bestaudio")
        } else {
            format!("{id}[acodec!=none]/{id}+bestaudio")
        };
        cmd.arg("-f").arg(format);
    }
    configure_ytdlp(&mut cmd);
    if let Some(referer) = playback_referer(&url) {
        cmd.arg("--referer").arg(referer);
        cmd.arg("--user-agent").arg(BROWSER_UA);
    }
    if !cookie_opt_out().lock().unwrap().contains(&task_id) {
        if let Some(browser) = browser_for_cookies(&url) {
            cmd.args(["--cookies-from-browser", browser]);
        }
    }
    if let Some(ffmpeg) = platform::tool_exe("ffmpeg") {
        cmd.arg("--ffmpeg-location").arg(ffmpeg);
    }
    cmd.arg("--").arg(&url);

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = match platform::hide_console(&mut cmd).spawn() {
        Ok(child) => child,
        Err(error) => {
            update_task(&engine, &task_id, |t| {
                t.status = "error".into();
                t.error = Some(format!("yt-dlp 启动失败：{error}"));
            });
            return;
        }
    };
    let pid = child.id();
    jobs.insert(task_id.clone(), pid);
    update_task(&engine, &task_id, |t| {
        t.status = "active".into();
        t.error = None;
        t.speed = 0;
        t.threads = 0;
        t.web_segments.clear();
    });
    drop(jobs);

    let (send, receive) = std::sync::mpsc::channel();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if send.send(line).is_err() {
                    break;
                }
            }
        });
    }
    let stderr = child.stderr.take().map(|out| {
        std::thread::spawn(move || {
            let mut last_error = None;
            let mut last_line = None;
            for line in BufReader::new(out).lines().map_while(Result::ok).filter(|line| !line.trim().is_empty()) {
                if let Some(error) = line.strip_prefix("ERROR: ") {
                    last_error = Some(error.to_string());
                }
                last_line = Some(line);
            }
            last_error.or(last_line)
        })
    });
    std::thread::spawn(move || {
        let mut tracks: HashMap<String, VideoTrack> = HashMap::new();
        let mut last_bytes = Instant::now();
        let mut merging = false;
        let mut timed_out = false;
        let mut final_path = None;
        let status = loop {
            use std::sync::mpsc::RecvTimeoutError;
            match receive.recv_timeout(Duration::from_millis(500)) {
                Ok(line) => {
                    if let Some(progress) = ytdlp_progress(&line) {
                        let entry = tracks.entry(progress.track.to_string()).or_default();
                        if entry.fragments.id.is_empty() {
                            entry.fragments.id = progress.track.to_owned();
                        }
                        if progress.downloaded > entry.downloaded {
                            last_bytes = Instant::now();
                        }
                        entry.downloaded = entry.downloaded.max(progress.downloaded);
                        if progress.finished {
                            entry.exact_size = Some(progress.downloaded);
                            entry.downloaded = progress.downloaded;
                        } else if entry.exact_size.is_none() {
                            entry.exact_size = progress.total;
                            if let Some(estimate) = progress.estimate {
                                entry.estimate = estimate;
                            }
                        }
                        entry.fragments.count = entry.fragments.count.max(progress.fragment_count);
                        if entry.fragments.count > 1 {
                            if progress.finished {
                                finish_video_fragments(&mut entry.fragments);
                            } else if let Some(path) = &progress.temporary {
                                if entry.last_scan.is_none_or(|time| time.elapsed() >= Duration::from_millis(650)) {
                                    update_video_fragments(path, entry);
                                    entry.last_scan = Some(Instant::now());
                                }
                            }
                        }
                        let done = tracks.values().map(|track| track.downloaded).sum::<u64>();
                        let total = tracks.values().map(VideoTrack::total).sum::<u64>();
                        let estimated = tracks.values().any(|track| track.exact_size.is_none());
                        let mut web_segments: Vec<_> = tracks.values().filter(|track| track.fragments.count > 1)
                            .map(|track| track.fragments.clone()).collect();
                        web_segments.sort_by(|a, b| a.audio.cmp(&b.audio).then(a.id.cmp(&b.id)));
                        update_task(&engine, &task_id, |t| {
                            if t.status == "active" {
                                if total > 0 {
                                    t.total = total;
                                    t.total_estimated = estimated;
                                }
                                t.done = t.done.max(done);
                                t.speed = progress.speed;
                                t.threads = t.threads.max(fragments.min(progress.fragment_count));
                                t.web_segments = web_segments;
                                if let Some(path) = progress.temporary {
                                    t.current_media_file = Some(path);
                                }
                            }
                        });
                    } else if let Some(plan) = line.strip_prefix("[FSPLAN]") {
                        if let Ok(formats) = serde_json::from_str::<Vec<Value>>(plan) {
                            for format in formats {
                                if let Some(id) = format.get("format_id").and_then(Value::as_str) {
                                    tracks.entry(id.to_string()).or_insert_with(|| VideoTrack::from_format(&format));
                                }
                            }
                        }
                    } else if let Some(metadata) = line.strip_prefix("[FSMETA]") {
                        if let Ok(info) = serde_json::from_str::<Value>(metadata) {
                            if tracks.is_empty() {
                                if let Some(id) = info.get("format_id").and_then(Value::as_str) {
                                    tracks.insert(id.to_string(), VideoTrack::from_format(&info));
                                }
                            }
                            if let Some(title) = info.get("title").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                                let ext = info.get("ext").and_then(Value::as_str).unwrap_or("mp4");
                                update_task(&engine, &task_id, |t| {
                                    t.name = format!("{title}.{ext}");
                                    t.fmt = ext.to_uppercase();
                                    t.kind = "video".into();
                                });
                            }
                        }
                    } else if line.starts_with("[FSPOST]Merger") || line.starts_with("[Merger]") {
                        if !merging {
                            last_bytes = Instant::now();
                            merging = true;
                        }
                        update_task(&engine, &task_id, |t| {
                            if t.status == "active" {
                                t.status = "merging".into();
                                t.speed = 0;
                            }
                        });
                    } else if let Some(path) = line.strip_prefix("[FSFILE]") {
                        final_path = Some(path.trim().to_string());
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => match child.try_wait() {
                    Ok(Some(status)) => break Some(status),
                    Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                    Err(_) => break None,
                },
            }
            if last_bytes.elapsed() >= Duration::from_secs(if merging { 600 } else { 55 }) {
                timed_out = true;
                platform::kill_download_process(pid);
                let _ = child.kill();
                break child.wait().ok();
            }
        };
        let error = stderr.and_then(|reader| reader.join().ok().flatten());
        let mut jobs = engine.ytdlp_pids.lock().unwrap();
        if jobs.get(&task_id) != Some(&pid) {
            return;
        }
        jobs.remove(&task_id);
        let exited_ok = status.is_some_and(|status| status.success());
        let final_file = final_path.as_deref().and_then(|path| {
            let meta = fs::metadata(path).ok()?;
            (meta.is_file() && meta.len() > 0).then_some((path, meta.len()))
        });
        let ok = exited_ok && final_file.is_some();
        let mut retry_after = None;
        if let Some((path, size)) = final_file.filter(|_| exited_ok) {
            set_name_from_path(&engine, &task_id, path);
            update_task(&engine, &task_id, |t| {
                if t.status != "paused" && t.status != "removed" {
                    t.total = size;
                    t.total_estimated = false;
                    t.current_media_file = None;
                    t.web_segments.clear();
                    t.done = t.total;
                    t.status = "done".into();
                    t.speed = 0;
                    t.error = None;
                }
            });
            engine.ytdlp_tries.lock().unwrap().remove(&task_id);
            cookie_opt_out().lock().unwrap().remove(&task_id);
        } else {
            let reason = if timed_out && merging {
                "音画合并超时，请检查下载目录和磁盘剩余空间".to_string()
            } else if timed_out {
                "55 秒内未收到视频数据，请检查到视频源的网络连接".to_string()
            } else if exited_ok {
                "下载进程已退出，但找不到成品文件".to_string()
            } else {
                error.unwrap_or_else(|| "yt-dlp 未能完成下载".into())
            };
            let lower = reason.to_ascii_lowercase();
            if cookie_read_failed(&reason) {
                cookie_opt_out().lock().unwrap().insert(task_id.clone());
            }
            let retryable = cookie_read_failed(&reason)
                || (timed_out && !merging)
                || ["timeout", "timed out", "connection", "http error 403", "http error 429", "http error 5"]
                    .iter().any(|word| lower.contains(word));
            let attempts = {
                let mut tries = engine.ytdlp_tries.lock().unwrap();
                let count = tries.entry(task_id.clone()).or_default();
                *count += 1;
                *count
            };
            update_task(&engine, &task_id, |t| {
                if t.status == "paused" || t.status == "removed" {
                    return;
                }
                let reason: String = reason.chars().take(240).collect();
                t.speed = 0;
                if retryable && attempts <= 2 {
                    let wait = 2u64.pow(attempts) + 1;
                    retry_after = Some(wait);
                    t.status = "active".into();
                    t.error = Some(format!("{wait} 秒后重试 · {reason}"));
                } else {
                    t.status = "error".into();
                    t.error = Some(reason);
                }
            });
        }
        drop(jobs);
        engine.save_tasks();
        if let Some(wait) = retry_after {
            std::thread::sleep(Duration::from_secs(wait));
            let retry = engine.tasks.lock().unwrap().iter()
                .any(|t| t.id == task_id && t.status == "active" && t.error.is_some());
            if retry {
                spawn_ytdlp(engine, task_id);
            }
        } else if ok {
            let needs_thumbnail = engine.tasks.lock().unwrap().iter()
                .any(|t| t.id == task_id && t.status == "done" && t.kind == "video" && t.thumb.is_none());
            if needs_thumbnail {
                spawn_thumb(engine, task_id);
            }
        }
    });
}

fn set_name_from_path(engine: &Arc<Engine>, id: &str, path: &str) {
    let name = file_base(path);
    if name.is_empty() {
        return;
    }
    let ext = ext_of_file(&name);
    let (kind, fmt) = kind_of_ext(&ext);
    update_task(engine, id, |t| {
        t.name = name.clone();
        t.kind = kind.to_string();
        t.fmt = fmt;
        let p = Path::new(path);
        if let Some(parent) = p.parent() {
            t.dir = parent.to_string_lossy().to_string();
        }
    });
    engine.save_tasks();
}

fn update_task<F: FnOnce(&mut Task)>(engine: &Arc<Engine>, id: &str, f: F) {
    if let Some(t) = engine.tasks.lock().unwrap().iter_mut().find(|t| t.id == id) {
        f(t);
    }
}


/* ============================ 缩略图 ============================ */

fn ffmpeg_exe() -> Option<PathBuf> {
    platform::ffmpeg_exe()
}

fn ffprobe_exe() -> Option<PathBuf> {
    platform::ffprobe_exe()
}


/// 竖屏短视频（Shorts / 抖音）高度反而大于宽度，只报 "1920P" 会很怪，
/// 这种情况直接写 "1080×1920" 更直观
fn probe_dims(file: &Path) -> Option<(u32, u32)> {
    let ff = ffprobe_exe()?;
    let mut c = Command::new(ff);
    c.args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0"])
        .arg(file);
    platform::hide_console(&mut c);
    let out = c.output().ok()?;
    let txt = String::from_utf8_lossy(&out.stdout).to_string();
    let first = txt.lines().next()?.trim().to_string();
    let mut it = first.split(',').map(|s| s.trim().parse::<u32>().ok());
    match (it.next().flatten(), it.next().flatten()) {
        (Some(w), Some(h)) if w > 0 && h > 0 => Some((w, h)),
        _ => None,
    }
}

fn spawn_thumb(engine: Arc<Engine>, id: String) {
    std::thread::spawn(move || {
        let (dir, name, has_thumb, kind) = {
            let tasks = engine.tasks.lock().unwrap();
            match tasks.iter().find(|t| t.id == id) {
                Some(t) => (t.dir.clone(), t.name.clone(), t.thumb.is_some(), t.kind.clone()),
                None => return,
            }
        };
        if has_thumb || kind != "video" {
            return;
        }
        let file = Path::new(&dir).join(&name);
        if !file.exists() {
            return;
        }
        let ff = match ffmpeg_exe() {
            Some(f) => f,
            None => return,
        };
        if let Some((w, h)) = probe_dims(&file) {
            let label = if h > w { format!("{}×{}", w, h) } else { format!("{}P", h) };
            update_task(&engine, &id, |t| t.res = Some(label));
        }
        let mut c = Command::new(ff);
        c.args(["-y", "-loglevel", "error", "-ss", "3", "-i"])
            .arg(&file)
            .args(["-frames:v", "1", "-vf", "scale=320:-2", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        platform::hide_console(&mut c);
        let out = c.output();
        if let Ok(o) = out {
            if !o.stdout.is_empty() {
                let b = base64::engine::general_purpose::STANDARD.encode(&o.stdout);
                let url = format!("data:image/jpeg;base64,{}", b);
                update_task(&engine, &id, |t| t.thumb = Some(url));
                engine.save_tasks();
            }
        }
    });
}

/* ============================ 任务刷新 ============================ */

async fn aria_statuses(engine: &Engine) -> HashMap<String, Value> {
    let keys = json!(["gid", "status", "totalLength", "completedLength", "downloadSpeed", "files", "errorMessage", "dir"]);
    let mut map = HashMap::new();
    if let Ok(active) = rpc(engine, "aria2.tellActive", json!([keys])).await {
        if let Some(arr) = active.as_array() {
            for it in arr {
                if let Some(gid) = it.get("gid").and_then(|g| g.as_str()) {
                    map.insert(gid.to_string(), it.clone());
                }
            }
        }
    }
    if let Ok(waiting) = rpc(engine, "aria2.tellWaiting", json!([0, 200, keys])).await {
        if let Some(arr) = waiting.as_array() {
            for it in arr {
                if let Some(gid) = it.get("gid").and_then(|g| g.as_str()) {
                    map.insert(gid.to_string(), it.clone());
                }
            }
        }
    }
    if let Ok(stopped) = rpc(engine, "aria2.tellStopped", json!([0, 200, keys])).await {
        if let Some(arr) = stopped.as_array() {
            for it in arr {
                if let Some(gid) = it.get("gid").and_then(|g| g.as_str()) {
                    map.insert(gid.to_string(), it.clone());
                }
            }
        }
    }
    map
}

fn num_field(v: &Value, k: &str) -> u64 {
    v.get(k).and_then(|x| x.as_str()).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0)
}

async fn sync_tasks(engine: &Arc<Engine>) {
    if !engine.alive.load(Ordering::SeqCst) {
        return;
    }
    if rpc(engine, "aria2.getVersion", json!([])).await.is_err() {
        engine.alive.store(false, Ordering::SeqCst);
        return;
    }
    let map = aria_statuses(engine).await;
    let mut changed = false;
    let mut need_thumb: Vec<String> = Vec::new();
    let mut wechat_done: Vec<(String, PathBuf, Option<u64>)> = Vec::new();
    {
        let mut tasks = engine.tasks.lock().unwrap();
        for t in tasks.iter_mut() {
            if t.source != "aria" || t.status == "removed" {
                continue;
            }
            let gid = match &t.gid {
                Some(g) => g.clone(),
                None => continue,
            };
            let info = match map.get(&gid) {
                Some(v) => v,
                None => {
                    if t.status == "active" || t.status == "waiting" {
                        t.status = "error".into();
                        t.error = Some("引擎丢失了该任务".into());
                        changed = true;
                    }
                    continue;
                }
            };
            let st = info.get("status").and_then(|s| s.as_str()).unwrap_or("");
            let new_status = match st {
                "active" => "active",
                "waiting" => "waiting",
                "paused" => "paused",
                "complete" => "done",
                "error" => "error",
                "removed" => "removed",
                _ => t.status.as_str(),
            };
            t.total = num_field(info, "totalLength").max(t.total.min(num_field(info, "totalLength")));
            t.done = num_field(info, "completedLength");
            t.speed = if new_status == "active" { num_field(info, "downloadSpeed") } else { 0 };
            if new_status == "done" {
                t.done = t.total.max(t.done);
                t.speed = 0;
            }
            if new_status == "error" {
                t.speed = 0;
                t.error = info.get("errorMessage").and_then(|e| e.as_str()).map(|s| s.to_string()).or_else(|| Some("下载失败".into()));
            }
            if let Some(files) = info.get("files").and_then(|f| f.as_array()) {
                if let Some(p) = files.first().and_then(|f| f.get("path")).and_then(|p| p.as_str()) {
                    let path = Path::new(p);
                    if path.is_absolute() && t.output_file.as_deref() != Some(path) {
                        t.output_file = Some(path.to_path_buf());
                        changed = true;
                    }
                    let name = file_base(p);
                    if !name.is_empty() {
                        t.name = name.clone();
                        let ext = ext_of_file(&name);
                        let (kind, fmt) = kind_of_ext(&ext);
                        t.kind = kind.to_string();
                        t.fmt = fmt;
                    }
                }
            }
            if new_status == "done" && t.status != "done" && is_wechat_video_cdn(&t.url) {
                let file = t.output_file.clone().unwrap_or_else(|| Path::new(&t.dir).join(&t.name));
                wechat_done.push((t.id.clone(), file, t.decode_key));
            } else if new_status == "done" && t.kind == "video" && t.thumb.is_none() {
                need_thumb.push(t.id.clone());
            }
            if t.status != new_status {
                t.status = new_status.to_string();
                changed = true;
            }
        }
    }
    if changed {
        engine.save_tasks();
    }
    for (id, file, key) in wechat_done {
        match finish_wechat_file(&file, key) {
            Ok(renamed) => {
                update_task(engine, &id, |task| {
                    if let Some(path) = renamed {
                        if let Some(name) = path.file_name().and_then(|item| item.to_str()) {
                            task.name = name.to_string();
                        }
                        task.output_file = Some(path);
                    }
                    task.kind = "video".into();
                    task.fmt = "MP4".into();
                });
                spawn_thumb(engine.clone(), id);
            }
            Err(message) => {
                update_task(engine, &id, |task| {
                    task.status = "error".into();
                    task.speed = 0;
                    task.error = Some(message);
                });
            }
        }
    }
    for id in need_thumb {
        spawn_thumb(engine.clone(), id);
    }
}

/* ============================ 命令 ============================ */

#[derive(Default, Clone)]
struct TaskMeta {
    name: Option<String>,
    kind: Option<String>,
    fmt: Option<String>,
    total: Option<u64>,
    res: Option<String>,
    connection_limit: Option<u32>,
    decode_key: Option<u64>,
}

async fn add_task_impl(
    engine: &Arc<Engine>,
    url: &str,
    dir_override: Option<String>,
    sel: Option<String>,
    meta: TaskMeta,
    start: bool,
) -> Result<String, String> {
    let url = url.trim();
    if url.is_empty() {
        return Err("链接为空".into());
    }
    if !url.starts_with("http://") && !url.starts_with("https://") && !url.starts_with("magnet:") {
        return Err("只支持 http/https 链接或磁力链".into());
    }
    let use_aria = url.starts_with("magnet:") || !wants_ytdlp(url);
    {
        let tasks = engine.tasks.lock().unwrap();
        if let Some(t) = tasks.iter().find(|t| t.url == url && t.status != "removed"
            && (use_aria || sel.is_none() || t.sel == sel)) {
            return Ok(t.id.clone());
        }
    }
    let dir = dir_override
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| engine.download_dir());
    let _ = fs::create_dir_all(&dir);
    let ext = ext_of(url);
    let (kind, fmt) = kind_of_ext(&ext);

    let id = rand_id("t");
    let name = {
        let n = base_name(url);
        if n.is_empty() { url.to_string() } else { n }
    };
    let mut task = Task {
        id: id.clone(),
        name,
        url: url.to_string(),
        kind: kind.to_string(),
        fmt,
        status: if start { "waiting".to_string() } else { "paused".to_string() },
        total: 0,
        done: 0,
        speed: 0,
        dir: dir.clone(),
        error: None,
        res: None,
        thumb: None,
        segments: Vec::new(),
        threads: 0,
        web_segments: Vec::new(),
        total_estimated: !use_aria,
        current_media_file: None,
        output_file: None,
        http_output_name: None,
        connection_limit: meta.connection_limit.map(conn_count),
        label_video_output: !use_aria && sel.is_some(),
        youtube_fragments: !use_aria && is_youtube_host(&host_of(url)),
        source: if use_aria { "aria".into() } else { "ytdlp".into() },
        gid: None,
        sel,
        added_at: now(),
        decode_key: None,
    };

    // 前端解析过的信息优先落库：避免 yt-dlp 任务显示成 URL 尾巴（YouTube 的
    // shorts 链接就会变成 "RqIJhltqup8"）、体积 0 B、图标是文档
    let mut had_ext = false;
    if let Some(n) = meta.name.clone().filter(|s| !s.trim().is_empty()) {
        task.name = n.trim().to_string();
        let e = ext_of_file(&task.name);
        if !e.is_empty() {
            let (k, f) = kind_of_ext(&e);
            task.kind = k.to_string();
            task.fmt = f;
            had_ext = true;
        }
    }
    // 只有任务名里看不出类型时，才退回前端给的 kind/fmt；否则会被 "doc/URL" 覆盖掉
    if !had_ext {
        if let Some(k) = meta.kind.clone().filter(|s| !s.trim().is_empty()) {
            task.kind = k;
        }
        if let Some(f) = meta.fmt.clone().filter(|s| !s.trim().is_empty()) {
            if !f.eq_ignore_ascii_case("url") {
                task.fmt = f.to_uppercase();
            }
        }
    }
    if let Some(t0) = meta.total.filter(|v| *v > 0) {
        task.total = t0;
    }
    task.res = meta.res.clone().filter(|s| !s.trim().is_empty());
    task.decode_key = meta.decode_key;
    if is_wechat_video_cdn(url) {
        task.kind = "video".into();
        task.fmt = "MP4".into();
        if !matches!(ext_of_file(&task.name).as_str(), "mp4" | "mkv" | "webm" | "mov" | "m4v") {
            let stem = file_base(&task.name);
            task.name = if stem.is_empty() || stem.eq_ignore_ascii_case("stodownload") {
                wechat_file_name(url)
            } else {
                format!("{stem}.mp4")
            };
        }
    }

    if use_aria {
        if !engine.alive.load(Ordering::SeqCst) {
            return Err("下载引擎未连接".into());
        }
        if url.starts_with("magnet:") || ext == "torrent" {
            let gid = aria_add_torrent(engine, url, &dir, !start).await?;
            task.gid = Some(gid.clone());
            task.id = gid;
        } else {
            let threads = conn_count(engine.settings.lock().unwrap().threads);
            let mut segs: Vec<Segment> = Vec::new();
            let mut total_len = 0u64;
            if let Some(p) = probe(url).await {
                if is_unattached_html(&p, url) {
                    return Err(SHARE_PAGE_HINT.into());
                }
                if let Some(name) = p.name.or(p.url_name) {
                    let (kind, fmt) = kind_of_ext(&ext_of_file(&name));
                    task.http_output_name = Some(name.clone());
                    task.name = name;
                    task.kind = kind.into();
                    task.fmt = fmt;
                }
                if p.ranges && p.len > 0 {
                    let n = slice_count(p.len, threads);
                    for i in 0..n {
                        let start = p.len * i as u64 / n as u64;
                        let end = p.len * (i as u64 + 1) / n as u64 - 1;
                        segs.push(Segment {
                            idx: i,
                            start,
                            end,
                            gid: String::new(),
                            done: 0,
                            total: end - start + 1,
                            speed: 0,
                            status: "waiting".into(),
                        });
                    }
                    total_len = p.len;
                }
            }
            if !segs.is_empty() {
                task.segments = segs;
                task.threads = threads.min(slice_count(total_len, threads)).max(1);
                task.total = total_len;
                task.source = "fast".into();
            } else {
                let gid = aria_add_uri(engine, url, &dir, None, !start, task.http_output_name.as_deref()).await?;
                task.gid = Some(gid.clone());
                task.id = gid;
                task.source = "aria".into();
            }
        }
    }

    engine.tasks.lock().unwrap().insert(0, task.clone());
    engine.save_tasks();
    if task.source == "fast" && start {
        start_fast(engine.clone(), task.id.clone());
    }

    if !use_aria && start {
        spawn_ytdlp(engine.clone(), id.clone());
    }
    Ok(task.id)
}

#[tauri::command]
async fn add_task(
    state: State<'_, Arc<Engine>>,
    url: String,
    dir: Option<String>,
    sel: Option<String>,
    name: Option<String>,
    kind: Option<String>,
    fmt: Option<String>,
    total: Option<u64>,
    res: Option<String>,
    connection_limit: Option<u32>,
    decode_key: Option<String>,
    start: Option<bool>,
) -> Result<String, String> {
    let meta = TaskMeta {
        name,
        kind,
        fmt,
        total,
        res,
        connection_limit,
        decode_key: decode_key.as_deref().and_then(parse_decode_key),
    };
    add_task_impl(&state, &url, dir, sel, meta, start.unwrap_or(true)).await
}

fn task_output_path(task: &Task) -> PathBuf {
    task.output_file.clone().unwrap_or_else(|| Path::new(&task.dir).join(&task.name))
}

fn completed_output_missing(task: &Task) -> bool {
    if task.status != "done" || task.dir.is_empty() || task.name.is_empty() {
        return false;
    }
    // 旧版磁力任务可能保存到子目录，没有记录完整路径时不能判定已删除。
    if task.output_file.is_none() && (task.url.starts_with("magnet:") || ext_of(&task.url) == "torrent") {
        return false;
    }
    let path = task_output_path(task);
    path.is_absolute()
        && matches!(path.try_exists(), Ok(false))
        && path.ancestors().last().is_some_and(|root| matches!(root.try_exists(), Ok(true)))
}

fn display_tasks(mut tasks: Vec<Task>) -> Vec<Task> {
    for task in &mut tasks {
        if completed_output_missing(task) {
            task.status = "file-deleted".into();
        }
    }
    tasks
}

#[tauri::command]
async fn list_tasks(state: State<'_, Arc<Engine>>) -> Result<Vec<Task>, String> {
    sync_tasks(&state).await;
    let tasks = state.tasks.lock().unwrap().clone();
    tokio::task::spawn_blocking(move || display_tasks(tasks)).await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn redownload_task(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let previous = {
        let mut tasks = state.tasks.lock().unwrap();
        let task = tasks.iter_mut().find(|task| task.id == id).ok_or("任务不存在")?;
        if !completed_output_missing(task) {
            return Err("原文件仍存在，或任务已重新开始".into());
        }
        let previous = task.clone();
        task.status = "waiting".into();
        task.done = 0;
        task.speed = 0;
        task.error = None;
        task.gid = None;
        task.current_media_file = None;
        task.output_file = None;
        task.web_segments.clear();
        for segment in &mut task.segments {
            segment.done = 0;
            segment.speed = 0;
            segment.status = "waiting".into();
        }
        previous
    };

    if previous.source == "aria" {
        let result = if previous.url.starts_with("magnet:") || ext_of(&previous.url) == "torrent" {
            aria_add_torrent(&state, &previous.url, &previous.dir, false).await
        } else {
            aria_add_uri(&state, &previous.url, &previous.dir, None, false, previous.http_output_name.as_deref()).await
        };
        let gid = match result {
            Ok(gid) => gid,
            Err(error) => {
                update_task(&state, &id, |task| {
                    if task.status == "waiting" && task.gid.is_none() {
                        *task = previous;
                    }
                });
                return Err(error);
            }
        };
        let accepted = {
            let mut tasks = state.tasks.lock().unwrap();
            tasks.iter_mut().find(|task| task.id == id && task.status == "waiting" && task.gid.is_none())
                .map(|task| task.gid = Some(gid.clone())).is_some()
        };
        if !accepted {
            let _ = rpc(&state, "aria2.forceRemove", json!([gid])).await;
        }
    } else if previous.source == "fast" {
        start_fast(state.inner().clone(), id);
    } else {
        state.ytdlp_tries.lock().unwrap().remove(&id);
        spawn_ytdlp(state.inner().clone(), id);
    }
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn pause_task(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let (source, gid) = {
        let tasks = state.tasks.lock().unwrap();
        let t = tasks.iter().find(|t| t.id == id).ok_or("任务不存在")?;
        (t.source.clone(), t.gid.clone())
    };
    if source == "fast" {
        let ctl = ctl_of(&state, &id);
        ctl.paused.store(true, Ordering::SeqCst);
    } else if source == "aria" {
        if let Some(gid) = gid {
            rpc(&state, "aria2.pause", json!([gid])).await?;
        }
    } else if let Some(pid) = state.ytdlp_pids.lock().unwrap().remove(&id) {
        platform::kill_download_process(pid);
    }
    update_task(&state, &id, |t| t.status = "paused".into());
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn resume_task(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let (source, gid) = {
        let tasks = state.tasks.lock().unwrap();
        let t = tasks.iter().find(|t| t.id == id).ok_or("任务不存在")?;
        (t.source.clone(), t.gid.clone())
    };
    if source == "fast" {
        // 分片线程是"挂起"而不是退出，正常暂停后点继续：清掉标志就够了。
        // 只有线程真的已经不在了（重启后/异常退出）才需要重新拉起。
        let ctl = ctl_of(&state, &id);
        ctl.paused.store(false, Ordering::SeqCst);
        if !ctl.running.load(Ordering::SeqCst) {
            start_fast(state.inner().clone(), id.clone());
        }
        update_task(&state, &id, |t| {
            t.status = "waiting".into();
            t.error = None;
        });
    } else if source == "aria" {
        let unpaused = match &gid {
            Some(g) => rpc(&state, "aria2.unpause", json!([g])).await.is_ok(),
            None => false,
        };
        if unpaused {
            update_task(&state, &id, |t| {
                t.status = "waiting".into();
                t.error = None;
            });
        } else {
            // 应用重启后 aria2 的 gid 已失效：重新入队，--continue=true 会按已有文件体积续传
            let (url, dir, output_name) = {
                let tasks = state.tasks.lock().unwrap();
                match tasks.iter().find(|t| t.id == id) {
                    Some(t) => (t.url.clone(), t.dir.clone(), t.http_output_name.as_ref().map(|name| {
                        t.output_file.as_deref().and_then(Path::file_name).and_then(|part| part.to_str()).unwrap_or(name).to_owned()
                    })),
                    None => return Err("任务不存在".into()),
                }
            };
            let new_gid = if url.starts_with("magnet:") || ext_of(&url) == "torrent" {
                aria_add_torrent(&state, &url, &dir, false).await
            } else {
                aria_add_uri(&state, &url, &dir, None, false, output_name.as_deref()).await
            }.map_err(|e| {
                format!("引擎里已找不到该任务，重新入队失败：{e}")
            })?;
            update_task(&state, &id, |t| {
                t.gid = Some(new_gid);
                t.status = "waiting".into();
                t.error = None;
            });
        }
    } else {
        state.ytdlp_tries.lock().unwrap().remove(&id);
        update_task(&state, &id, |t| {
            t.status = "waiting".into();
            t.error = None;
        });
        spawn_ytdlp(Arc::clone(&state), id.clone());
    }
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn remove_task(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let (source, gid) = {
        let tasks = state.tasks.lock().unwrap();
        let t = tasks.iter().find(|t| t.id == id).ok_or("任务不存在")?;
        (t.source.clone(), t.gid.clone())
    };
    if source == "fast" {
        let ctl = ctl_of(&state, &id);
        ctl.cancel.store(true, Ordering::SeqCst);
        // 必须同时清掉 paused，否则挂起中的线程只认得"暂停"不会看 cancel
        ctl.paused.store(false, Ordering::SeqCst);
    } else if source == "aria" {
        if let Some(gid) = gid {
            let _ = rpc(&state, "aria2.forceRemove", json!([gid])).await;
        }
    } else if let Some(pid) = state.ytdlp_pids.lock().unwrap().remove(&id) {
        platform::kill_download_process(pid);
    }
    update_task(&state, &id, |t| {
        t.status = "removed".into();
        t.speed = 0;
    });
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn restore_task(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let url = {
        let tasks = state.tasks.lock().unwrap();
        tasks.iter().find(|t| t.id == id).map(|t| t.url.clone()).ok_or("任务不存在")?
    };
    state.tasks.lock().unwrap().retain(|t| t.id != id);
    add_task_impl(&state, &url, None, None, TaskMeta::default(), true).await?;
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn purge_task(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    if let Some(ctl) = state.ctls.lock().unwrap().remove(&id) {
        ctl.cancel.store(true, Ordering::SeqCst);
    }
    state.tasks.lock().unwrap().retain(|t| t.id != id);
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn clear_completed(state: State<'_, Arc<Engine>>) -> Result<(), String> {
    state.tasks.lock().unwrap().retain(|t| t.status != "done" || completed_output_missing(t));
    if state.alive.load(Ordering::SeqCst) {
        let _ = rpc(&state, "aria2.purgeDownloadResult", json!([])).await;
    }
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn pause_all(state: State<'_, Arc<Engine>>) -> Result<(), String> {
    if state.alive.load(Ordering::SeqCst) {
        let _ = rpc(&state, "aria2.pauseAll", json!([])).await;
    }
    let pids: Vec<u32> = state.ytdlp_pids.lock().unwrap().drain().map(|(_, p)| p).collect();
    for pid in pids {
        platform::kill_download_process(pid);
    }
    let fast_ids: Vec<String> = {
        let mut tasks = state.tasks.lock().unwrap();
        let mut ids = Vec::new();
        for t in tasks.iter_mut() {
            if ["active", "waiting", "paused"].contains(&t.status.as_str()) && t.source == "fast" {
                ids.push(t.id.clone());
            }
            if ["active", "waiting"].contains(&t.status.as_str()) {
                t.status = "paused".into();
                t.speed = 0;
            }
        }
        ids
    };
    for id in fast_ids {
        let ctl = ctl_of(&state, &id);
        ctl.paused.store(true, Ordering::SeqCst);
    }
    state.save_tasks();
    Ok(())
}

#[tauri::command]
async fn resume_all(state: State<'_, Arc<Engine>>) -> Result<(), String> {
    if state.alive.load(Ordering::SeqCst) {
        let _ = rpc(&state, "aria2.unpauseAll", json!([])).await;
    }
    let paused: Vec<String> = {
        let tasks = state.tasks.lock().unwrap();
        tasks.iter().filter(|t| t.status == "paused" && t.source == "ytdlp").map(|t| t.id.clone()).collect()
    };
    for id in paused {
        update_task(&state, &id, |t| t.status = "waiting".into());
        spawn_ytdlp(Arc::clone(&state), id);
    }
    let fast_ids: Vec<String> = {
        let tasks = state.tasks.lock().unwrap();
        tasks
            .iter()
            .filter(|t| t.status == "paused" && t.source == "fast")
            .map(|t| t.id.clone())
            .collect()
    };
    for id in fast_ids {
        let ctl = ctl_of(&state, &id);
        ctl.paused.store(false, Ordering::SeqCst);
        start_fast(state.inner().clone(), id.clone());
    }
    {
        let mut tasks = state.tasks.lock().unwrap();
        for t in tasks.iter_mut() {
            if t.status == "paused" && (t.source == "aria" || t.source == "fast") {
                t.status = "waiting".into();
            }
        }
    }
    state.save_tasks();
    Ok(())
}

fn open_path(p: &str) {
    platform::open_path(p);
}

#[tauri::command]
fn toggle_maximize(window: tauri::Window) -> Result<bool, String> {
    let maxed = window.is_maximized().map_err(|e| e.to_string())?;
    if maxed {
        window.unmaximize().map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
    }
    Ok(!maxed)
}

/* ============ 手动拖窗（绕开 WebView2 拖放与原生 drag region 的冲突） ============
   Windows 上 data-tauri-drag-region / start_dragging 会被 WebView2 的 OLE 拖放
   拦截吞掉，表现就是"整个窗口拖不动"。这里改成：按下记窗口原点 → 指针移动
   按物理位移直接 set_position，行为可预期，也不受系统拖放开关影响。 */
#[tauri::command]
fn win_drag_begin(window: tauri::WebviewWindow, state: State<'_, Arc<Engine>>) -> Result<(), String> {
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    *state.drag_origin.lock().unwrap() = Some((pos.x, pos.y));
    Ok(())
}

#[tauri::command]
fn win_drag_to(window: tauri::WebviewWindow, state: State<'_, Arc<Engine>>, dx: f64, dy: f64) -> Result<(), String> {
    let origin = *state.drag_origin.lock().unwrap();
    if let Some((x, y)) = origin {
        let _ = window.set_position(tauri::PhysicalPosition::new(
            x + dx.round() as i32,
            y + dy.round() as i32,
        ));
    }
    Ok(())
}

#[tauri::command]
fn win_drag_end(state: State<'_, Arc<Engine>>) {
    *state.drag_origin.lock().unwrap() = None;
}

#[tauri::command]
fn open_task_dir(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let task = state.tasks.lock().unwrap().iter().find(|t| t.id == id)
        .cloned().ok_or("任务不存在")?;
    let dir = Path::new(&task.dir);
    let final_file = task_output_path(&task);
    let partial = task.current_media_file.filter(|path| path.is_file());
    if final_file.is_file() {
        platform::reveal_in_folder(&final_file).map_err(|error| format!("无法定位文件：{error}"))
    } else if let Some(path) = partial {
        platform::reveal_in_folder(&path).map_err(|error| format!("无法定位正在下载的文件：{error}"))
    } else if let Some(folder) = final_file.parent().filter(|folder| folder.is_dir()).or_else(|| dir.is_dir().then_some(dir)) {
        platform::open_folder(folder).map_err(|error| format!("无法打开保存目录：{error}"))
    } else {
        Err(format!("保存目录不存在：{}", dir.display()))
    }
}

#[tauri::command]
fn open_task_file(state: State<'_, Arc<Engine>>, id: String) -> Result<(), String> {
    let full = {
        let tasks = state.tasks.lock().unwrap();
        let task = tasks.iter().find(|task| task.id == id).ok_or("任务不存在")?;
        task_output_path(task)
    };
    if !full.is_file() {
        return Err("找不到本地文件".into());
    }
    open_path(full.to_string_lossy().as_ref());
    Ok(())
}

#[tauri::command]
fn write_clipboard(text: String) -> Result<(), String> {
    platform::write_clipboard(&text)
}

#[tauri::command]
fn open_download_dir(state: State<'_, Arc<Engine>>) -> Result<(), String> {
    open_path(&state.download_dir());
    Ok(())
}

/// 用系统浏览器打开外部链接（只放行 http/https，避免被当成任意命令执行）
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let u = url.trim();
    if !(u.starts_with("https://") || u.starts_with("http://")) {
        return Err("只支持 http/https 链接".into());
    }
    open_path(u);
    Ok(())
}

#[tauri::command]
async fn stats(state: State<'_, Arc<Engine>>) -> Result<Stats, String> {
    let mut download = 0u64;
    let mut upload = 0u64;
    if state.alive.load(Ordering::SeqCst) {
        if let Ok(gs) = rpc(&state, "aria2.getGlobalStat", json!([])).await {
            download = num_field(&gs, "downloadSpeed");
            upload = num_field(&gs, "uploadSpeed");
            state.alive.store(true, Ordering::SeqCst);
        }
    }
    let fast_speed: u64 = {
        let tasks = state.tasks.lock().unwrap();
        tasks
            .iter()
            .filter(|t| t.status == "active" && !t.segments.is_empty())
            .map(|t| t.speed)
            .sum()
    };
    download = download.max(fast_speed);
    let dir = state.download_dir();
    let (total, free) = disk_usage(Path::new(&dir));
    Ok(Stats {
        download_speed: download,
        upload_speed: upload,
        free_space: free,
        total_space: total,
        used_space: total.saturating_sub(free),
        engine: state.alive.load(Ordering::SeqCst),
        ytdlp: state.ytdlp_exe().is_some(),
        sniff_port: 17890,
        dir,
    })
}

fn disk_usage(p: &Path) -> (u64, u64) {
    platform::disk_usage(p)
}

#[tauri::command]
fn list_sniff(state: State<'_, Arc<Engine>>) -> Vec<SniffItem> {
    state.sniff.lock().unwrap().clone()
}

#[tauri::command]
async fn add_sniff_task(state: State<'_, Arc<Engine>>, id: String) -> Result<String, String> {
    let url = {
        let sniff = state.sniff.lock().unwrap();
        sniff.iter().find(|s| s.id == id).map(|s| s.url.clone()).ok_or("资源不存在")?
    };
    let r = add_task_impl(&state, &url, None, None, TaskMeta::default(), true).await;
    if r.is_ok() {
        state.sniff.lock().unwrap().retain(|s| s.id != id);
    }
    r
}

/// 用户点「全部加入」：把待确认列表里的资源一次性放进队列并开始
#[tauri::command]
async fn add_all_sniff(state: State<'_, Arc<Engine>>) -> Result<usize, String> {
    let urls: Vec<String> = state.sniff.lock().unwrap().iter().map(|s| s.url.clone()).collect();
    let mut n = 0usize;
    for u in urls {
        if add_task_impl(&state, &u, None, None, TaskMeta::default(), true).await.is_ok() {
            n += 1;
        }
    }
    state.sniff.lock().unwrap().clear();
    Ok(n)
}

#[tauri::command]
fn clear_sniff(state: State<'_, Arc<Engine>>) {
    state.sniff.lock().unwrap().clear();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Quality {
    id: String,
    label: String,
    size: u64,
    height: u32,
    hdr: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Analysis {
    ok: bool,
    name: String,
    size: u64,
    fmt: String,
    kind: String,
    height: Option<u32>,
    source: String,
    direct_download: bool,
    qualities: Vec<Quality>,
    error: Option<String>,
}

fn configure_ytdlp(cmd: &mut Command) {
    if let Some(proxy) = system_proxy() {
        cmd.arg("--proxy").arg(proxy);
    }
    if let Some((kind, path)) = js_runtime() {
        cmd.arg("--js-runtimes").arg(format!("{kind}:{}", path.display()));
    }
}

fn cookie_opt_out() -> &'static Mutex<HashSet<String>> {
    static CELL: std::sync::OnceLock<Mutex<HashSet<String>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashSet::new()))
}

fn cookie_db(browser: &str) -> Option<PathBuf> {
    let base = if cfg!(windows) {
        let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
        match browser {
            "edge" => local.join("Microsoft").join("Edge").join("User Data").join("Default"),
            "chrome" => local.join("Google").join("Chrome").join("User Data").join("Default"),
            _ => return None,
        }
    } else {
        let home = PathBuf::from(std::env::var_os("HOME")?);
        let support = home.join("Library").join("Application Support");
        match browser {
            "edge" => support.join("Microsoft Edge").join("Default"),
            "chrome" => support.join("Google").join("Chrome").join("Default"),
            _ => return None,
        }
    };
    let modern = base.join("Network").join("Cookies");
    if modern.is_file() {
        return Some(modern);
    }
    let legacy = base.join("Cookies");
    legacy.is_file().then_some(legacy)
}

fn browser_for_cookies(url: &str) -> Option<&'static str> {
    if !needs_browser_cookies(url) {
        return None;
    }
    if cookie_db("edge").is_some() {
        Some("edge")
    } else if cookie_db("chrome").is_some() {
        Some("chrome")
    } else {
        None
    }
}

fn cookie_read_failed(reason: &str) -> bool {
    let lower = reason.to_ascii_lowercase();
    lower.contains("cookie database")
        || lower.contains("could not copy")
        || lower.contains("failed to decrypt")
        || (lower.contains("cookie") && lower.contains("could not find"))
}

fn explain_video_error(url: &str, reason: &str) -> String {
    if is_sniff_only_site(url) {
        return "微信视频号和快手还不能用页面链接直接解析。请在浏览器里打开并播放，再点视频上的「下载当前视频」。".into();
    }
    let lower = reason.to_ascii_lowercase();
    if lower.contains("sign in") || lower.contains("login") || lower.contains("logged in") || lower.contains("fresh cookies") || reason.contains("登录") {
        return format!("{reason}。请先在 Edge 或 Chrome 登录该网站，再重新解析。");
    }
    reason.chars().take(500).collect()
}

async fn ytdlp_analysis(exe: PathBuf, url: &str) -> Result<Analysis, String> {
    let attempts: Vec<Option<&str>> = match browser_for_cookies(url) {
        Some(browser) => vec![Some(browser), None],
        None => vec![None],
    };
    let mut last = String::new();
    for browser in attempts {
        match ytdlp_analysis_once(exe.clone(), url, browser).await {
            Ok(analysis) => return Ok(analysis),
            Err(reason) => {
                let retry_without_cookies = browser.is_some() && cookie_read_failed(&reason);
                last = reason;
                if !retry_without_cookies {
                    break;
                }
            }
        }
    }
    Err(explain_video_error(url, &last))
}

async fn ytdlp_analysis_once(exe: PathBuf, url: &str, browser: Option<&str>) -> Result<Analysis, String> {
    let mut cmd = tokio::process::Command::new(exe);
    configure_ytdlp(cmd.as_std_mut());
    if let Some(browser) = browser {
        cmd.arg("--cookies-from-browser").arg(browser);
    }
    if let Some(referer) = playback_referer(url) {
        cmd.arg("--referer").arg(referer);
        cmd.arg("--user-agent").arg(BROWSER_UA);
    }
    platform::hide_console(cmd.as_std_mut());
    cmd.args(["-J", "--no-playlist", "--skip-download", "--no-color", "--", url])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| "视频解析超时，请检查网络连接后重试".to_string())?
        .map_err(|error| format!("无法启动 yt-dlp：{error}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let reason = stderr.lines().rev().find_map(|line| line.strip_prefix("ERROR: "));
        return Err(reason.unwrap_or("yt-dlp 无法解析此链接").chars().take(500).collect());
    }
    let v: Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| "yt-dlp 返回了无法识别的视频信息".to_string())?;
    let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string();

    let formats = v.get("formats").and_then(|f| f.as_array()).cloned().unwrap_or_default();
    let youtube = is_youtube_host(&host_of(url));
    let mut qs = Vec::new();
    // 同画质优先使用可按字节分段的 YouTube 格式，其余沿用 yt-dlp 的优先级。
    for f in formats.iter().rev() {
        let vcodec = f.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none");
        if vcodec == "none" {
            continue;
        }
        let h = f.get("height").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
        if h == 0 {
            continue;
        }
        let fps = f.get("fps").and_then(|x| x.as_f64()).unwrap_or(0.0) as f32;
        let ext = f.get("ext").and_then(|x| x.as_str()).unwrap_or("mp4").to_string();
        let id = f.get("format_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if id.is_empty() {
            continue;
        }
        let exact_size = f.get("filesize").and_then(Value::as_u64).filter(|size| *size > 0);
        let size = exact_size.or_else(|| f.get("filesize_approx").and_then(Value::as_u64)).unwrap_or(0);
        let protocol = f.get("protocol").and_then(Value::as_str);
        let byte_ranges = youtube && exact_size.is_some() && matches!(protocol, Some("https" | "http"));
        let range = f.get("dynamic_range").and_then(Value::as_str).unwrap_or("");
        let hdr = range.starts_with("HDR") || matches!(range, "HLG" | "DV");
        qs.push((h, fps, id, ext, size, hdr, byte_ranges));
    }
    qs.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then(b.1.total_cmp(&a.1))
            .then(b.6.cmp(&a.6))
    });
    let mut uniq: Vec<_> = Vec::new();
    for q in qs {
        if !uniq.iter().any(|u: &(u32, f32, String, String, u64, bool, bool)| {
            u.0 == q.0 && (u.1 - q.1).abs() < 1.0 && u.3 == q.3 && u.5 == q.5
        }) {
            uniq.push(q);
        }
    }
    if uniq.is_empty() {
        return Err("未解析到可下载的视频画质".into());
    }
    let best = uniq[0].clone();
    let ext = best.3.clone();
    let name = if title.is_empty() { format!("{}.{}", base_name(url), ext) } else { format!("{}.{}", title, ext) };
    let qualities: Vec<Quality> = uniq
        .iter()
        .map(|(h, fps, id, ext, size, hdr, _)| {
            let fps_label = if *fps > 0.0 { format!(" {fps:.0}fps") } else { String::new() };
            Quality {
                id: id.clone(),
                label: format!("{h}p{fps_label} · {}", ext.to_uppercase()),
                size: *size,
                height: *h,
                hdr: *hdr,
            }
        })
        .collect();
    let kind = if matches!(ext.as_str(), "m4a" | "mp3" | "opus" | "flac" | "wav") { "audio" } else { "video" };
    Ok(Analysis {
        ok: true,
        name,
        size: best.4,
        fmt: ext.to_uppercase(),
        kind: kind.into(),
        height: Some(best.0),
        source: "ytdlp".into(),
        direct_download: false,
        qualities,
        error: None,
    })
}

#[tauri::command]
async fn analyze_url(state: State<'_, Arc<Engine>>, url: String) -> Result<Analysis, String> {
    let url = url.trim().to_string();
    let err = |msg: &str| Analysis {
        ok: false,
        name: String::new(),
        size: 0,
        fmt: String::new(),
        kind: String::new(),
        height: None,
        source: String::new(),
        direct_download: false,
        qualities: Vec::new(),
        error: Some(msg.to_string()),
    };
    if url.is_empty() {
        return Ok(err("链接为空"));
    }
    if !url.starts_with("http://") && !url.starts_with("https://") && !url.starts_with("magnet:") {
        return Ok(err("只支持 http/https 或磁力链"));
    }
    if url.starts_with("magnet:") {
        let mut name = "磁力任务".to_string();
        for part in url.split('&') {
            if let Some(dn) = part.strip_prefix("dn=") {
                if !dn.is_empty() {
                    name = dn.replace('+', " ");
                }
            }
        }
        return Ok(Analysis {
            ok: true,
            name,
            size: 0,
            fmt: "BT".into(),
            kind: "torrent".into(),
            height: None,
            source: "aria".into(),
            direct_download: false,
            qualities: Vec::new(),
            error: None,
        });
    }

    // 微信视频号、快手的网页本身没有提取器，探测只会得到 HTML。
    if is_sniff_only_site(&url) && !is_direct_media_ext(&url) && !matches!(ext_of(&url).as_str(), "m3u8" | "mpd") {
        return Ok(err("微信视频号和快手还不能用页面链接直接解析。请在浏览器里打开并播放，再点视频上的「下载当前视频」。"));
    }

    // 视频站点 / m3u8 交给 yt-dlp 先解析，拿到标题、清晰度和体积
    if wants_ytdlp(&url) {
        let Some(exe) = state.ytdlp_exe() else {
            return Ok(err("找不到 yt-dlp，无法解析此视频"));
        };
        return Ok(ytdlp_analysis(exe, &url).await.unwrap_or_else(|message| err(&message)));
    }

    let ext = ext_of(&url);
    let (kind, fmt) = kind_of_ext(&ext);
    let raw_name = base_name(&url);
    let mut name = safe_http_name(&decoded_http_name(&raw_name)).unwrap_or_default();
    let mut size = 0u64;
    let mut direct_download = is_direct_file(&url);
    if let Some(p) = probe(&url).await {
        if is_unattached_html(&p, &url) {
            return Ok(err(SHARE_PAGE_HINT));
        }
        let content_type = p.content_type.as_deref().unwrap_or("").split(';').next().unwrap_or("").trim();
        direct_download = content_type != "text/html" && content_type != "application/xhtml+xml"
            && (direct_download || p.name.is_some()
                || ["audio/", "video/", "image/"].iter().any(|prefix| content_type.starts_with(prefix))
                || matches!(content_type, "application/octet-stream" | "application/pdf"));
        if let Some(n) = p.name.or(p.url_name) {
            name = n;
        }
        size = p.len;
    }
    if name.is_empty() {
        name = url.clone();
    }
    let name_ext = ext_of_file(&name);
    let final_ext = if name_ext.is_empty() { ext.clone() } else { name_ext };
    let (k, f) = if final_ext.is_empty() { (kind, fmt) } else { kind_of_ext(&final_ext) };
    Ok(Analysis {
        ok: true,
        name,
        size,
        fmt: f,
        kind: k.into(),
        height: None,
        source: "http".into(),
        direct_download,
        qualities: Vec::new(),
        error: None,
    })
}

#[tauri::command]
fn pick_dir(state: State<'_, Arc<Engine>>) -> Result<String, String> {
    platform::pick_dir(&state.download_dir())
}

/* ---------- 应用内目录浏览（替代系统自带的超大文件夹对话框） ---------- */

#[derive(serde::Serialize)]
struct DirEntry {
    name: String,
    path: String,
}

#[derive(serde::Serialize)]
struct DirListing {
    path: String,
    parent: Option<String>,
    dirs: Vec<DirEntry>,
    roots: Vec<DirEntry>,
    shortcuts: Vec<DirEntry>,
}

fn dir_roots() -> Vec<DirEntry> {
    #[cfg(target_os = "windows")]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetLogicalDrives() -> u32;
        }
        let mask = unsafe { GetLogicalDrives() };
        let mut out = Vec::new();
        for i in 0..26u32 {
            if mask & (1 << i) != 0 {
                let letter = (b'A' + i as u8) as char;
                out.push(DirEntry {
                    name: format!("{} 盘", letter),
                    path: format!("{}:\\", letter),
                });
            }
        }
        out
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![DirEntry { name: "根目录".into(), path: "/".into() }]
    }
}

fn dir_shortcuts() -> Vec<DirEntry> {
    let home = home_dir();
    let mut out = Vec::new();
    for (label, sub) in [("下载", "Downloads"), ("桌面", "Desktop"), ("文档", "Documents")] {
        let p = std::path::PathBuf::from(&home).join(sub);
        if p.is_dir() {
            out.push(DirEntry { name: label.into(), path: p.to_string_lossy().to_string() });
        }
    }
    out
}

#[tauri::command]
fn list_dirs(state: State<'_, Arc<Engine>>, path: Option<String>) -> Result<DirListing, String> {
    let fallback = state.download_dir();
    let mut target = std::path::PathBuf::from(
        path.filter(|p| !p.trim().is_empty()).unwrap_or_else(|| fallback.clone()),
    );
    if !target.is_dir() {
        target = std::path::PathBuf::from(&fallback);
    }
    browse_dir(target)
}

#[tauri::command]
fn create_download_folder(parent: String, name: String) -> Result<DirListing, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.ends_with('.')
        || name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err("请输入有效的文件夹名称".into());
    }
    let parent = Path::new(&parent);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("请先打开有效的目录".into());
    }
    let target = parent.join(name);
    fs::create_dir(&target).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            "此目录中已有同名文件或文件夹".into()
        } else {
            format!("无法新建文件夹：{error}")
        }
    })?;
    browse_dir(target)
}

fn browse_dir(target: std::path::PathBuf) -> Result<DirListing, String> {
    let mut dirs = Vec::new();
    let rd = std::fs::read_dir(&target).map_err(|_| "无法读取该目录".to_string())?;
    for e in rd.flatten() {
        if !e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name.starts_with('$') {
            continue;
        }
        dirs.push(DirEntry { name, path: e.path().to_string_lossy().to_string() });
    }
    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    Ok(DirListing {
        path: target.to_string_lossy().to_string(),
        parent: target.parent().map(|p| p.to_string_lossy().to_string()),
        dirs,
        roots: dir_roots(),
        shortcuts: dir_shortcuts(),
    })
}

#[tauri::command]
fn clipboard_text() -> Result<String, String> {
    platform::clipboard_text()
}

#[tauri::command]
fn get_settings(state: State<'_, Arc<Engine>>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
async fn set_settings(
    state: State<'_, Arc<Engine>>,
    dir: Option<String>,
    concurrency: Option<u32>,
    limit: Option<f64>,
    threads: Option<u32>,
    close_to_tray: Option<bool>,
    min_to_tray: Option<bool>,
    autostart: Option<bool>,
    start_hidden: Option<bool>,
    magnet_handler: Option<bool>,
    sniff_mode: Option<String>,
) -> Result<Settings, String> {
    {
        let mut s = state.settings.lock().unwrap();
        if let Some(d) = dir {
            let d = d.trim().to_string();
            if !d.is_empty() {
                let _ = fs::create_dir_all(&d);
                s.dir = d;
            }
        }
        if let Some(c) = concurrency {
            s.concurrency = c.clamp(1, 8);
        }
        if let Some(l) = limit {
            s.limit = l;
        }
        if let Some(t) = threads {
            // 最少 2 条连接：设置里填 1 也按 2 条并发，单连接太容易被服务端限速卡住
            s.threads = conn_count(t);
        }
        if let Some(v) = close_to_tray {
            s.close_to_tray = v;
        }
        if let Some(v) = min_to_tray {
            s.min_to_tray = v;
        }
        if let Some(v) = autostart {
            s.autostart = v;
        }
        if let Some(v) = start_hidden {
            s.start_hidden = v;
        }
        if let Some(v) = magnet_handler {
            s.magnet_handler = v;
        }
        if let Some(v) = sniff_mode {
            if ["ask", "queue", "auto"].contains(&v.as_str()) {
                s.sniff_mode = v;
            }
        }
    }
    // 系统侧登记：只在对应开关被改动时才去碰注册表，避免每次存设置都写一遍
    if autostart.is_some() {
        let on = state.settings.lock().unwrap().autostart;
        apply_autostart(on);
    }
    if magnet_handler.is_some() {
        let on = state.settings.lock().unwrap().magnet_handler;
        apply_magnet_handler(on);
    }
    {
        let s = state.settings.lock().unwrap().clone();
        *state.permits.lock().unwrap() = Arc::new(tokio::sync::Semaphore::new(s.concurrency.clamp(1, 8) as usize));
        state.limiter.set_mbps(s.limit);
    }
    if state.alive.load(Ordering::SeqCst) {
        let s = state.settings.lock().unwrap().clone();
        let opts = json!({
            "max-concurrent-downloads": s.concurrency.to_string(),
            "max-overall-download-limit": ((s.limit * 1024.0) as u64).to_string() + "K",
        });
        let _ = rpc(&state, "aria2.changeGlobalOption", json!([opts])).await;
    }
    state.save_settings();
    Ok(state.settings.lock().unwrap().clone())
}

#[tauri::command]
fn copy_extension_path(app: AppHandle, state: State<'_, Arc<Engine>>) -> Result<String, String> {
    let src = extension_dir(&app);
    let dst = state.data_dir.join("extension");
    if src.exists() {
        copy_dir(&src, &dst).map_err(|e| e.to_string())?;
    }
    let path = dst.to_string_lossy().to_string();
    let _ = platform::write_clipboard(&path);
    open_path(&path);
    Ok(path)
}

fn copy_dir(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/* ============================ 引擎版本与更新 ============================ */

#[derive(serde::Serialize)]
struct ToolVersions {
    aria2: Option<String>,
    ytdlp: Option<String>,
    ffmpeg: Option<String>,
}

/// 从 "aria2 version 1.37.0" / "ffmpeg version 9.1-essentials_build" 这类首行里抠出版本号
fn leading_version(line: &str) -> Option<String> {
    let start = line.find(|c: char| c.is_ascii_digit())?;
    let mut end = start;
    for (i, ch) in line[start..].char_indices() {
        if ch.is_ascii_digit() || ch == '.' {
            end = start + i + ch.len_utf8();
        } else {
            break;
        }
    }
    let v = line[start..end].trim_end_matches('.').to_string();
    if v.is_empty() {
        None
    } else {
        Some(v)
    }
}

fn tool_version(name: &str, args: &[&str]) -> Option<String> {
    let exe = platform::tool_exe(name)?;
    let out = platform::hide_console(Command::new(&exe).args(args))
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    leading_version(text.lines().next().unwrap_or(""))
}

/// 读三个外置内核的真实版本号（只读命令，毫秒级）
#[tauri::command]
async fn tool_versions() -> ToolVersions {
    tauri::async_runtime::spawn_blocking(|| ToolVersions {
        aria2: tool_version("aria2c", &["--version"]),
        ytdlp: tool_version("yt-dlp", &["--version"]),
        ffmpeg: tool_version("ffmpeg", &["-version"]),
    })
    .await
    .unwrap_or(ToolVersions {
        aria2: None,
        ytdlp: None,
        ffmpeg: None,
    })
}

/// 让 yt-dlp 自更新：yt-dlp 自带 -U，会走系统代理拉官方最新版并原地替换 exe
#[tauri::command]
async fn update_ytdlp() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let exe = platform::tool_exe("yt-dlp")
            .ok_or_else(|| "找不到 yt-dlp，重启应用让它重新落盘".to_string())?;
        let out = platform::hide_console(Command::new(&exe).arg("-U"))
            .output()
            .map_err(|e| format!("调起 yt-dlp 失败：{e}"))?;
        let mut text = String::from_utf8_lossy(&out.stdout).to_string();
        let err = String::from_utf8_lossy(&out.stderr).to_string();
        if !err.trim().is_empty() {
            if !text.trim().is_empty() {
                text.push('\n');
            }
            text.push_str(err.trim());
        }
        if text.trim().is_empty() {
            return Err("yt-dlp 没有任何输出，可能被网络挡住了".to_string());
        }
        Ok(text.trim().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
/* ============================ 路径与初始化 ============================ */

/// 兼容两种目录结构：仓库根即应用目录（src-tauri/../extension），
/// 或老工作区的 tauri/ 子目录（src-tauri/../../extension）。
fn extension_dir(app: &AppHandle) -> PathBuf {
    if let Ok(resources) = app.path().resource_dir() {
        let packaged = resources.join("extension");
        if packaged.join("manifest.json").is_file() {
            return packaged;
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let up1 = manifest.parent().map(|p| p.join("extension")).unwrap_or_default();
    if up1.exists() {
        return up1;
    }
    manifest.parent().and_then(|p| p.parent()).map(|p| p.join("extension")).unwrap_or(up1)
}

fn project_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().map(|p| p.to_path_buf()).unwrap_or_default().parent().map(|p| p.to_path_buf()).unwrap_or_default()
}

fn home_dir() -> PathBuf {
    // Windows 没有 HOME，只有 USERPROFILE；缺了它默认目录会变成 "."，下载文件就落到当前工作目录
    #[cfg(windows)]
    {
        if let Ok(p) = std::env::var("USERPROFILE") {
            if !p.is_empty() {
                return PathBuf::from(p);
            }
        }
    }
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into()))
}

fn bin_dir() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("FastSave").join("bin")
    } else if cfg!(target_os = "macos") {
        home_dir().join("Library/Application Support/FastSave/bin")
    } else {
        home_dir().join(".config/FastSave/bin")
    }
}

fn default_download_dir() -> PathBuf {
    home_dir().join("Downloads")
}

/// yt-dlp 2025 之后解析 YouTube 的签名必须有一个 JS 运行时，而且默认只认 deno。
/// 优先用我们自己的 bin 里的 deno，其次用 PATH 里的 node / deno；都没有就返回 None。
fn js_runtime() -> Option<(String, PathBuf)> {
    let exe_name = if cfg!(windows) { "deno.exe" } else { "deno" };
    let local = bin_dir().join(exe_name);
    if local.exists() {
        return Some(("deno".to_string(), local));
    }
    let names: [&str; 2] = if cfg!(windows) { ["node.exe", "deno.exe"] } else { ["node", "deno"] };
    let sep = if cfg!(windows) { ';' } else { ':' };
    for dir in std::env::var("PATH").unwrap_or_default().split(sep) {
        if dir.trim().is_empty() {
            continue;
        }
        for n in names {
            let p = Path::new(dir).join(n);
            if p.is_file() {
                let kind = if n.starts_with("node") { "node" } else { "deno" };
                return Some((kind.to_string(), p));
            }
        }
    }
    None
}

/// 首次启动时补一个 deno 到 bin 目录（~45MB，走系统代理，失败就静默跳过，
/// 只是 YouTube 这类站点会继续提示"缺少 JS 运行时"）
fn provision_deno() {
    let exe = bin_dir().join(if cfg!(windows) { "deno.exe" } else { "deno" });
    if exe.exists() || !cfg!(windows) {
        return;
    }
    if js_runtime().is_some() {
        return;
    }
    std::thread::spawn(move || {
        let bin = bin_dir();
        let _ = fs::create_dir_all(&bin);
        let zip = bin.join("deno.zip");
        let url = "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip";
        let mut c = Command::new("curl.exe");
        c.args(["-L", "--fail", "--silent", "--show-error", "-o"])
            .arg(&zip)
            .arg(url);
        // 走代理时 schannel 会去查证书吊销列表，查不通就直接失败（CRYPT_E_REVOCATION_OFFLINE），
        // 必须关掉这个检查
        c.arg("--ssl-no-revoke");
        if let Some(p) = system_proxy() {
            c.arg("--proxy").arg(p);
        }
        let _ = platform::hide_console(&mut c).status();
        if !zip.exists() {
            return;
        }
        // Windows 10 起自带 bsdtar，能直接解 zip，省掉一个 zip 依赖
        let _ = platform::hide_console(Command::new("tar").arg("-xf").arg(&zip).arg("-C").arg(&bin)).status();
        let _ = fs::remove_file(&zip);
    });
}

/// 取系统代理：优先环境变量，其次 Windows 的 WinINET 设置（Clash / v2rayN 等都会写这里）。
/// 国内机器上直连常常失败，下载器必须显式带上代理，否则大厂 CDN 之外一律超时。
fn system_proxy() -> Option<String> {
    for k in ["FASTSAVE_PROXY", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(v) = std::env::var(k) {
            let t = v.trim().to_string();
            if !t.is_empty() {
                return Some(t);
            }
        }
    }
    #[cfg(windows)]
    {
        let key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
        let on = platform::hide_console(Command::new("reg").args(["query", key, "/v", "ProxyEnable"])).output().ok()?;
        if !String::from_utf8_lossy(&on.stdout).contains("0x1") {
            return None;
        }
        let out = platform::hide_console(Command::new("reg").args(["query", key, "/v", "ProxyServer"])).output().ok()?;
        let s = String::from_utf8_lossy(&out.stdout);
        let line = s.lines().find(|l| l.contains("ProxyServer"))?;
        let val = line.split_whitespace().last()?.trim().to_string();
        if val.is_empty() {
            return None;
        }
        // 可能写成 http=127.0.0.1:7890;https=127.0.0.1:7890
        let val = if val.contains('=') {
            val.split(';')
                .find_map(|p| p.split_once('=').map(|(k, v)| (k, v)))
                .map(|(k, v)| if k == "https" { v.to_string() } else { String::new() })
                .filter(|v| !v.is_empty())
                .or_else(|| {
                    val.split(';').find_map(|p| p.split_once('=').map(|(_, v)| v.to_string()))
                })?
        } else {
            val
        };
        return Some(if val.contains("://") { val } else { format!("http://{val}") });
    }
    #[cfg(not(windows))]
    None
}

fn ensure_aria(handle: &AppHandle) -> Option<PathBuf> {
    let dir = bin_dir();
    let _ = fs::create_dir_all(&dir);
    let name = if cfg!(windows) { "aria2c.exe" } else { "aria2c" };
    let target = dir.join(name);
    if target.exists() {
        return Some(target);
    }
    // 仓库不带二进制：优先随包资源，其次工程内占位目录，最后 PATH
    let res_name = if cfg!(windows) { "bin/aria2c.exe" } else { "bin/aria2c" };
    let candidates = [
        handle.path().resolve(res_name, tauri::path::BaseDirectory::Resource).ok(),
        Some(project_dir().join("tauri/src-tauri/resources").join(name)),
        Some(project_dir().join("src-tauri/resources").join(name)),
    ];
    for c in candidates.into_iter().flatten() {
        if c.exists() {
            if fs::copy(&c, &target).is_ok() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o755));
                }
                return Some(target);
            }
        }
    }
    platform::tool_exe("aria2c")
}

/* ============================ 嗅探服务 ============================ */

/// 嗅探「自动接手」的准入条件：只接扩展名明确的文件；
/// 网页、图片、m3u8/ts 分片这类东西永远只进列表，避免把一个视频拆成几百个碎片拖下来
fn sniff_auto_ok(url: &str) -> bool {
    let u = url.to_ascii_lowercase();
    if u.starts_with("magnet:") {
        return false;
    }
    let base = u.split(['?', '#']).next().unwrap_or(&u);
    let ext = base.rsplit('.').next().unwrap_or("");
    const OK: [&str; 32] = [
        "mp4", "mkv", "avi", "mov", "webm", "flv", "wmv", "m4v", "mp3", "m4a", "aac", "wav",
        "flac", "ogg", "zip", "rar", "7z", "tar", "gz", "iso", "pdf", "apk", "exe", "msi", "dmg",
        "pkg", "epub", "torrent", "docx", "xlsx", "pptx", "srt",
    ];
    const NO: [&str; 15] = [
        "m3u8", "m4s", "html", "htm", "php", "js", "css", "json", "jpg", "jpeg", "png", "gif",
        "webp", "svg", "xml",
    ];
    if NO.contains(&ext) {
        return false;
    }
    OK.contains(&ext)
}

fn start_sniff_server(engine: Arc<Engine>) {
    std::thread::spawn(move || {
        let server = match tiny_http::Server::http("127.0.0.1:17890") {
            Ok(s) => s,
            Err(e) => {
                eprintln!("嗅探端口不可用: {e}");
                return;
            }
        };
        for mut req in server.incoming_requests() {
            let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap();
            // 浏览器扩展的 content script 走页面源发请求，必须放行 CORS 预检
            if req.method() == &tiny_http::Method::Options {
                let _ = req.respond(
                    tiny_http::Response::empty(204)
                        .with_header(h("Access-Control-Allow-Origin", "*"))
                        .with_header(h("Access-Control-Allow-Methods", "POST, OPTIONS"))
                        .with_header(h("Access-Control-Allow-Headers", "content-type, x-dl-token"))
                        .with_header(h("Access-Control-Allow-Private-Network", "true"))
                        .with_header(h("Access-Control-Max-Age", "86400")),
                );
                continue;
            }
            let url_path = req.url().to_string();
            let token = req
                .headers()
                .iter()
                .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case("X-DL-Token"))
                .map(|h| h.value.as_str().to_string())
                .unwrap_or_default();
            if !url_path.starts_with("/sniff") {
                let _ = req.respond(tiny_http::Response::from_string("not found").with_status_code(404));
                continue;
            }
            if token != "fastsave-local" {
                // 旧版 DL Shell 扩展发的是 dlshell-local：给它一句能看懂的提示，
                // 别再让前端落到 (j.error || '未知错误') 里的"未知错误"
                let _ = req.respond(
                    tiny_http::Response::from_string(
                        "{\"ok\":false,\"error\":\"扩展版本过旧：请在 chrome://extensions 重新加载 FastSave 0.2.2\"}",
                    )
                    .with_status_code(403)
                    .with_header(h("Content-Type", "application/json"))
                    .with_header(h("Access-Control-Allow-Origin", "*")),
                );
                continue;
            }
            let mut body = String::new();
            let _ = req.as_reader().take(1 << 20).read_to_string(&mut body);
            let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let src = parsed.get("src").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let page = parsed.get("pageUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let title = parsed.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if src.is_empty() && page.is_empty() {
                let _ = req.respond(
                    tiny_http::Response::from_string("{\"ok\":false,\"error\":\"缺少链接\"}")
                        .with_status_code(400)
                        .with_header(h("Content-Type", "application/json"))
                        .with_header(h("Access-Control-Allow-Origin", "*")),
                );
                continue;
            }
            let target = if src.is_empty() { page.clone() } else { src.clone() };
            let mode = engine.settings.lock().unwrap().sniff_mode.clone();
            let decode_key = parsed.get("decodeKey").and_then(|item| match item {
                Value::String(text) => parse_decode_key(text),
                Value::Number(number) => number.as_u64(),
                _ => None,
            });
            let new_resource = {
                let mut sniff = engine.sniff.lock().unwrap();
                if sniff.iter().any(|s| s.url == target) {
                    false
                } else {
                    sniff.insert(0, SniffItem { id: rand_id("s"), title: if title.is_empty() { target.clone() } else { title }, url: target.clone(), kind: "video".into(), page, at: now() });
                    true
                }
            };
            // ask = 只进列表等人确认；queue = 自动入队（先暂停，不抢带宽）；auto = 直接开始
            if new_resource && mode != "ask" && sniff_auto_ok(&target) {
                let eng = engine.clone();
                let t = target.clone();
                let start_now = mode == "auto";
                tauri::async_runtime::spawn(async move {
                    let _ = add_task_impl(
                        &eng,
                        &t,
                        None,
                        None,
                        TaskMeta { decode_key, ..TaskMeta::default() },
                        start_now,
                    )
                    .await;
                });
            }
            let _ = req.respond(
                tiny_http::Response::from_string("{\"ok\":true}")
                    .with_header(h("Content-Type", "application/json"))
                    .with_header(h("Access-Control-Allow-Origin", "*")),
            );
        }
    });
}

/* ============================ 入口 ============================ */

static INSTANCE_LOCK: std::sync::OnceLock<Mutex<Option<std::net::TcpListener>>> = std::sync::OnceLock::new();

/// 外部入口：普通链接（open-with / magnet）或浏览器扩展通过 fastsave:// 协议拉起
#[derive(Clone, Serialize)]
struct IncomingLink {
    url: String,
    /// true = 用户在浏览器里点了“下载当前视频”，落地后直接开始下载
    grab: bool,
    /// 视频号解密密钥，用字符串传递，避免前端把大整数截断。
    #[serde(rename = "decodeKey", default, skip_serializing_if = "Option::is_none")]
    decode_key: Option<String>,
}

/// 用户在右键菜单或下载链接上明确点中的地址：直链、磁力都按这条下，
/// 不再被「当前页是 YouTube」覆盖成视频页。
fn explicit_grab_url(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() || t.len() > 4000 {
        return None;
    }
    if t.to_ascii_lowercase().starts_with("magnet:?") {
        return Some(t.to_string());
    }
    reqwest::Url::parse(t)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
        .map(|url| url.to_string())
}

fn grab_target(page: &str, src: &str, prefer_src: bool) -> Option<String> {
    // 磁力链没有页面解析这一说，无论从哪来都直接下。
    if prefer_src || src.trim().to_ascii_lowercase().starts_with("magnet:?") {
        if let Some(url) = explicit_grab_url(src) {
            return Some(url);
        }
    }
    let page = reqwest::Url::parse(page.trim()).ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host());
    let src = reqwest::Url::parse(src.trim()).ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host());
    // 页面能被 yt-dlp 解析时，不用播放器里的分轨或 CDN 直链，否则容易下成无声或只有预览。
    if let Some(url) = page.as_ref() {
        if is_extractor_site(url.as_str()) {
            return Some(url.to_string());
        }
    }
    src.or(page).map(|url| url.to_string())
}

/// 解析浏览器扩展用的 `fastsave://grab?page=...&src=...&title=...`。
fn parse_grab_uri(s: &str) -> Option<String> {
    let u = reqwest::Url::parse(s).ok()?;
    if u.scheme() != "fastsave" || u.host_str() != Some("grab") {
        return None;
    }
    let (mut src, mut page, mut prefer_src) = (String::new(), String::new(), false);
    for (k, v) in u.query_pairs() {
        match k.as_ref() {
            "src" => src = v.into_owned(),
            "page" | "pageUrl" => page = v.into_owned(),
            "prefer" => prefer_src = v.eq_ignore_ascii_case("src"),
            _ => {}
        }
    }
    grab_target(&page, &src, prefer_src)
}

fn grab_decode_key(uri: &str) -> Option<String> {
    let url = reqwest::Url::parse(uri).ok()?;
    if url.scheme() != "fastsave" || url.host_str() != Some("grab") {
        return None;
    }
    url.query_pairs().find_map(|(key, value)| {
        (key.as_ref() == "decodeKey").then(|| parse_decode_key(&value).map(|item| item.to_string())).flatten()
    })
}

/// 命令行里带的“下载链接”：open-with / 默认磁力链接 / 拖到 exe 上都会走这里，
/// 以及扩展在主程序没开时通过 fastsave:// 协议拉起的链接。
fn external_arg() -> Option<IncomingLink> {
    for a in std::env::args().skip(1) {
        let t = a.trim();
        if let Some(url) = parse_grab_uri(t) {
            return Some(IncomingLink { url, grab: true, decode_key: grab_decode_key(t) });
        }
        let l = t.to_ascii_lowercase();
        if l.starts_with("http://") || l.starts_with("https://") || l.starts_with("magnet:") || l.ends_with(".torrent") {
            return Some(IncomingLink { url: t.to_string(), grab: false, decode_key: None });
        }
    }
    None
}

/// 注册 fastsave:// 协议（HKCU，按用户，免管理员）。
/// 扩展在主程序没开时点“下载当前视频”，Windows 就会用这个协议把程序拉起来。
#[cfg(target_os = "windows")]
fn register_grab_scheme() {
    let Ok(exe) = std::env::current_exe() else { return };
    let base = r"HKCU\Software\Classes\fastsave";
    let cmd = format!("\"{}\" \"%1\"", exe.display());
    let _ = platform::hide_console(Command::new("reg").args([
        "add", base, "/ve", "/t", "REG_SZ", "/d", "URL:FastSave Grab", "/f",
    ]))
    .output();
    let _ = platform::hide_console(Command::new("reg").args([
        "add", base, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "", "/f",
    ]))
    .output();
    let _ = platform::hide_console(Command::new("reg").args([
        "add", &format!("{base}\\shell\\open\\command"), "/ve", "/t", "REG_SZ", "/d", &cmd, "/f",
    ]))
    .output();
}

#[cfg(not(target_os = "windows"))]
fn register_grab_scheme() {}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 第二个实例：把链接（若有）交给正在跑的那个，然后自己退出。
/// 浏览器扩展拉起的链接走 /grab（落地即开始下载）；普通 open-with 仍走 /open。
fn forward_to_running(incoming: Option<&IncomingLink>) {
    if let Ok(mut s) = std::net::TcpStream::connect(("127.0.0.1", 17899)) {
        let (path, body, ctype) = match incoming {
            Some(link) if link.grab => (
                "/grab",
                serde_json::json!({ "pageUrl": "", "src": link.url, "title": "" }).to_string(),
                "application/json",
            ),
            Some(link) => ("/open", link.url.clone(), "text/plain"),
            None => ("/open", String::new(), "text/plain"),
        };
        let head = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = s.write_all(head.as_bytes());
        let _ = s.write_all(body.as_bytes());
        let _ = s.flush();
        let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
        let mut buf = String::new();
        let _ = s.read_to_string(&mut buf);
    }
}

fn queue_incoming(app: &AppHandle, link: IncomingLink) {
    if let Some(engine) = app.try_state::<Arc<Engine>>() {
        engine.pending_links.lock().unwrap().push(link);
        let _ = app.emit("fs-incoming", ());
    }
}

fn find_sub(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

/// 监听 17899：接收第二个实例转发来的链接 / “把窗口拿出来”
fn start_instance_server(app: AppHandle) {
    let listener = INSTANCE_LOCK
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|mut g| g.take());
    let Some(listener) = listener else { return };
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut s) = conn else { continue };
            // 请求体可能超过一次 read 的量（浏览器扩展传来的 JSON 里带长链接），
            // 按 Content-Length 收满为止；不依赖对端关闭连接，避免互相等死。
            let _ = s.set_read_timeout(Some(Duration::from_millis(1200)));
            let mut buf: Vec<u8> = Vec::with_capacity(16384);
            let mut chunk = [0u8; 4096];
            loop {
                let n = match s.read(&mut chunk) { Ok(n) => n, Err(_) => break };
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 65536 {
                    break;
                }
                if let Some(sep) = find_sub(&buf, b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..sep]).to_string();
                    let need = head
                        .lines()
                        .find(|l| l.to_ascii_lowercase().starts_with("content-length:"))
                        .and_then(|l| l.split(':').nth(1))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buf.len() >= sep + 4 + need {
                        break;
                    }
                }
            }
            let text = String::from_utf8_lossy(&buf).to_string();
            let first = text.lines().next().unwrap_or("").to_ascii_uppercase();
            let body = text.split("\r\n\r\n").nth(1).unwrap_or("").trim().to_string();

            if first.starts_with("OPTIONS") {
                // Access-Control-Allow-Private-Network：Chrome 的新私有网络访问检查。
                // 扩展的 service worker 从公网页面跳到 127.0.0.1 时，没有这个头会被预检拦掉，
                // 表现就是"点了下载，主程序什么都没收到"。
                let _ = s.write_all(
                    b"HTTP/1.1 204 No Content\r\n\
Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Headers: *\r\n\
Access-Control-Allow-Methods: POST, OPTIONS\r\n\
Access-Control-Allow-Private-Network: true\r\n\
Content-Length: 0\r\nConnection: close\r\n\r\n",
                );
                continue;
            }

            // 浏览器扩展点「下载」：/grab 收 JSON，取出页面链接 → 弹前台 + 交给前端解析下载
            if first.starts_with("POST /GRAB") {
                let parsed = serde_json::from_str::<serde_json::Value>(&body).unwrap_or(Value::Null);
                let link = {
                    let page = parsed.get("pageUrl").and_then(Value::as_str).unwrap_or("");
                    let src = parsed.get("src").and_then(Value::as_str).unwrap_or("");
                    let prefer_src = parsed
                        .get("prefer")
                        .and_then(Value::as_str)
                        .is_some_and(|p| p.eq_ignore_ascii_case("src"));
                    grab_target(page, src, prefer_src)
                };
                match link {
                    Some(u) => {
                        // 先把窗口拿到前台：前端收到事件后会 focus 输入框，窗口还藏着的话焦点会丢
                        show_main_window(&app);
                        let decode_key = parsed.get("decodeKey").and_then(|item| match item {
                            Value::String(text) => parse_decode_key(text).map(|key| key.to_string()),
                            Value::Number(number) => number.as_u64().map(|key| key.to_string()),
                            _ => None,
                        });
                        queue_incoming(&app, IncomingLink { url: u, grab: true, decode_key });
                        let payload: &[u8] = r#"{"ok":true}"#.as_bytes();
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\
Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Headers: *\r\n\
Content-Length: {}\r\nConnection: close\r\n\r\n",
                            payload.len()
                        );
                        let _ = s.write_all(head.as_bytes());
                        let _ = s.write_all(payload);
                    }
                    None => {
                        let payload: &[u8] = r#"{"ok":false,"error":"没有收到链接"}"#.as_bytes();
                        let head = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\
Access-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            payload.len()
                        );
                        let _ = s.write_all(head.as_bytes());
                        let _ = s.write_all(payload);
                    }
                }
                continue;
            }

            if !body.is_empty() {
                queue_incoming(&app, IncomingLink { url: body, grab: false, decode_key: None });
            }
            show_main_window(&app);
            let _ = s.write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
    });
}

/* ---------------- 开机自启 / 磁力链接接管 ---------------- */

#[cfg(target_os = "windows")]
fn apply_autostart(enable: bool) {
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if enable {
        if let Ok(exe) = std::env::current_exe() {
            let val = format!("\"{}\" --hidden", exe.display());
            let _ = platform::hide_console(Command::new("reg").args([
                "add", key, "/v", "FastSave", "/t", "REG_SZ", "/d", &val, "/f",
            ]))
            .output();
        }
    } else {
        let _ = platform::hide_console(Command::new("reg").args([
            "delete", key, "/v", "FastSave", "/f",
        ]))
        .output();
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_autostart(_enable: bool) {}

#[cfg(target_os = "windows")]
fn apply_magnet_handler(enable: bool) {
    let base = r"HKCU\Software\Classes\magnet";
    if enable {
        let _ = platform::hide_console(Command::new("reg").args([
            "add", base, "/ve", "/t", "REG_SZ", "/d", "URL:Magnet link", "/f",
        ]))
        .output();
        let _ = platform::hide_console(Command::new("reg").args([
            "add", base, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "", "/f",
        ]))
        .output();
        if let Ok(exe) = std::env::current_exe() {
            let cmd = format!("\"{}\" \"%1\"", exe.display());
            let open_cmd = format!(r"{base}\shell\open\command");
            let _ = platform::hide_console(Command::new("reg").args([
                "add", &open_cmd, "/ve", "/t", "REG_SZ", "/d", &cmd, "/f",
            ]))
            .output();
        }
    } else {
        let _ = platform::hide_console(Command::new("reg").args(["delete", base, "/f"]))
            .output();
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_magnet_handler(_enable: bool) {}

#[tauri::command]
fn hide_to_tray(window: tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn take_pending_links(state: State<'_, Arc<Engine>>) -> Vec<IncomingLink> {
    std::mem::take(&mut *state.pending_links.lock().unwrap())
}

/// 真正退出（托盘“退出”、close_to_tray 关闭时用）
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

pub fn run() {
    let incoming_url = external_arg();
    // 单实例锁：17899 端口被占用说明已有实例在跑
    match std::net::TcpListener::bind(("127.0.0.1", 17899)) {
        Ok(l) => {
            let _ = INSTANCE_LOCK.set(Mutex::new(Some(l)));
        }
        Err(_) => {
            forward_to_running(incoming_url.as_ref());
            return;
        }
    }
    let incoming = incoming_url.clone();
    tauri::Builder::default()
        .setup(move |app| {
            provision_deno();
            // 扩展在主程序没开时点“下载当前视频”：靠这个协议把程序拉起来
            register_grab_scheme();
            let handle = app.handle().clone();
            let data_dir = handle.path().app_data_dir().unwrap_or_else(|_| home_dir().join(".fastsave"));
            fs::create_dir_all(&data_dir).ok();

            // 窗口尺寸：默认 900×600（这套布局正好完整展示），并记住用户上次拖出来的大小。
            if let Some(win) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                if let Ok(h) = win.hwnd() {
                    platform::round_corners(h.0 as isize);
                }
                let saved: Option<(f64, f64)> = fs::read_to_string(data_dir.join("window.json"))
                    .ok()
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                    .and_then(|v| {
                        Some((
                            v.get("w")?.as_f64()?,
                            v.get("h")?.as_f64()?,
                        ))
                    });
                let (dw, dh) = saved.unwrap_or((900.0, 600.0));
                if let Ok(Some(mon)) = win.current_monitor() {
                    let sf = mon.scale_factor();
                    let mw = mon.size().width as f64 / sf;
                    let mh = mon.size().height as f64 / sf;
                    // 有些机器上屏幕的逻辑尺寸比"设计最小尺寸"还小（1536×960 屏 + 200% 缩放
                    // 只有 768×480 逻辑），这时必须以屏幕为先，否则窗口必然有一部分在屏外，
                    // 内容也会被裁掉。宁可把窗口压小，也不能超出屏幕。
                    let min_w = 720.0_f64.min(mw * 0.94);
                    let min_h = 460.0_f64.min(mh * 0.88);
                    let w = dw.min(mw * 0.94).max(min_w);
                    let h = dh.min(mh * 0.88).max(min_h);
                    let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(w, h)));
                    let _ = win.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
                        min_w, min_h,
                    ))));
                    let _ = win.center();
                }

                // 尺寸记忆：定时比对，变化才写盘（不产生任何外部进程/窗口）
                let wref = win.clone();
                let path = data_dir.join("window.json");
                tauri::async_runtime::spawn(async move {
                    let mut last = String::new();
                    loop {
                        if let (Ok(sz), Ok(sf)) = (wref.inner_size(), wref.scale_factor()) {
                            let w = (sz.width as f64 / sf).round() as u32;
                            let h = (sz.height as f64 / sf).round() as u32;
                            if w >= 400 && h >= 300 {
                                let js = format!("{{\"w\":{w},\"h\":{h}}}");
                                if js != last {
                                    let _ = fs::write(&path, &js);
                                    last = js;
                                }
                            }
                        }
                        tokio::time::sleep(Duration::from_secs(3)).await;
                    }
                });
            }
            let aria = ensure_aria(&handle);

            let mut settings: Settings = fs::read_to_string(data_dir.join("settings.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            if settings.dir.is_empty() || settings.dir.starts_with('.') {
                settings.dir = default_download_dir().to_string_lossy().to_string();
            }
            let mut tasks: Vec<Task> = fs::read_to_string(data_dir.join("tasks.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            // 重启后 aria2 的 gid 全部失效：未完成的分片任务统一置为暂停，恢复时重新发起
            for t in tasks.iter_mut() {
                if (t.source == "ytdlp" || !t.segments.is_empty())
                    && matches!(t.status.as_str(), "active" | "waiting" | "merging")
                {
                    t.status = "paused".into();
                    t.speed = 0;
                    for seg in t.segments.iter_mut() {
                        seg.speed = 0;
                        if seg.status != "done" {
                            seg.status = "paused".into();
                        }
                    }
                }
                if !t.segments.is_empty()
                    && matches!(t.status.as_str(), "active" | "waiting")
                {
                    t.status = "paused".into();
                }
            }

            let conc = settings.concurrency;
            let engine = Arc::new(Engine {
                port: free_port(),
                secret: rand_id("fs"),
                client: reqwest::Client::builder().timeout(Duration::from_secs(6)).build().unwrap(),
                tasks: Mutex::new(tasks),
                sniff: Mutex::new(Vec::new()),
                settings: Mutex::new(settings),
                aria: Mutex::new(None),
                ytdlp_pids: Mutex::new(HashMap::new()),
            ytdlp_tries: Mutex::new(HashMap::new()),
                alive: AtomicBool::new(false),
                bin_dir: aria.as_ref().and_then(|p| p.parent()).map(|p| p.to_path_buf()).unwrap_or_else(bin_dir),
                data_dir: data_dir.clone(),
                ctls: Mutex::new(HashMap::new()),
                permits: Mutex::new(Arc::new(tokio::sync::Semaphore::new(
                    conc.clamp(1, 8) as usize,
                ))),
                limiter: Arc::new(Limiter::new()),
                last_save: Mutex::new(None),
                pending_links: Mutex::new(incoming.clone().into_iter().collect()),
                drag_origin: Mutex::new(None),
            });
            engine.limiter.set_mbps(engine.settings.lock().unwrap().limit);


            if aria.is_some() {
                if let Err(e) = start_aria2(&engine) {
                    eprintln!("aria2 启动失败: {e}");
                }
            } else {
                eprintln!("未找到 aria2c：BT/磁力与无 Range 直链将不可用，可放入 bin 目录或 PATH");
            }
            app.manage(engine.clone());
            start_sniff_server(engine.clone());
            start_instance_server(app.handle().clone());

            /* ---------- 托盘：显示 / 全部开始 / 全部暂停 / 退出 ---------- */
            {
                use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
                let show_i = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
                let start_i = MenuItem::with_id(app, "start", "全部开始", true, None::<&str>)?;
                let pause_i = MenuItem::with_id(app, "pause", "全部暂停", true, None::<&str>)?;
                let sep = PredefinedMenuItem::separator(app)?;
                let quit_i = MenuItem::with_id(app, "quit", "退出 FastSave", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_i, &start_i, &pause_i, &sep, &quit_i])?;
                let mut tb = TrayIconBuilder::with_id("fastsave-tray")
                    .tooltip("FastSave · 后台下载中")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, ev| match ev.id().as_ref() {
                        "show" => show_main_window(app),
                        "start" => {
                            let _ = app.emit("fs-tray", "start");
                            show_main_window(app);
                        }
                        "pause" => {
                            let _ = app.emit("fs-tray", "pause");
                            show_main_window(app);
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, ev| {
                        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                            show_main_window(tray.app_handle());
                        }
                    });
                if let Some(icon) = app.default_window_icon().cloned() {
                    tb = tb.icon(icon);
                }
                tb.build(app)?;
            }

            // 开机自启 / 用户选了“启动后待在托盘”：不弹主窗口
            let launch_from_browser = std::env::args()
                .any(|arg| arg.trim_end_matches('/').eq_ignore_ascii_case("fastsave://open"));
            let start_hidden = incoming.is_none() && !launch_from_browser
                && (std::env::args().any(|a| a == "--hidden")
                    || engine.settings.lock().unwrap().start_hidden);
            if let Some(w) = app.get_webview_window("main") {
                if start_hidden {
                    let _ = w.hide();
                } else {
                    // 窗口按 visible:false 创建，这里显式亮出来，避免静默启动时闪一下
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }

            let eng = engine.clone();
            tauri::async_runtime::spawn(async move {
                wait_aria(&eng).await;
                let mut last = Instant::now();
                loop {
                    sync_tasks(&eng).await;
                    if last.elapsed() > Duration::from_secs(10) {
                        eng.save_tasks();
                        last = Instant::now();
                    }
                    tokio::time::sleep(Duration::from_millis(700)).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            add_task,
            analyze_url,
            pick_dir,
            list_dirs,
            create_download_folder,
            clipboard_text,
            list_tasks,
            redownload_task,
            pause_task,
            resume_task,
            remove_task,
            restore_task,
            purge_task,
            clear_completed,
            pause_all,
            resume_all,
            open_task_dir,
            open_task_file,
            write_clipboard,
            open_download_dir,
            open_url,
            stats,
            list_sniff,
            add_sniff_task,
            add_all_sniff,
            clear_sniff,
            get_settings,
            set_settings,
            copy_extension_path,
            tool_versions,
            update_ytdlp,
            toggle_maximize,
            win_drag_begin,
            win_drag_to,
            win_drag_end,
            hide_to_tray,
            take_pending_links,
            quit_app
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let app = window.app_handle();
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let close_to_tray = app
                        .try_state::<Arc<Engine>>()
                        .map(|s| s.settings.lock().unwrap().close_to_tray)
                        .unwrap_or(false);
                    if close_to_tray {
                        // 关窗不退出：收进托盘，下载继续跑
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                tauri::WindowEvent::Resized(_) => {
                    if window.is_minimized().unwrap_or(false) {
                        let min_to_tray = app
                            .try_state::<Arc<Engine>>()
                            .map(|s| s.settings.lock().unwrap().min_to_tray)
                            .unwrap_or(false);
                        if min_to_tray {
                            let _ = window.hide();
                        }
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building FastSave")
        .run(|app, event| {
            if let RunEvent::Ready = event {
                // 静默启动：窗口已由 tao 显示出来，Ready 之后再收进托盘，避免一闪
                let hidden = std::env::args().any(|a| a == "--hidden")
                    || app
                        .try_state::<Arc<Engine>>()
                        .map(|s| s.settings.lock().unwrap().start_hidden)
                        .unwrap_or(false);
                if hidden {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.hide();
                    }
                }
            }
            if let RunEvent::Exit = event {
                if let Some(state) = app.try_state::<Arc<Engine>>() {
                    if let Some(mut child) = state.aria.lock().unwrap().take() {
                        let _ = child.kill();
                    }
                }
            }
        });
}



/* ============================ 扩展交给主程序的链接 ============================ */
#[cfg(test)]
mod grab_tests {
    #[test]
    fn download_content_disposition_decodes_and_prefers_extended_names() {
        assert_eq!(disposition_name("attachment; filename=\"fallback.txt\"; FiLeNaMe* = UTF-8'zh'%E4%B8%80%E9%94%AE.txt").as_deref(), Some("一键.txt"));
        assert_eq!(disposition_name("attachment; filename=\"%E4%B8%80%E9%94%AE+demo.txt\"").as_deref(), Some("一键+demo.txt"));
        assert_eq!(disposition_name("attachment; filename=\"原始;文件 100%.txt\"; filename*=UTF-8''%FF").as_deref(), Some("原始;文件 100%.txt"));
        assert_eq!(disposition_name("attachment; filename*=ISO-8859-1''caf%E9.txt").as_deref(), Some("café.txt"));
        assert_eq!(disposition_name("attachment; filename*=UTF-8''..%2FCON.txt").as_deref(), Some("_CON.txt"));
        assert_eq!(decoded_http_name("%E4%B8%80%ZZ.txt"), "%E4%B8%80%ZZ.txt");
    }

    #[test]
    fn only_unattached_html_share_pages_are_rejected() {
        let mut probe = Probe {
            len: 7905, ranges: false, name: None, url_name: None,
            content_type: Some("Text/HTML; charset=UTF-8".into()),
        };
        assert!(is_unattached_html(&probe, "https://example.test/s/share"));
        assert!(!is_unattached_html(&probe, "https://example.test/index.html"));
        probe.name = Some("附件.html".into());
        assert!(!is_unattached_html(&probe, "https://example.test/d/file"));
    }

    use super::*;

    #[test]
    fn youtube_page_wins_when_the_click_is_not_a_direct_link() {
        let got = grab_target(
            "https://www.youtube.com/watch?v=abcdefghijk",
            "https://rr3---sn-abc.googlevideo.com/videoplayback?id=1",
            false,
        )
        .unwrap();
        assert!(got.contains("youtube.com/watch?v=abcdefghijk"), "{got}");
    }

    #[test]
    fn prefer_src_keeps_the_file_link() {
        let src = "https://cdn.example.com/files/demo.zip";
        let got = grab_target("https://www.youtube.com/watch?v=abcdefghijk", src, true).unwrap();
        assert_eq!(got, src);
    }

    #[test]
    fn douyin_page_wins_over_the_cdn_file() {
        let got = grab_target(
            "https://www.douyin.com/video/7123456789012345678",
            "https://v.douyinvod.com/play/a.mp4",
            false,
        )
        .unwrap();
        assert!(got.contains("douyin.com/video/"), "{got}");
    }

    #[test]
    fn wechat_page_is_not_sent_to_the_extractor() {
        let page = "https://channels.weixin.qq.com/web/pages/feed";
        assert!(is_sniff_only_site(page));
        assert!(!wants_ytdlp(page));
        assert!(wants_ytdlp("https://channels.weixin.qq.com/play/a.m3u8"));
    }

    #[test]
    fn captured_cdn_urls_get_the_page_referer() {
        assert_eq!(playback_referer("https://v.douyinvod.com/play/a.mp4?x=1"), Some("https://www.douyin.com/"));
        assert_eq!(playback_referer("https://sns-video-bd.xhscdn.com/stream/a.mp4"), Some("https://www.xiaohongshu.com/"));
        assert_eq!(playback_referer("https://v.kwaicdn.com/ksc1/a.mp4"), Some("https://www.kuaishou.com/"));
        assert_eq!(playback_referer("https://finder.video.qq.com/a.mp4"), Some("https://channels.weixin.qq.com/"));
        assert_eq!(playback_referer("https://wxapp.tc.qq.com/251/20302/stodownload?idx=1"), Some("https://channels.weixin.qq.com/"));
        assert_eq!(playback_referer("https://www.douyin.com/video/7123456789012345678"), None);
        assert_eq!(playback_referer("https://example.com/files/a.mp4"), None);
    }

    #[test]
    fn wechat_keystream_matches_the_published_vector_and_restores_ftyp() {
        let stream = channels_prefix_keystream(42);
        let hex: String = stream[..64].iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(
            hex,
            "bbd61fa5105a596a9b3cc89c4acb57baf2469ccfa2bc2790c84d04a408160c5d6ef7a3bd4b47bd78772b307de053be9a9f867e3b17f7d5935722e31b375f9c62"
        );
        let mut sample = vec![0u8; 32];
        sample[4..8].copy_from_slice(b"ftyp");
        apply_channels_prefix(&mut sample, 0, &stream);
        assert!(!playable_header(&sample));
        apply_channels_prefix(&mut sample, 0, &stream);
        assert_eq!(&sample[4..8], b"ftyp");
        let dir = std::env::temp_dir().join("fastsave-wechat-decrypt");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("encrypted.bin");
        let mut stored = vec![0u8; 64];
        stored[4..8].copy_from_slice(b"ftyp");
        stored[8..12].copy_from_slice(b"isom");
        apply_channels_prefix(&mut stored, 0, &stream);
        std::fs::write(&file, &stored).unwrap();
        let renamed = finish_wechat_file(&file, Some(42)).unwrap();
        let final_path = renamed.unwrap_or(file);
        assert!(file_starts_playable(&final_path), "{}", final_path.display());
        assert_eq!(final_path.extension().and_then(|item| item.to_str()), Some("mp4"));
    }

    #[test]
    fn json_saved_as_mp4_is_not_playable() {
        let dir = std::env::temp_dir().join("fastsave-payload-test");
        std::fs::create_dir_all(&dir).unwrap();
        let bad = dir.join("bad.mp4");
        std::fs::write(&bad, br#"{"status_code":403,"status_msg":"forbidden"}"#).unwrap();
        assert!(payload_is_text(&bad));
        let good = dir.join("good.mp4");
        let mut bytes = vec![0, 0, 0, 0x18];
        bytes.extend_from_slice(b"ftypisom");
        std::fs::write(&good, &bytes).unwrap();
        assert!(!payload_is_text(&good));
    }

    #[test]
    fn chinese_video_pages_go_to_ytdlp_but_files_do_not() {
        assert!(wants_ytdlp("https://www.xiaohongshu.com/explore/abc123"));
        assert!(wants_ytdlp("https://xhslink.com/a/abc"));
        assert!(wants_ytdlp("https://v.douyin.com/abc/"));
        assert!(!wants_ytdlp("https://www.kuaishou.com/short-video/abc"));
        assert!(!wants_ytdlp("https://v.douyinvod.com/play/a.mp4"));
    }

    #[test]
    fn empty_src_falls_back_to_the_page() {
        let got = grab_target("https://www.bilibili.com/video/BV1xx411c7mD", "", true).unwrap();
        assert!(got.contains("bilibili.com/video/BV1xx411c7mD"), "{got}");
    }

    #[test]
    fn magnet_is_accepted_from_the_context_menu() {
        let src = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
        assert_eq!(grab_target("https://example.com/torrents", src, false).as_deref(), Some(src));
    }

    #[test]
    fn grab_uri_prefer_src_overrides_the_youtube_page() {
        let uri = "fastsave://grab?pageUrl=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabcdefghijk&src=https%3A%2F%2Fcdn.example.com%2Fa.zip&prefer=src";
        assert_eq!(parse_grab_uri(uri).as_deref(), Some("https://cdn.example.com/a.zip"));
    }
}

/* ============================ 目录浏览回归测试 ============================ */
#[cfg(test)]
mod dir_tests {
    use super::*;

    #[test]
    fn browse_home_lists_folders() {
        let home = std::path::PathBuf::from(home_dir());
        let l = browse_dir(home.clone()).expect("home should be readable");
        assert_eq!(l.path, home.to_string_lossy());
        assert!(l.dirs.len() > 0, "home 下应有文件夹");
        assert!(l.shortcuts.iter().any(|s| s.name == "下载"), "应能识别下载目录");
        let first = l.dirs.first().unwrap();
        assert!(first.path.ends_with(&first.name));
    }

    #[test]
    fn browse_drive_root_has_no_parent() {
        #[cfg(target_os = "windows")]
        assert!(browse_dir(std::path::PathBuf::from("C:\\")).unwrap().parent.is_none());
        #[cfg(not(target_os = "windows"))]
        assert!(browse_dir(std::path::PathBuf::from("/")).unwrap().parent.is_none());
    }
}

/* ============================ 断点续传回归测试 ============================ */
#[cfg(test)]
mod resume_tests {
    use super::*;
    use std::io::{Read as IoRead, Write as IoWrite};
    use std::net::TcpListener;
    use std::sync::atomic::AtomicU64;

    /// 极简 Range 服务器：每 16KB 睡 3ms，方便中途暂停
    fn serve_stream(mut s: std::net::TcpStream, data: Arc<Vec<u8>>, sent: Arc<AtomicU64>) {
        let mut head = Vec::new();
        let mut b = [0u8; 1];
        while matches!(s.read(&mut b), Ok(1)) {
            head.push(b[0]);
            if head.ends_with(b"\r\n\r\n") {
                break;
            }
        }
        let text = String::from_utf8_lossy(&head);
        let mut from = 0usize;
        let mut to = data.len().saturating_sub(1);
        for line in text.lines() {
            if let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                let mut it = v.split('-');
                from = it.next().unwrap_or("0").trim().parse().unwrap_or(0);
                to = it.next().unwrap_or("").trim().parse().unwrap_or(to);
            }
        }
        to = to.min(data.len().saturating_sub(1));
        if from > to {
            let _ = s.write_all(b"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\n\r\n");
            return;
        }
        let len = to - from + 1;
        let hdr = format!(
            "HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            from, to, data.len(), len
        );
        let _ = s.write_all(hdr.as_bytes());
        let mut pos = from;
        while pos <= to {
            let n = (to - pos + 1).min(16 * 1024);
            if s.write_all(&data[pos..pos + n]).is_err() {
                return;
            }
            sent.fetch_add(n as u64, Ordering::SeqCst);
            pos += n;
            std::thread::sleep(Duration::from_millis(3));
        }
    }

    fn test_engine(dir: &Path, task: Task) -> Arc<Engine> {
        Arc::new(Engine {
            port: 0,
            secret: "test".into(),
            client: reqwest::Client::builder().timeout(Duration::from_secs(10)).build().unwrap(),
            tasks: Mutex::new(vec![task]),
            sniff: Mutex::new(Vec::new()),
            settings: Mutex::new(Settings {
                dir: dir.to_string_lossy().to_string(),
                concurrency: 2,
                threads: 2,
                ..Settings::default()
            }),
            aria: Mutex::new(None),
            ytdlp_pids: Mutex::new(HashMap::new()),
            ytdlp_tries: Mutex::new(HashMap::new()),
            alive: AtomicBool::new(false),
            bin_dir: dir.to_path_buf(),
            data_dir: dir.to_path_buf(),
            ctls: Mutex::new(HashMap::new()),
            permits: Mutex::new(Arc::new(tokio::sync::Semaphore::new(2))),
            limiter: Arc::new(Limiter::new()),
            last_save: Mutex::new(None),
            pending_links: Mutex::new(Vec::new()),
            drag_origin: Mutex::new(None),
        })
    }

    #[test]
    fn pause_then_resume_keeps_progress() {
        let dir = std::env::temp_dir().join(format!("fs-resume-{}", rand_id("t")));
        fs::create_dir_all(&dir).expect("create resume test directory");
        let size = 8 * 1024 * 1024usize;
        let mut buf = vec![0u8; size];
        for (i, x) in buf.iter_mut().enumerate() {
            *x = (i % 251) as u8;
        }
        let data = Arc::new(buf);

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let sent = Arc::new(AtomicU64::new(0));
        {
            let d = data.clone();
            let s = sent.clone();
            std::thread::spawn(move || {
                for st in listener.incoming().flatten() {
                    let d2 = d.clone();
                    let s2 = s.clone();
                    std::thread::spawn(move || serve_stream(st, d2, s2));
                }
            });
        }

        let segs = vec![
            Segment { idx: 0, start: 0, end: size as u64 / 2 - 1, gid: String::new(), done: 0, total: size as u64 / 2, speed: 0, status: "waiting".into() },
            Segment { idx: 1, start: size as u64 / 2, end: size as u64 - 1, gid: String::new(), done: 0, total: size as u64 / 2, speed: 0, status: "waiting".into() },
        ];
        let task = Task {
            id: "t-resume".into(),
            name: "out.bin".into(),
            url: format!("http://127.0.0.1:{}/file.bin", port),
            kind: "doc".into(),
            fmt: "bin".into(),
            status: "waiting".into(),
            total: size as u64,
            done: 0,
            speed: 0,
            dir: dir.to_string_lossy().to_string(),
            error: None,
            res: None,
            thumb: None,
            segments: segs,
            threads: 2,
            web_segments: Vec::new(),
            total_estimated: false,
            current_media_file: None,
            output_file: None,
            http_output_name: None,
            connection_limit: None,
            label_video_output: false,
            youtube_fragments: false,
            source: "fast".into(),
            gid: None,
            sel: None,
            added_at: now(),
            decode_key: None,
        };
        let engine = test_engine(&dir, task);

        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        let ctl = ctl_of(&engine, "t-resume");
        rt.block_on(async {
            ctl.paused.store(false, Ordering::SeqCst);
            ctl.running.store(true, Ordering::SeqCst);
            let h = tokio::spawn(run_task(engine.clone(), "t-resume".into(), ctl.clone()));
            tokio::time::timeout(Duration::from_secs(5), async {
                while engine.tasks.lock().unwrap()[0].done < 256 * 1024 {
                    assert!(!h.is_finished(), "download stopped before reaching the pause point");
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await.expect("download did not reach the pause point");
            ctl.paused.store(true, Ordering::SeqCst);
            tokio::time::timeout(Duration::from_secs(5), async {
                while engine.tasks.lock().unwrap()[0].segments.iter().any(|part| part.status == "active") {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await.expect("download did not pause");

            let done1 = engine.tasks.lock().unwrap()[0].done;
            assert!(done1 > 0, "暂停时应有进度，实际 {done1}");
            assert!(done1 < size as u64, "暂停时不应已完成");

            // 继续：必须从 done 偏移续传，而不是从 0 重来
            ctl.paused.store(false, Ordering::SeqCst);
            tokio::time::timeout(Duration::from_secs(15), h).await
                .expect("resumed download did not finish").unwrap();
        });

        let out = fs::read(dir.join("out.bin")).unwrap();
        assert_eq!(out.len(), size);
        assert!(out == *data, "续传后文件内容必须与服务端一致");
        let served = sent.load(Ordering::SeqCst);
        assert!(
            served <= size as u64 + 512 * 1024,
            "续传应只补缺失部分，实际传输 {served} 字节 / 文件 {} 字节",
            size
        );
        let _ = fs::remove_dir_all(&dir);
    }
}


















