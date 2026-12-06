//! Linux (GTK3 / WebKitGTK) placement and native controls for the embedded
//! browser child webview.
//!
//! Why this module exists:
//! Tauri's `Window::add_child` on Linux packs child webviews into the window's
//! vertical `default_vbox` (`GtkBox`). Wry only implements `set_bounds` for
//! `GtkFixed` parents, so without reparenting the child splits the window in
//! half vertically and ignores every `browser_bounds` update.
//!
//! Instead, we wrap the main shell webview inside a `gtk::Overlay` (once, on
//! startup) and move the `waw-browser` child webview into that overlay as an
//! overlay child positioned via `connect_get_child_position`. This works
//! identically on Wayland and X11, never inflates the window's minimum size,
//! and keeps pointer/keyboard events strictly inside the browser's viewport
//! rectangle while letting the main shell receive everything outside it.

use std::sync::{mpsc, Arc, Mutex};

use gtk::prelude::*;
use webkit2gtk::{InputMethodContextExt, WebViewExt};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OverlayBounds {
  pub x: f64,
  pub y: f64,
  pub width: f64,
  pub height: f64,
}

impl Default for OverlayBounds {
  fn default() -> Self {
    Self {
      x: 0.0,
      y: 0.0,
      width: 1.0,
      height: 1.0,
    }
  }
}

/// Convert CSS logical viewport bounds into a clamped GTK logical rectangle.
/// Keeps coordinates non-negative and inside the overlay's allocation when one
/// is already known so GTK never warns or overflows on rapid window shrinks.
pub fn clamp_rect(
  bounds: OverlayBounds,
  container_width: i32,
  container_height: i32,
) -> (i32, i32, i32, i32) {
  let raw_x = if bounds.x.is_finite() {
    bounds.x.round() as i32
  } else {
    0
  };
  let raw_y = if bounds.y.is_finite() {
    bounds.y.round() as i32
  } else {
    0
  };
  let raw_w = if bounds.width.is_finite() {
    bounds.width.round() as i32
  } else {
    1
  };
  let raw_h = if bounds.height.is_finite() {
    bounds.height.round() as i32
  } else {
    1
  };

  let mut x = raw_x.max(0);
  let mut y = raw_y.max(0);
  let mut w = raw_w.max(1);
  let mut h = raw_h.max(1);

  if container_width > 0 {
    x = x.min((container_width - 1).max(0));
    w = w.min((container_width - x).max(1));
  }
  if container_height > 0 {
    y = y.min((container_height - 1).max(0));
    h = h.min((container_height - y).max(1));
  }
  (x, y, w, h)
}

fn ensure_overlay_in_vbox(
  vbox: &gtk::Box,
  bounds: Arc<Mutex<OverlayBounds>>,
  skip_widget: Option<&gtk::Widget>,
) -> gtk::Overlay {
  for child in vbox.children() {
    if let Ok(existing) = child.downcast::<gtk::Overlay>() {
      return existing;
    }
  }

  let overlay = gtk::Overlay::new();
  let bounds_for_signal = bounds.clone();
  overlay.connect_get_child_position(move |overlay, _child| {
    let b = bounds_for_signal.lock().ok().map(|guard| *guard)?;
    let (x, y, w, h) = clamp_rect(b, overlay.allocated_width(), overlay.allocated_height());
    Some(gtk::gdk::Rectangle::new(x, y, w, h))
  });

  // Move the existing main shell widget (every child other than the newly
  // created browser child) into the overlay as its base child.
  for child in vbox.children() {
    if let Some(skip) = skip_widget {
      if &child == skip {
        continue;
      }
    }
    vbox.remove(&child);
    overlay.add(&child);
    child.show();
    break;
  }

  vbox.pack_start(&overlay, true, true, 0);
  overlay.show();
  overlay
}

/// Wrap the main shell webview in a `gtk::Overlay` at startup so later browser
/// creation never needs to reparent the already-visible main shell.
pub fn install_overlay(main_webview: &tauri::Webview, bounds: Arc<Mutex<OverlayBounds>>) {
  let _ = main_webview.with_webview(move |platform_wv| {
    let main_wv = platform_wv.inner();
    let Some(parent) = main_wv.parent() else {
      return;
    };
    if parent.is::<gtk::Overlay>() {
      return;
    }
    if let Ok(vbox) = parent.downcast::<gtk::Box>() {
      let _ = ensure_overlay_in_vbox(&vbox, bounds, None);
    }
  });
}

