# 桌面前端

和 `desktop/vscode` 并列的桌面壳：Vite/React 界面 + **Tauri 2** 原生窗口。数据是本地演示，不连 gateway，也不进根 pnpm workspace。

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
pnpm build          # 仅前端 dist
pnpm tauri:build    # 前端 + 原生安装包
```

## 标准模式

工作区占主画面。左上是打开、创建项目、远程。下面是按项目分组的会话列表。右侧聊天保留网页端的工具卡：说明在标题上，完成的卡片默认展开参数和结果、点标题收起，运行中的卡片点开可看参数；卡片留在对话里。

## 专注模式

左侧聊天占六分之一，右侧主画面按工具打开代码 diff、浏览器、控制台、模型设计。

模型先写完一条任务说明。正文在槽位上方滚过，淡出后不占高度。接着每条工具调用共用同一个槽：当前工具的说明整段盖住上一条，不并列、不展开。
