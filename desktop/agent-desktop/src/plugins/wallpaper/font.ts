// 壁纸主题：排版 段的样式表（按界面区域拆出，入口见 ../wallpaper-theme-css.ts）。
import type { WallpaperTheme } from '../wallpaper-theme-shared'

export function fontCss(theme: WallpaperTheme): string {
  const { fonts: f } = theme
  return `
.desk .nav,
.desk .chat-page {
  font-family: ${f.sans};
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

.desk .chat-page .markdown-body,
.desk .chat-page .user {
  font-size: ${f.size};
  line-height: ${f.line};
}

.desk .chat-page .markdown-body h1,
.desk .chat-page .markdown-body h2,
.desk .chat-page .markdown-body h3,
.desk .chat-page .who strong {
  font-family: ${f.heading};
  font-weight: ${f.headWeight};
  letter-spacing: ${f.headTrack};
}

.desk .chat-page .markdown-body pre,
.desk .chat-page .markdown-body code,
.desk .chat-page .md-inline-code,
.desk .chat-page .tool-pre {
  font-family: ${f.mono};
  font-size: ${f.codeSize};
}

.desk .nav .group-name,
.desk .nav .row-title {
  letter-spacing: ${f.navTrack};
}
`
}
