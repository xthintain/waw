// 壁纸主题：气泡 段的样式表（按界面区域拆出，入口见 ../wallpaper-theme-css.ts）。
import type { WallpaperTheme } from '../wallpaper-theme-shared'

export function bubblesCss(theme: WallpaperTheme): string {
  const { bubbles: b } = theme
  return `
.desk .chat-page .user {
  background: transparent;
  box-shadow: ${b.userShadow};
  border-radius: 0;
  padding: ${b.userPad};
}

/* The width cap rides on the turn wrapper, NOT the <p>: .user-turn is a
   flex item of the definite-width .log, so the percentage resolves there.
   Putting it back on .user (as this sheet once did) re-introduces a
   percentage max-width inside .user-turn's shrink-to-fit width, which
   WebKitGTK resolves as 0 — every CJK glyph wrapped onto its own line. */
.desk .chat-page .user-turn {
  max-width: ${b.userMax};
}

.desk .chat-page .user-turn .user {
  max-width: none;
}

.desk .chat-page .response,
.desk .chat-page .response-body {
  background: transparent;
  box-shadow: none;
  border-color: transparent;
}

.desk .chat-page .response-body-rail {
  opacity: ${b.railOpacity};
}
`
}