/// Move a freshly created child webview out of `default_vbox` and into the
/// window's `gtk::Overlay`, enabling inline IME preedit and applying the
/// initial viewport rectangle. Must be called off the GTK main thread (e.g.
/// from `spawn_blocking` inside `browser_open`).
pub fn attach_child(
  webview: &tauri::Webview,
  bounds_store: &Arc<Mutex<OverlayBounds>>,
  initial: OverlayBounds,
) -> Result<(), String> {
  if let Ok(mut guard) = bounds_store.lock() {
    *guard = initial;
  }
  let bounds = bounds_store.clone();
  let (tx, rx) = mpsc::channel::<Result<(), String>>();
  webview
    .with_webview(move |platform_wv| {
      let child = platform_wv.inner();
      // Match the main webview's fcitx/ibus inline preedit fix on WebKitGTK.
      if let Some(ctx) = child.input_method_context() {
        ctx.set_enable_preedit(true);
      }

      let child_widget: gtk::Widget = child.clone().upcast();
      let result = match child.parent() {
        Some(parent) if parent.is::<gtk::Overlay>() => {
          if let Ok(overlay) = parent.downcast::<gtk::Overlay>() {
            overlay.queue_resize();
          }
          Ok(())
        }
        Some(parent) => match parent.downcast::<gtk::Box>() {
          Ok(vbox) => {
            let overlay = ensure_overlay_in_vbox(&vbox, bounds, Some(&child_widget));
            vbox.remove(&child);
            child.set_halign(gtk::Align::Fill);
            child.set_valign(gtk::Align::Fill);
            overlay.add_overlay(&child);
            child.show();
            overlay.queue_resize();
            Ok(())
          }
          Err(_) => Err("无法将 Linux 浏览器视图挂载到窗口叠层".to_string()),
        },
        None => Err("Linux 浏览器视图缺少父容器".to_string()),
      };
      let _ = tx.send(result);
    })
    .map_err(|err| err.to_string())?;

  rx.recv()
    .map_err(|_| "等待 Linux 浏览器视图挂载失败".to_string())?
}

/// Update the child webview's viewport bounds inside the `gtk::Overlay`.
/// Non-blocking: safe to call from synchronous Tauri commands on the main thread.
pub fn set_bounds(
  webview: &tauri::Webview,
  bounds_store: &Arc<Mutex<OverlayBounds>>,
  next: OverlayBounds,
) -> Result<(), String> {
  if let Ok(mut guard) = bounds_store.lock() {
    *guard = next;
  }
  webview
    .with_webview(move |platform_wv| {
      let child = platform_wv.inner();
      if let Some(overlay) = child
        .parent()
        .and_then(|parent| parent.downcast::<gtk::Overlay>().ok())
      {
        overlay.queue_resize();
      }
    })
    .map_err(|err| err.to_string())
}

/// Show or hide the child webview inside the `gtk::Overlay`.
pub fn set_visible(webview: &tauri::Webview, visible: bool) -> Result<(), String> {
  webview
    .with_webview(move |platform_wv| {
      let child = platform_wv.inner();
      if visible {
        child.show();
        if let Some(overlay) = child
          .parent()
          .and_then(|parent| parent.downcast::<gtk::Overlay>().ok())
        {
          overlay.queue_resize();
        }
      } else {
        child.hide();
      }
    })
    .map_err(|err| err.to_string())
}

/// Perform navigation actions via native WebKitGTK methods instead of JS eval
/// so back/forward/stop work even on failed or stalled pages.
pub fn native_action(webview: &tauri::Webview, action: &str) -> Result<(), String> {
  let action = action.to_string();
  match action.as_str() {
    "back" | "forward" | "stop" | "reload" => {}
    other => return Err(format!("未知的浏览器动作：{other}")),
  }
  webview
    .with_webview(move |platform_wv| {
      let wv = platform_wv.inner();
      match action.as_str() {
        "back" => wv.go_back(),
        "forward" => wv.go_forward(),
        "stop" => wv.stop_loading(),
        "reload" => wv.reload(),
        _ => {}
      }
    })
    .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn clamp_rect_rounds_and_clamps_to_overlay_allocation() {
    let rect = clamp_rect(
      OverlayBounds {
        x: 799.6,
        y: 44.4,
        width: 520.2,
        height: 760.0,
      },
      1280,
      800,
    );
    // x=800, y=44; remaining width=480 (520 clamped), remaining height=756 (760 clamped).
    assert_eq!(rect, (800, 44, 480, 756));
  }

  #[test]
  fn clamp_rect_handles_negative_and_non_finite_values() {
    let rect = clamp_rect(
      OverlayBounds {
        x: -20.0,
        y: f64::NAN,
        width: 0.0,
        height: -5.0,
      },
      1000,
      700,
    );
    assert_eq!(rect, (0, 0, 1, 1));
  }

  #[test]
  fn clamp_rect_without_known_container_size_keeps_positive_dimensions() {
    let rect = clamp_rect(
      OverlayBounds {
        x: 320.0,
        y: 50.0,
        width: 640.0,
        height: 480.0,
      },
      0,
      0,
    );
    assert_eq!(rect, (320, 50, 640, 480));
  }
}
