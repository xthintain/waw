# windows/ — Windows 专用适配

这里的代码**只在本机 Windows 上生效**，不进任何 workspace 包的编译/测试路径，也不改
`desktop/agent-desktop/src/**`、`tui/src/**` 里的共享实现。理由：桌面壳与壁纸主题是
跨平台的，Linux 构建/部署用的就是同一份源码；平台差异如果写进共享代码，Linux 上的表
现会跟着变。

## wallpaper-tint —— 让聊天页的壁纸重新看得见

**问题**：壁纸主题把照片画在 `.desk` 上并盖一层 frame 洗色（宣纸 .55→.72），聊天页
又叠一层自己的 tint（.78→.88）。面板是半透明的，两层**相乘**：
`1 − (1 − .55…72)(1 − .78…88) ≈ 0.94`，壁纸在聊天页里只剩 ~6%，看起来像一张白纸盖住
了它。主题数据里的 .78 是按「这层就是全部洗色」写的，但 frame 已经先洗过一遍。同时
core 的 `.chat-bg` / `.chat-scrim` 被主题隐藏，设置里的「背景遮罩」在主题开启时完全
失效。

**做法**：`windows-tint.plugin.mjs` 是一个只依赖插件契约的 UI 插件。它读
`#waw-plugin-css` 里 `wallpaper:wallpaper-theme-chrome` 那一段，拿到 `.desk` 的
frame 洗色和 `.desk .chat-page` 的 tint，按

```
t = (目标 − frame) / (1 − frame)         目标 = 主题 tint × 遮罩系数
遮罩系数：更柔和 ×1 / 平衡 ×0.85 / 更清晰 ×0.62
```

算出「叠在 frame 之上的增量」，再用 `api.css.set` 注册自己的规则（`!important`，不依赖
注册顺序）。合成后的白度正好等于主题写的值，壁纸按「背景遮罩」显示；标题栏、侧栏、
专注模式 `.stage` 与所有主题数值保持原样。主题关闭 / 没有主题 / 切到「不使用主题」
时它自己的规则会被撤掉，回到原界面。

**安装**

```powershell
node windows/wallpaper-tint/install.mjs            # 装到 %USERPROFILE%\.waw\tui\plugins\
node windows/wallpaper-tint/install.mjs --uninstall
node windows/wallpaper-tint/install.mjs --selftest  # 只跑解析逻辑的固定样例
```

`WAW_PLUGIN_DIR` 可覆盖目标目录。装完**重启 WAW**（或 设置 → 插件 → 重新加载）：宿主
只在启动时扫插件目录，界面（webview）也只在启动时挂载一次插件 —— 只重启宿主不够，
原生窗口里还要 `Ctrl+R` 重载界面，规则才会进样式表。卸载就是删掉那一个文件，共享代码
零改动，不需要版本回滚。

**失效时的行为**：注入样式表是解析来的，不是 import 来的。共享主题代码以后改了选择器
或结构，`computeCss` 会返回空串、插件撤掉自己的规则 —— 退回改动前的样子，不会更糟。
排查看 `window.__wawWinTint`（当前应用的 CSS 与遮罩档位）。

**注意**：这是 Windows 侧的补偿，不是主题的最终形态。真要让所有平台都这样，应该改
`desktop/agent-desktop/src/plugins/wallpaper/`（并把 Linux 上的渲染一起纳入验证），
那是另一件事。
