//! 平台适配层：把 macOS / Windows / Linux 上不一致的系统调用收敛到这里，
//! 其余业务代码只依赖本模块导出的函数，保证源码在三端都能编译。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Windows 上启动任何控制台类外部程序（cmd / powershell / aria2c / ffmpeg / taskkill / reg）
/// 必须带 CREATE_NO_WINDOW，否则每调用一次就闪一个黑色控制台窗口。
#[cfg(target_os = "windows")]
pub fn hide_console(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000)
}

/// 非 Windows 平台不需要额外处理，保留同名函数让上层的链式调用无需 cfg 分支。
#[cfg(not(target_os = "windows"))]
pub fn hide_console(cmd: &mut Command) -> &mut Command {
    cmd
}

/* ============================ 打开文件 / 目录 ============================ */

pub fn open_path(p: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(p).status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = hide_console(Command::new("cmd").args(["/C", "start", "", p])).status();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(p).status();
    }
}

/// 在文件管理器里定位到某个文件（Windows 用 /select，macOS 用 open -R）
pub fn reveal_in_folder(p: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    Command::new("open").arg("-R").arg(p).spawn()?;
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Explorer expects the quotes around the path, after /select,.
        Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", p.display()))
            .spawn()?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(parent) = p.parent() {
        open_folder(parent)?;
    }
    Ok(())
}

pub fn open_folder(p: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    Command::new("explorer.exe").arg(p).spawn()?;
    #[cfg(target_os = "macos")]
    Command::new("open").arg(p).spawn()?;
    #[cfg(all(unix, not(target_os = "macos")))]
    Command::new("xdg-open").arg(p).spawn()?;
    Ok(())
}

/* ============================ 选择目录 ============================ */

pub fn pick_dir(default_dir: &str) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let safe = default_dir.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!(
            "POSIX path of (choose folder with prompt \"选择保存位置\" default location (POSIX file \"{}\"))",
            safe
        );
        let out = Command::new("osascript").arg("-e").arg(&script).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err("已取消".into());
        }
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() {
            return Err("已取消".into());
        }
        return Ok(p);
    }
    #[cfg(target_os = "windows")]
    {
        let safe = default_dir.replace('\'', "''");
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms | Out-Null; \
             $f = New-Object System.Windows.Forms.FolderBrowserDialog; \
             $f.Description = '选择保存位置'; \
             if (Test-Path -LiteralPath '{safe}') {{ $f.SelectedPath = '{safe}' }}; \
             if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($f.SelectedPath) }}"
        );
        let out = hide_console(Command::new("powershell").args(["-NoProfile", "-STA", "-Command", &script]))
            .output()
            .map_err(|e| e.to_string())?;
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() {
            return Err("已取消".into());
        }
        return Ok(p);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let out = Command::new("zenity")
            .args(["--file-selection", "--directory", "--title=选择保存位置", &format!("--filename={}/", default_dir)])
            .output()
            .map_err(|e| e.to_string())?;
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() {
            return Err("已取消".into());
        }
        return Ok(p);
    }
    #[allow(unreachable_code)]
    Err("当前系统不支持目录选择".into())
}

/* ============================ 剪贴板 ============================ */

pub fn clipboard_text() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("pbpaste").output().map_err(|e| e.to_string())?;
        return Ok(String::from_utf8_lossy(&out.stdout).trim().to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let out = hide_console(Command::new("powershell").args(["-NoProfile", "-Command", "Get-Clipboard -Raw"]))
            .output()
            .map_err(|e| e.to_string())?;
        return Ok(String::from_utf8_lossy(&out.stdout).trim().to_string());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let out = Command::new("xclip")
            .args(["-selection", "clipboard", "-o"])
            .output()
            .map_err(|e| e.to_string())?;
        return Ok(String::from_utf8_lossy(&out.stdout).trim().to_string());
    }
    #[allow(unreachable_code)]
    Err("当前系统不支持剪贴板读取".into())
}

