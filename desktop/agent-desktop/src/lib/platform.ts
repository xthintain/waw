/**
 * Which OS the webview is running on.
 *
 * The shell boots one of two webviews — WebKitGTK on Linux, WebView2 on
 * Windows — and a few preferences exist on only one of them (the DMABUF
 * renderer is a WebKitGTK feature; WebView2 has no equivalent switch). Rust
 * picks its own half with `cfg`; the frontend has no `cfg`, so the user agent
 * is the one signal it has before the first IPC round trip. WebView2 always
 * reports `Windows NT`; WebKitGTK reports the Linux kernel name.
 *
 * This is a guess about the *host*, not a capability probe: where the shell
 * also reports a `supported` flag (as `desktop_graphics_prefs` does), that flag
 * stays authoritative and this only avoids a visible flash of the wrong row.
 */

export function looksLikeWindows(userAgent: string): boolean {
  return /Windows NT/i.test(userAgent)
}
