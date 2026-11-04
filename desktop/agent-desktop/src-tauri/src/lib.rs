mod fs_browse;
pub mod prefs;
mod ssh_discover;
mod tui_host;

#[tauri::command]
fn desktop_graphics_prefs() -> prefs::GraphicsPrefs {
  prefs::snapshot()
}

#[tauri::command]
fn set_webkit_dmabuf(enabled: bool) -> Result<prefs::GraphicsPrefs, String> {
  prefs::set_webkit_dmabuf(enabled)
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
  // The graphics preference may have just changed: drop the env var this
  // process set, or the restarted process inherits it and the new choice
  // never takes effect.
  #[cfg(target_os = "linux")]
  prefs::release_graphics_env();
  app.restart()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let app = tauri::Builder::default()
    // Must be registered first: a second launch forwards its argv to the
    // running instance and exits, so it cannot create a second tray icon.
    .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
      if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
      }
    }))
    .plugin(tauri_plugin_dialog::init())
    .manage(tui_host::TuiHostState::default())
    .invoke_handler(tauri::generate_handler![
      fs_browse::fs_home_dir,
      fs_browse::fs_list_dir,
      ssh_discover::ssh_discover,
      desktop_graphics_prefs,
      set_webkit_dmabuf,
      restart_app
    ])
    .setup(|app| {
      // Start the TUI runtime before the window paints: the sidebar hydrates
      // from its meta.sqlite on first mount, so a late host would leave the
      // fixture "示例项目" on screen until the next manual refresh.
      tui_host::ensure_running(app.handle());

      // Once the webview has been up for a while it has proved the graphics
      // path works: mark the launch record confirmed so a later death is not
      // mistaken for the DMABUF startup crash.
      std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(15));
        prefs::confirm_launch();
      });

      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
        // wry turns preedit off so the old fcitx GTK module can anchor its popup.
        // That keeps the composing string out of the textarea (placeholder stays)
        // and resizes the popup on every key. WebKitGTK 2.50+ positions inline
        // preedit correctly; turn it back on.
        #[cfg(target_os = "linux")]
        {
          use webkit2gtk::{InputMethodContextExt, WebViewExt};
          let _ = window.with_webview(|webview| {
            if let Some(ctx) = webview.inner().input_method_context() {
              ctx.set_enable_preedit(true);
            }
          });
        }
        let _ = window.show();
      }

      // Tray: left click focuses the main window, right click opens the menu
      // (waybar / StatusNotifier tray). Linux does not emit click events for a
      // few DEs; the icon and its menu still work through the tray host.
      #[cfg(desktop)]
      {
        use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        use tauri::{Emitter, Manager};

        if let Some(tray) = app.tray_by_id("main") {
          let show = MenuItem::with_id(app, "show", "显示 / 隐藏窗口", true, None::<&str>)?;
          let new_session = MenuItem::with_id(app, "new-session", "新建对话", true, None::<&str>)?;
          let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
          let separator = PredefinedMenuItem::separator(app)?;
          let quit = MenuItem::with_id(app, "quit", "退出 WAW", true, None::<&str>)?;
          let menu = Menu::with_items(
            app,
            &[&show, &new_session, &settings, &separator, &quit],
          )?;
          let _ = tray.set_menu(Some(menu));
          let _ = tray.set_show_menu_on_left_click(false);

          let handle = app.handle().clone();
          tray.on_menu_event(move |app, event| match event.id().as_ref() {
            "show" => {
              if let Some(window) = app.get_webview_window("main") {
                if window.is_visible().unwrap_or(false) {
                  let _ = window.hide();
                } else {
                  let _ = window.show();
                  let _ = window.set_focus();
                }
              }
            }
            "new-session" => {
              if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
              }
              let _ = app.emit("tray:new-session", ());
            }
            "settings" => {
              if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
              }
              let _ = app.emit("tray:settings", ());
            }
            "quit" => app.exit(0),
            _ => {}
          });

          tray.on_tray_icon_event(move |_tray, event| {
            if let TrayIconEvent::Click {
              button: MouseButton::Left,
              button_state: MouseButtonState::Up,
              ..
            } = event
            {
              if let Some(window) = handle.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
              }
            }
          });
        }
      }

      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application");

  app.run(|handle, event| {
    if let tauri::RunEvent::Exit = event {
      // A clean exit means this launch was usable: the next start may take
      // the fast graphics path again.
      prefs::note_clean_exit();
      tui_host::stop(handle);
    }
  });
}
