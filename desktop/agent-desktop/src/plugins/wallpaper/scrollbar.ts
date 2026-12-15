/**
 * 跨平台统一滚动条样式生成（供壁纸主题的 chrome / settings 样式表复用）。
 *
 * 壁纸插件作为独立 drop-in（~/.waw/tui/plugins/wallpaper.plugin.mjs）分发，
 * 自带完整滚动条样式后无需重编 Tauri 二进制即可覆盖全部滚动容器。
 *
 * 外层选择器使用 `:where(...)` 将特异度压到最低（0,0,1），保证不会覆写应用内
 * 刻意隐藏滚动条的容器（.log / .ask textarea / .parallel-rail / .focus-log /
 * .wp-gallery 等）。
 */
export function scrollbarCss(scope: string, fallbackInk: string): string {
  const ink = `var(--scrollbar-ink, var(--ink, ${fallbackInk}))`
  return `
${scope}::-webkit-scrollbar {
  width: var(--scrollbar-size, 8px);
  height: var(--scrollbar-size, 8px);
}

${scope}::-webkit-scrollbar-track {
  background: var(--scrollbar-track, transparent);
}

${scope}::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}

${scope}::-webkit-scrollbar-corner {
  background: transparent;
}

${scope}::-webkit-scrollbar-thumb {
  min-width: 28px;
  min-height: 28px;
  border: 2px solid transparent;
  border-radius: var(--scrollbar-radius, 999px);
  background-clip: content-box;
  background-color: var(--scrollbar-thumb, color-mix(in srgb, ${ink} 16%, transparent));
}

${scope}:hover::-webkit-scrollbar-thumb {
  background-color: var(--scrollbar-thumb-reveal, color-mix(in srgb, ${ink} 28%, transparent));
}

${scope}::-webkit-scrollbar-thumb:hover {
  background-color: var(--scrollbar-thumb-hover, color-mix(in srgb, ${ink} 42%, transparent));
}

${scope}::-webkit-scrollbar-thumb:active {
  background-color: var(--scrollbar-thumb-active, color-mix(in srgb, ${ink} 58%, transparent));
}

@supports not selector(::-webkit-scrollbar) {
  ${scope} {
    scrollbar-width: thin;
    scrollbar-color: var(--scrollbar-thumb, color-mix(in srgb, ${ink} 24%, transparent))
      var(--scrollbar-track, transparent);
  }
}
`
}
