/** True only inside the Tauri WebView — not when opening Vite in a browser. */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}
