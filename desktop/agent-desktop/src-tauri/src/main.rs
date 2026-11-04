// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
  // Wayland + a global GTK_IM_MODULE=fcitx5 forces fcitx's client-side popup.
  // GTK3 cannot move a visible xdg_popup, so fcitx hides and shows it on every
  // candidate update — the window blinks. Drop the module before GTK starts so
  // this process uses im-wayland / text-input-v3 and the compositor places it.
  #[cfg(target_os = "linux")]
  {
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
      // Safety: this is the first thing main does, before GTK or any other thread.
      unsafe {
        std::env::remove_var("GTK_IM_MODULE");
      }
    }
    // WebKitGTK's DMABUF renderer can wedge or abort the Wayland connection
    // ("Error 71"). `~/.config/waw/desktop.json` decides whether to take the
    // faster path; a launch that dies before its webview comes up flips that
    // preference off on the next start, so the app cannot crash-loop. This
    // must run before the webview creates its surface.
    agent_desktop_lib::prefs::apply_graphics_env();
  }
  agent_desktop_lib::run();
}
