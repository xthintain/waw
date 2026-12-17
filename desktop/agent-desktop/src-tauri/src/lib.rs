mod browser;
#[cfg(target_os = "linux")]
mod browser_linux;
mod fs_browse;
mod host_locate;
mod platform;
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
    // The restarted process starts a host of its own; leaving this one running
    // would make it adopt (and later kill) a host it did not spawn. `begin_quit`
    // also stops the watchdog from respawning one while this process is on its
    // way out (the flag is per process, and the replacement gets a fresh one).
    tui_host::begin_quit();
    tui_host::stop(&app);
    app.restart()
}

/** The port the webview should use; `desktop.json` may move it off 5191. */
#[tauri::command]
fn tui_host_port() -> u16 {
    tui_host::port()
}

#[derive(serde::Serialize)]
struct TuiHostAuth {
    port: u16,
    token: String,
}

/**
 * The port and per-process host token (SEC-031). Only the trusted main webview
 * can reach this, through the `allow-tui-host` ACL permission.
 */
#[tauri::command]
fn tui_host_auth() -> TuiHostAuth {
    TuiHostAuth {
        port: tui_host::port(),
        token: tui_host::host_token().to_owned(),
    }
}

/**
 * Stop and start the host after the frontend's health probe keeps failing.
 * Returns immediately: the caller keeps polling rather than blocking IPC for
 * however long the host takes to answer.
 */
