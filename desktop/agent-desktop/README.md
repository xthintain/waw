# 桌面前端

桌面壳：Vite/React 界面 + **Tauri 2** 原生窗口。数据是本地演示，不连 gateway，也不进根 pnpm workspace。

窗口无系统标题栏，自绘标题栏复用前端主题 token（白底、正文色、`#eceff3` 分割线）。

## 前置

- Node + pnpm
- Rust（`rustup`）；Linux 还需 webkit2gtk 等 Tauri 系统依赖

```bash
cd desktop/agent-desktop
pnpm install --ignore-workspace
```

## 运行

**桌面窗口（推荐看完成度）**

```bash
pnpm tauri:dev
```

**浏览器调 UI（无自绘标题栏）**

```bash
pnpm dev
```

打开 http://127.0.0.1:5190/ 。在输入框写一句再回车（或点 ↑），同一段任务会在两种模式下各演一遍。

**生产构建**

```bash
pnpm build                # 仅前端 dist
pnpm build:host-resource  # 宿主 payload（含 Node 24）→ src-tauri/resources/host
pnpm tauri:build          # 前端 + 宿主 payload + 原生安装包（deb/rpm/NSIS/MSI）
```

正式安装包自带 TUI 宿主与 Node 运行时，目标机器不需要 Node，也不需要 `~/.local/share/waw/host`。payload 来自 npmmirror 的固定 Node 版本（`scripts/host-bundle/node-runtime.mjs`），首次构建约下载 40 MB，之后走 `desktop/agent-desktop/.node-cache/`。`pnpm tauri:build:bin` 仍只出二进制，供 `install-local.sh` 使用，不带资源。

## 标准模式

工作区占主画面。左上是打开、创建项目、远程。下面是按项目分组的会话列表。右侧聊天保留网页端的工具卡：说明在标题上，完成的卡片默认展开参数和结果、点标题收起，运行中的卡片点开可看参数；卡片留在对话里。

## 专注模式

左侧聊天占六分之一，右侧主画面只有两块：**代码更改**显示最近一次 `apply_patch` 调用的真实补丁（宿主随工具块带来、截断到 64 KiB），**控制台**列出本会话最近 100 次工具调用及其结果。控制台始终可用；代码更改在有补丁后点亮，并会自动接管控制台一次，之后不再抢用户手动选择的页签。

模型先写完一条任务说明。正文在槽位上方滚过，淡出后不占高度。接着每条工具调用共用同一个槽：当前工具的说明整段盖住上一条，不并列、不展开。
