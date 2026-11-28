//! 平台适配层：把 macOS / Windows / Linux 上不一致的系统调用收敛到这里，
//! 其余业务代码只依赖本模块导出的函数，保证源码在三端都能编译。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/* ============================ 打开文件 / 目录 ============================ */

pub fn open_path(p: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(p).status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd").args(["/C", "start", "", p]).status();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(p).status();
    }
}

/// 在文件管理器里定位到某个文件（Windows 用 /select，macOS 用 open -R）
pub fn reveal_in_folder(p: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg("-R").arg(p).status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer").arg(format!("/select,{}", p.display())).status();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(parent) = p.parent() {
            open_path(&parent.to_string_lossy());
        }
    }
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
        let out = Command::new("powershell")
            .args(["-NoProfile", "-STA", "-Command", &script])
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
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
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
        let mut child = Command::new("powershell")
            .args(["-NoProfile", "-Command", "$input | Set-Clipboard"])
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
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
fn disk_usage_win(p: &Path) -> (u64, u64) {
    let root = drive_root(p);
    let script = format!(
        "$d = Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='{root}'\"; \
         if ($d) {{ Write-Output (\"{{0}}|{{1}}\" -f $d.Size, $d.FreeSpace) }}"
    );
    if let Ok(out) = Command::new("powershell").args(["-NoProfile", "-Command", &script]).output() {
        let text = String::from_utf8_lossy(&out.stdout);
        let mut it = text.trim().split('|');
        if let (Some(t), Some(f)) = (it.next(), it.next()) {
            if let (Ok(t), Ok(f)) = (t.trim().parse::<u64>(), f.trim().parse::<u64>()) {
                return (t, f);
            }
        }
    }
    (0, 0)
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

pub fn kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/F"]).status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("kill").arg("-9").arg(pid.to_string()).status();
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
        let _ = Command::new("taskkill").args(["/F", "/IM", "aria2c.exe"]).status();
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