pub fn write_clipboard(text: &str) -> Result<(), String> {
    use std::io::Write;
    #[cfg(target_os = "macos")]
    {
        let mut child = Command::new("pbcopy").stdin(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        let _ = child.wait();
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-Command", "$input | Set-Clipboard"]).stdin(Stdio::piped());
        hide_console(&mut c);
        let mut child = c.spawn().map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        let _ = child.wait();
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut child = Command::new("xclip")
            .args(["-selection", "clipboard"])
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        let _ = child.wait();
        return Ok(());
    }
    #[allow(unreachable_code)]
    Err("当前系统不支持剪贴板写入".into())
}

/* ============================ 磁盘容量 ============================ */

pub fn disk_usage(p: &Path) -> (u64, u64) {
    #[cfg(target_os = "macos")]
    {
        return disk_usage_mac(p);
    }
    #[cfg(target_os = "windows")]
    {
        return disk_usage_win(p);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        return disk_usage_unix(p);
    }
    #[allow(unreachable_code)]
    (0, 0)
}

#[cfg(target_os = "macos")]
fn disk_usage_mac(p: &Path) -> (u64, u64) {
    // 用 df 取整卷容量：APFS 的 statvfs 在空间吃紧时会把 bavail 报成极小值
    if let Ok(out) = Command::new("df").arg("-k").arg(p).output() {
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(line) = text.lines().last() {
            let f: Vec<&str> = line.split_whitespace().collect();
            if f.len() >= 4 {
                if let (Ok(total), Ok(avail)) = (f[1].parse::<u64>(), f[3].parse::<u64>()) {
                    return (total * 1024, avail * 1024);
                }
            }
        }
    }
    unsafe {
        let mut st: libc::statvfs = std::mem::zeroed();
        let c = std::ffi::CString::new(p.to_string_lossy().as_bytes()).unwrap_or_default();
        if libc::statvfs(c.as_ptr(), &mut st) == 0 {
            let bs = st.f_frsize as u64;
            return (bs * st.f_blocks as u64, bs * st.f_bavail as u64);
        }
    }
    (0, 0)
}

#[cfg(target_os = "windows")]
pub fn round_corners(hwnd: isize) {
    // 无边框窗口默认是直角，Windows 11 下让 DWM 按系统风格裁圆角；Win10 上该属性无效，直接忽略。
    // DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const i32, size: u32) -> i32;
    }
    let pref: i32 = 2;
    unsafe {
        let _ = DwmSetWindowAttribute(hwnd, 33, &pref, std::mem::size_of::<i32>() as u32);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn round_corners(_hwnd: isize) {}

#[cfg(target_os = "windows")]
fn disk_usage_win(p: &Path) -> (u64, u64) {
    // 每秒刷新都会调用一次：绝不能再起 powershell（那是每秒一个黑框的真正来源），
    // 直接走 Win32 GetDiskFreeSpaceExW，零进程、零窗口。
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            dir: *const u16,
            free_to_caller: *mut u64,
            total: *mut u64,
            total_free: *mut u64,
        ) -> i32;
    }
    let root = format!("{}\\", drive_root(p));
    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    if ok != 0 && total > 0 {
        (total, free)
    } else {
        (0, 0)
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn disk_usage_unix(p: &Path) -> (u64, u64) {
    if let Ok(out) = Command::new("df").arg("-k").arg(p).output() {
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some(line) = text.lines().last() {
            let f: Vec<&str> = line.split_whitespace().collect();
            if f.len() >= 4 {
                if let (Ok(total), Ok(avail)) = (f[1].parse::<u64>(), f[3].parse::<u64>()) {
                    return (total * 1024, avail * 1024);
                }
            }
        }
    }
    (0, 0)
}

#[cfg(target_os = "windows")]
fn drive_root(p: &Path) -> String {
    let s = p.to_string_lossy();
    if s.len() >= 2 && s.as_bytes()[1] == b':' {
        s[..2].to_string()
    } else {
        "C:".into()
    }
}

/* ============================ 进程控制 ============================ */

pub fn kill_download_process(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = hide_console(Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"])).status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        // yt-dlp 拥有独立进程组，退出时同时结束它启动的转码进程。
        let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).status();
    }
}

/// 启动 aria2 之前清掉上次异常退出留下的孤儿进程
pub fn kill_aria_orphans(exe: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("pkill").arg("-f").arg(format!("{} --enable-rpc", exe.display())).status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = hide_console(Command::new("taskkill").args(["/F", "/IM", "aria2c.exe"])).status();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("pkill").arg("-f").arg(format!("{} --enable-rpc", exe.display())).status();
    }
}

/* ============================ 外部工具路径 ============================ */

pub fn tool_exe(name: &str) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) && !name.ends_with(".exe") { format!("{name}.exe") } else { name.to_string() };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            let p = dir.join(&exe_name);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

pub fn ffmpeg_exe() -> Option<PathBuf> {
    if let Some(p) = tool_exe("ffmpeg") {
        return Some(p);
    }
    #[cfg(target_os = "macos")]
    {
        for c in ["/opt/anaconda3/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"] {
            let p = PathBuf::from(c);
            if p.exists() {
                return Some(p);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        for c in ["C:/ffmpeg/bin/ffmpeg.exe", "C:/Program Files/ffmpeg/bin/ffmpeg.exe"] {
            let p = PathBuf::from(c);
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

pub fn ffprobe_exe() -> Option<PathBuf> {
    if let Some(p) = tool_exe("ffprobe") {
        return Some(p);
    }
    ffmpeg_exe().and_then(|ff| {
        let p = ff.with_file_name(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" });
        if p.exists() { Some(p) } else { None }
    })
}
