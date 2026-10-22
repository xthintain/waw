mod fs_browse;
mod ssh_discover;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![
      fs_browse::fs_home_dir,
      fs_browse::fs_list_dir,
      ssh_discover::ssh_discover
    ])
    .setup(|app| {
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
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