#[tauri::command]
fn restart_tui_host(app: tauri::AppHandle) -> bool {
    tui_host::restart(&app);
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Must be registered first: a second launch forwards its argv to the
        // running instance and exits, so it cannot create a second tray icon.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // `get_window`, not `get_webview_window`: once the browser child is
            // added, the main window has more than one webview and no longer counts
            // as a webview window.
            if let Some(window) = tauri::Manager::get_window(app, "main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            // The host may have died while the window was hidden; a second launch is
            // a good moment to notice, and `ensure_running` is cheap when it already
            // answers.
            let handle = app.clone();
            std::thread::spawn(move || tui_host::ensure_running(&handle));
        }))
        .manage(tui_host::TuiHostState::default())
        .manage(browser::BrowserState::default())
        .invoke_handler(tauri::generate_handler![
            fs_browse::fs_home_dir,
            fs_browse::fs_list_dir,
            ssh_discover::ssh_discover,
            desktop_graphics_prefs,
            set_webkit_dmabuf,
            restart_app,
            tui_host_port,
            tui_host_auth,
            restart_tui_host,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_info,
            browser::browser_navigate,
            browser::browser_action,
            browser::browser_show,
            browser::browser_hide,
            browser::browser_close,
            browser::browser_devtools
        ])
        .setup(|app| {
            // Start the host off the UI thread. Waiting up to 12s here kept the
            // window invisible on a cold tsx boot; the webview now paints, probes
            // `/health`, and retries while `ensure_running` works in the background.
            let handle = app.handle().clone();
            std::thread::spawn(move || tui_host::ensure_running(&handle));
            // The shell owns the process: if the host dies while the window stays
            // open (a crash, a failed restart) it brings one back on its own instead
            // of leaving the UI to ask for it through the webview.
            tui_host::watch_host(app.handle().clone());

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
            if let Some(window) = tauri::Manager::get_window(app, "main") {
                // wry turns preedit off so the old fcitx GTK module can anchor its popup.
                // That keeps the composing string out of the textarea (placeholder stays)
                // and resizes the popup on every key. WebKitGTK 2.50+ positions inline
                // preedit correctly; turn it back on.
                #[cfg(target_os = "linux")]
                {
                    use webkit2gtk::{InputMethodContextExt, WebViewExt};
                    if let Some(webview) = tauri::Manager::get_webview(app, "main") {
                        let _ = webview.with_webview(|webview| {
                            if let Some(ctx) = webview.inner().input_method_context() {
                                ctx.set_enable_preedit(true);
                            }
                        });
                    }
                }
                browser::setup_main_window(app.handle());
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
                    let show =
                        MenuItem::with_id(app, "show", "显示 / 隐藏窗口", true, None::<&str>)?;
                    let new_session =
                        MenuItem::with_id(app, "new-session", "新建对话", true, None::<&str>)?;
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
                            if let Some(window) = app.get_window("main") {
                                if window.is_visible().unwrap_or(false) {
                                    let _ = window.hide();
                                } else {
                                    let _ = window.show();
                                    let _ = window.set_focus();
                                }
                            }
                        }
                        "new-session" => {
                            if let Some(window) = app.get_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                            let _ = app.emit("tray:new-session", ());
                        }
                        "settings" => {
                            if let Some(window) = app.get_window("main") {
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
                            if let Some(window) = handle.get_window("main") {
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
            tui_host::begin_quit();
            tui_host::stop(handle);
        }
    });
}

#[cfg(test)]
mod acl_tests {
    use std::collections::BTreeSet;
    use std::path::PathBuf;

    fn manifest_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    }

    fn handler_commands() -> BTreeSet<String> {
        let source = std::fs::read_to_string(manifest_dir().join("src/lib.rs")).unwrap();
        let start = source.find("generate_handler![").expect("generate_handler");
        let rest = &source[start + "generate_handler![".len()..];
        let end = rest.find("])").expect("generate_handler end");
        let mut out = BTreeSet::new();
        for raw in rest[..end].split(',') {
            let line = raw.split("//").next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let name = line.rsplit("::").next().unwrap_or(line).trim();
            if !name.is_empty() {
                out.insert(name.to_owned());
            }
        }
        out
    }

    fn permission_ids_and_commands() -> (BTreeSet<String>, BTreeSet<String>) {
        let dir = manifest_dir().join("permissions");
        let mut ids = BTreeSet::new();
        let mut commands = BTreeSet::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("toml") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("identifier") {
                    if let Some(value) = rest.split('"').nth(1) {
                        ids.insert(value.to_owned());
                    }
                }
            }
            // commands.allow = [ "a", "b" ] possibly spanning lines.
            if let Some(idx) = text.find("commands.allow") {
                let rest = &text[idx..];
                let open = rest.find('[').unwrap_or(rest.len());
                let close = rest[open..]
                    .find(']')
                    .map(|i| open + i)
                    .unwrap_or(rest.len());
                for piece in rest[open..close].split('"') {
                    let trimmed = piece
                        .trim()
                        .trim_matches(|c: char| c == ',' || c.is_whitespace());
                    if !trimmed.is_empty() && !trimmed.contains('=') {
                        commands.insert(trimmed.to_owned());
                    }
                }
            }
        }
        (ids, commands)
    }

    fn capability_permissions() -> BTreeSet<String> {
        let raw =
            std::fs::read_to_string(manifest_dir().join("capabilities/default.json")).unwrap();
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        value["permissions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    }

    #[test]
    fn every_invoke_handler_command_has_a_permission_in_default_capability() {
        let (ids, allowed_commands) = permission_ids_and_commands();
        let capability = capability_permissions();
        let missing: Vec<String> = handler_commands()
            .into_iter()
            .filter(|cmd| !allowed_commands.contains(cmd))
            .collect();
        assert!(
            missing.is_empty(),
            "commands registered in invoke_handler but missing from permissions/*.toml: {missing:?}"
        );
        // Every permission file is also granted by the default capability so a
        // command cannot be listed in a toml that the main webview never receives.
        for id in &ids {
            assert!(
                capability.contains(id),
                "permission {id} is not referenced by capabilities/default.json"
            );
        }
        for required in ["tui_host_port", "tui_host_auth", "restart_tui_host"] {
            assert!(
                allowed_commands.contains(required),
                "tui-host command {required} is not covered by any permission"
            );
            assert!(capability.contains("allow-tui-host"));
        }
    }
}
