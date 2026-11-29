// 始终使用 Windows GUI 子系统：debug 构建双击启动时也不弹控制台窗口
#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() {
    fastsave_desktop_lib::run()
}
