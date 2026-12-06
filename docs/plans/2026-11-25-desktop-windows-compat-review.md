# desktop 对 Windows 的适配性审查（2026-11-25）

> 范围：`desktop/agent-desktop`（Tauri 壳 + 前端）、`desktop/vscode` 的自研 webAgent 子树、桌面依赖的 `tui/src/host/**` 与工具执行层、`desktop/backend` 的抽样核对。
> 方法：源码审查 + 逐条回读验证；每条给出文件与行号。**未在 Windows 上完成端到端运行验证**（本机未装桌面产物），结论属于静态证据级。
> 相关既有文档：`docs/plans/2026-11-09-desktop-stability-audit.md`（A-08/A-09 已列 Windows 风险）、`docs/plans/2026-11-12-desktop-stability-run.md`（明确「Windows/macOS 路径」未覆盖）。

## 结论

**核心运行时（TUI host、工具执行、Go 子进程）已经有成体系的 Windows 适配；缺的是「桌面壳的安装链 + 路径语义 + webAgent 集成入口」这一层。**

- 从仓库源码跑 `pnpm tauri:dev`：宿主能经 `WAW_REPO_ROOT`/编译期路径找到并拉起，聊天主链路大概率可用。
- **正式安装到 Windows 不可用**：没有 Windows 安装脚本，且壳查找宿主 bundle 的目录与打包脚本写入的目录不是同一个。
- **两条关键交互在 Windows 上直接失败**：桌面「打开目录」拒绝 `C:\...`；插件浏览器半因路径分隔符判定永远加载不到。
- **VS Code 嵌入侧的 Windows 启动脚本有一个硬编码用户目录**，非 Administrator 用户启动即失败；配合 spawn 错误不 settle，表现为 Chat 面板永久挂起而不是报错。
- 本机工具链已就绪（Node 26 / rustc 1.100 + msvc target / WebView2 158 / VS Build Tools），问题不在环境。

## P0 阻断（Windows 上该功能不可用）

### 1. 没有 Windows 安装链，且 bundle 目录前后不一致

- 安装：`desktop/agent-desktop/scripts/install-local.sh` 全篇 Linux：`[[ -x ... ]]`、`install -m 755`、Freedesktop `.desktop`/hicolor、`sha256sum`，二进制名写死 `target/release/WAW`（无 `.exe`）。没有 `.ps1` 对应物。
- 打包：`scripts/pack-tui-host.mjs:44` 默认写入 `~/.local/share/waw/host`；`scripts/install-extras.mjs:45-49` 默认 `~/.local/share/waw/extras`（与宿主 `tui/src/host/desktop-plugins.ts:37-39` 一致）。
- 查找：`src-tauri/src/tui_host.rs:263` 用 `dirs::data_dir()?.join("waw/host")`。Windows 上 `dirs::data_dir()` 是 `%APPDATA%`（Roaming），于是壳找 `%APPDATA%\waw\host`，安装器写 `%USERPROFILE%\.local\share\waw\host` —— **新装机器没有后端**，除非手工设 `WAW_HOST_BUNDLE`。
- 打包脚本还会在 Windows 失败：`pack-tui-host.mjs:46,55`、`install-extras.mjs:42` 用 `execFileSync(pnpm)`；Windows 上 `pnpm` 是 `pnpm.cmd`，`execFile` 不经 shell 无法启动（对比 Rust 侧 `tui_host.rs:286-307` 已正确选择 `pnpm.cmd`）。

### 2. 桌面「打开目录」不接受 Windows 路径，本地浏览器是 POSIX 语义

- `desktop/agent-desktop/src/components/Dialogs.tsx:183`：`if (!location.startsWith('/'))` → `C:\...` 直接报「用绝对路径」；项目名又按 `location.split('/')` 取（`:187`）。
- `src/shell/fs.ts:46-71`：`resolveStartDir` 只认 `/` 开头，`parentDir`/`joinPath` 只按 `/` 切分；`FolderBrowser.tsx:117,265-272` 的本地面包屑同样按 `/`。
- 后果：Windows 上无法通过 UI 绑定本地项目；浏览只能列当前目录，向上/面包屑导航不可用。
- 目录列举本身是 Rust `fs_browse.rs`，`fs_home_dir` 返回 `C:\Users\...` 正常；但 `fs_browse.rs:15-17` 把空路径归一成 `/`，Windows 下 `/` 不是绝对路径，空路径会报错（次要）。

### 3. 插件模块在 Windows 上永远加载不到（TUI host）

- `tui/src/host/session.ts:218`：`if (!full.startsWith(root + '/') && full !== root) continue`。
  `resolve(dir)` 在 Windows 产出 `C:\...\plugins`，拼上 `'/'` 永远不匹配 → `pluginModule()` 对所有请求返回 `no plugin module named "..."`。
- 唯一入口 `plugin-routes.ts:47-64`（`GET /plugin-source/:name`），因此**插件的浏览器半（UI/主题/设置页/命令）在 Windows 全部缺失**，宿主半不受影响。

### 4. VS Code 嵌入启动脚本写死 Administrator 用户目录

- `desktop/vscode/scripts/code-oss-dev.ps1:65`：`'--user-data-dir=C:\Users\Administrator\.vscode-oss-dev'`。本机 `USERPROFILE=C:\Users\<user>` 且 `C:\Users\Administrator` 不存在；非提权进程也建不了该目录 → Electron 用户数据目录创建失败，dev 实例起不来。
- 其他入口（`.vscode/launch.json:245,287,331`、launch skill）都用 `${userHome}`/`$env:USERPROFILE`，只有该脚本不一致。
- 同脚本 `:62-68` 用 `Start-Process -ArgumentList <数组>`，PowerShell 只以空格拼接、不加引号；仓库路径含空格时参数会被拆开（当前路径无空格，属潜伏问题）。

### 5. webAgent 子进程启动失败会永久挂起（放大 #4）

- `desktop/vscode/src/vs/platform/webAgent/node/webAgentProcess.ts:130-142`：`'error'` 只写日志，只有 `'exit'` 清 `this.child` 并 reject `pending`。
- Windows 上找不到脚本/可执行文件是 `spawn ENOENT`：Node 只发 `'error'`（随后 `'close'`），**不发 `'exit'`**。于是 `child` 保持为死进程，`run()` 的 Promise 不 settle，后续 `sendMessage`/`listTools` 全部悬挂，Chat 面板没有错误提示。

### 6. webAgent 的仓库根只在 `code-oss-dev.ps1` 里注入

- `platform/agentHost/node/webAgent.ts:114,215`：`WAW_REPO_ROOT ?? process.cwd()` 决定 `services/agent-service/dist/cli/stdin-server.js` 的位置，且必须绝对路径。
- `scripts/code.bat` 不设 `WAW_REPO_ROOT`，从 `desktop\vscode` 启动（`code.bat:6,28,51`）；`.vscode/launch.json:220,260,303,377` 走的正是 `code.bat`；`.agents/skills/launch/scripts/launch.ps1` 也不设。回退成 `desktop\vscode\services\...` → 不存在 → 触发 #5 的挂起。
- 另外 `WAW_REPO_ROOT` 原值不归一：带引号或 Git-Bash 形式（`/d/workspace/waw`）会拼出非法路径（`:114`）。

## P1 主要（功能可用但会留孤儿/误拒/静默降级）

1. **取消 run 只杀 shell，孙进程存活**：`tui/src/agent/run-shell.ts:396-412` 的 `abort` 分支只 `child.kill('SIGTERM')`，注释假设「shell 带走前台作业」在 Windows 不成立。同文件 `killTree`（`:255-281`）已有 `taskkill.exe /PID … /T /F`，但 abort 没走它。
2. **可写根围栏大小写敏感**：`desktop/vscode/src/vs/platform/webAgent/node/fsWorkspaceTools.ts:31-42` 统一了分隔符但未统一大小写；Windows 文件系统不区分大小写，模型给出 `c:/users/...` 会被误判 `path outside writable roots`（未做 `realpath`，junction/8.3 短名也会误判）。
3. **宿主优雅关闭依赖 POSIX 信号**：`tui/src/host/http-host.ts:797-798` 只听 `SIGINT/SIGTERM`；Windows 不投递 SIGTERM。正常退出路径走壳的 `POST /shutdown`（`tui_host.rs:783-805`）没问题，但壳被强杀或旧宿主没有该路由时，会话防抖不落盘、`stopAndWait` 不执行。壳的 `taskkill /T /F`（`tui_host.rs:815-820,842-847`）能清进程树，因此**不是孤儿进程问题，而是数据落盘/优雅释放问题**。
4. ~~**stdio MCP 命令未按 Windows 归一**~~ —— **复核为误报**：`@modelcontextprotocol/sdk@1.30.0` 的 `StdioClientTransport` 用 `cross-spawn`（`dist/esm/client/stdio.js:1`），它会把 `.cmd` shim 交给 `cmd.exe` 执行，`npx`/`uvx` 可直接工作。未改动。
5. **接管身份校验在 Windows 偏弱**：`tui_host.rs:200-205` 非 Linux 恒 `true`（仅有 `/health` 的 service 名兜底）；`process_alive`（`:754-761`）用 `tasklist` 输出的子串匹配 pid（`42` 可匹配 `1242`），`tasklist` 缺失时按「存活」处理。
6. **Node 查找缺 Windows 候选**：`tui_host.rs:310-319` 只探 `~/.local/bin/node`、nvm 目录，随后回退 PATH 上的 `node.exe`；未覆盖 `C:\Program Files\nodejs`、nvm-windows。`find_pnpm` 已有 Windows 分支。

## P2 次要

- `tui/src/host/workspace-path.ts:40-47`：只展开 `~/`，不认 `~\`；包含判定大小写敏感（NTFS 不区分）。
- `tui/src/host/desktop-plugins.ts:37-39`、`install-extras.mjs:45-49`：Windows 上仍用 `~/.local/share/waw`（可用，但非 `%LOCALAPPDATA%` 习惯位置）。
- 凭据/状态文件权限：`tui/src/host/bdy/bdy-credentials.ts:210-213`、`tui/src/local/meta-db.ts:113` 的 `0600/0700` 在 Windows 无效；`meta.sqlite` 的 `app_state` 存 API Key，实际未收紧 ACL。
- 原子替换：`tui/src/host/bdy/bdy-bindings.ts:64`、`bdy-saga.ts:79,103`、`host-restart.ts:60-64`、`tui/src/agent/tools/desktop/fs.ts:299-302` 的 `rename` 在 Windows 可能 `EPERM`（占用）或跨盘 `EXDEV`，无回退。
- `host-restart.ts:194-204`：存活探测在无 `/proc` 时退化为 `kill(pid,0)`，僵尸/复用 pid 判定不准。
- `fs_browse.rs:50-52` 只按 `.` 隐藏文件，不认 `FILE_ATTRIBUTE_HIDDEN`；也不枚举盘符。
- `ssh_discover.rs:42-51` 只展开 `~/`，Windows 风格的 `IdentityFile ~\.ssh\id` 不展开。
- `install-extras.mjs:216-218` 的 `path.startsWith(repo + '/')` 在 Windows 反斜杠下不成立，manifest 里落绝对路径。
- `tui/src/local/attachments.ts:154-158` 未过滤 Windows 非法文件名/保留名（仅显示用，实际按 hash 存）。
- `soak-remote.mjs:355` 监听 SIGTERM（Windows 不触发）；`tui/package.json` 的 `test:pty`/`node-pty` 需 VS 工具链。
- `lib.rs:71-72` 在 Windows 也注册 `desktop_graphics_prefs`/`set_webkit_dmabuf`，但整套 DMABUF 逻辑只对 Linux 生效（`prefs.rs:16-35`、`main.rs:9-23`）。

## 已经做对的（正面清单）

- **工具执行层已 Windows 原生化**：`tui/src/agent/shell-target.ts:30-123`（`pwsh.exe`、`cmd.exe /d /s /c`、`WAW_PWSH_PATH`）、`run-shell.ts:144,199-203,255-281`（UTF-16LE `-EncodedCommand`、`windowsHide`、`taskkill /T /F`）、`desktop/backend/modules/shared/src/run-shell.ts` 同族实现（`taskkill.exe`、`pwsh -EncodedCommand`）。
- **路径语义**：`tui/src/agent/tools/resolve-path.ts:13-27` 已处理盘符绝对路径、UNC、跨盘 `relative` 拒绝；`fsWorkspaceTools.ts` 至少统一了分隔符；`webAgentHistory` 用 hash 文件名规避 `:`/路径长度。
- **子进程/二进制**：`webAgent.ts:213-223` 用绝对路径 + `process.execPath` + args 数组（路径含空格安全）、`ELECTRON_RUN_AS_NODE`；`webAgentProcess.ts:144` `crlfDelay: Infinity`；`bdy-core.ts:24-26,87,175` 的 `.exe`、`windowsHide`、`build:bdy-core:win`；`check-bdy-core.mjs`/`install-extras.mjs` 有 `win` 分支、`.exe` 命名、跳过 chmod。
- **壳**：`main.rs:2` `windows_subsystem`；GTK/WebKitGTK/Wayland 全部 `cfg(target_os="linux")`；`Cargo.toml` 的 `libc`/`webkit2gtk` 按平台；`tui_host.rs` 已有 `pnpm.cmd`、`AppData` 候选、`node.exe`、`taskkill /T`、`file:///C:/` 加载 URL；`dirs::state_dir().or_else(data_local_dir)` 的日志路径在 Windows 落到 `%LOCALAPPDATA%`。
- **web 栈的 Windows 路径**：`scripts/win/waw-service.ps1`、`run-hidden.vbs` 等已有（但不覆盖 desktop）。

## 建议修复顺序（按投入产出）

1. **打通 Windows 安装**：`pack-tui-host.mjs` 在 win32 默认写 `%APPDATA%\waw\host`（与 Rust 一致），或让 `host_bundle()` 同时接受 `dirs::data_dir()/waw/host` 与 `~/.local/share/waw/host`；新增 `install-desktop-win.ps1`（复制 `WAW.exe`、写快捷方式、跑 `pack:tui-host` + `install:extras`，二进制名带 `.exe`）。
2. **修打包脚本的 pnpm 调用**：`PNPM=pnpm.cmd` 或经 `process.execPath` 跑 npm-cli（`install-extras.mjs` 已有 npm-cli 先例可参考 `plugin-local-install.ts:49-101`）。
3. **桌面前端路径抽象**：新增 `src/lib/fs-path.ts`（同时接受 `/` 与 `\`、盘符、UNC），替换 `fs.ts` 的 `resolveStartDir/parentDir/joinPath` 与 `Dialogs.tsx` 的绝对路径判定/取名；「打开」改为「盘符绝对路径也可」。
4. **`code-oss-dev.ps1`**：`$env:USERPROFILE` 取代硬编码路径；`Start-Process` 参数逐个加引号；补 preLaunch（`.build` 不存在时先跑 `node build/lib/preLaunch.ts`）。
5. **`webAgentProcess` 失败收敛**：`'error'`/`'close'` 都要清 `child` 并 reject `pending`；`webAgent.ts` 的 `WAW_REPO_ROOT` 做 `win32.normalize`/去引号。
6. **宿主小修**：`session.ts:218` 改 `sep` 或 `path.relative`；`run-shell.ts` abort 走 `killTree`；`plugin-routes` 对 `.cmd` 归一或明确报错。
7. **围栏与权限**：`fsWorkspaceTools` 在 win32 下大小写折叠 + `realpath`；凭据/`meta.sqlite` 用 Windows ACL（`icacls`）或文档明示「同用户可读」。

## 验证方法（Windows）

1. `pnpm build:bdy-core:win && pnpm --filter @waw/agent-service build && pnpm --filter @waw/tui build`
2. `pnpm --filter @waw/tui host`，验证 `GET /health`、`GET /plugin-source/<name>` 能返回插件源码。
3. `desktop/agent-desktop`：`pnpm install --ignore-workspace` → `pnpm tauri:dev`，验证宿主拉起、停止一轮对话、关闭应用后无 `bdy-core.exe` 残留。
4. 安装链：`pnpm pack:tui-host && pnpm install:extras` → 从非仓库目录启动打包后的 `WAW.exe`，确认能找到宿主与 extras。
5. VS Code：`npm install` → `npm run compile` → `scripts/code-oss-dev.ps1`（非 Administrator 用户），在 Chat 里发一条消息；另用 `scripts/code.bat` 复测 `WAW_REPO_ROOT` 回退行为。
6. 单测建议补：`tui/src/host/session.test.ts`（win32 路径用例）、`workspace-path.test.ts`（`~\`、大小写）、`fsWorkspaceTools` 围栏的 win32 用例、`run-shell` abort 走 `taskkill` 的用例。

## 本次已修复（2026-11-25）

按「建议修复顺序」1–7 落地；每条都在源码里可查。

| 项               | 改动                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 安装链   | `tui_host.rs` 的 `host_bundle()` 同时接受 `dirs::data_dir()/waw/host` 与 `~/.local/share/waw/host`；新增 `scripts/install-desktop-win.ps1`（extras → 宿主 bundle → `tauri build --no-bundle` → 复制到 `%LOCALAPPDATA%\Programs\WAW` → 开始菜单快捷方式）                                                                                                                                                                                                                                                                                    |
| 打包脚本         | `pack-tui-host.mjs` / `install-extras.mjs` 经 `scripts/pnpm-run.mjs` 调 pnpm：win32 把 `.cmd` 交给 `cmd.exe /d /s /c`（Node 直接 `execFile` 启动 `.cmd`/`.bat` 返回 `EINVAL`，仅写 `pnpm.cmd` 不够——实跑构建时才发现）；`install-extras.mjs` 的 repo 相对路径改用 `path.relative`；`pack-tui-host.mjs` 改为先把新树 rename 到最终目录、**再** `pnpm install`（pnpm 在 Windows 建的 junction 记录绝对路径，装完再整体搬运会让链接指向已删除的 `.staging`，宿主启动即 `ERR_MODULE_NOT_FOUND: @waw/llm-compat`），旧 bundle 改名保留到冒烟通过 |
| 桌面前端路径     | 新增 `src/lib/fs-path.ts`（POSIX / 盘符 / UNC 的绝对判定、父目录、join、面包屑）＋ `fs-path.test.ts`；`shell/fs.ts`、`Dialogs.tsx`（打开目录接受 `C:\…`）、`FolderBrowser.tsx` 全部改用它                                                                                                                                                                                                                                                                                                                                                   |
| VS Code 启动脚本 | `code-oss-dev.ps1` 用 `$env:USERPROFILE`；`Start-Process` 参数逐个加引号；缺 `.build` 时先跑 `preLaunch.ts`；杀旧实例时容忍 .Path 访问异常                                                                                                                                                                                                                                                                                                                                                                                                  |
| webAgent         | `webAgentProcess.ts` 的 `error`/`close` 也结算 pending（spawn 失败不再永久挂起）；`webAgent.ts` 归一 `WAW_REPO_ROOT`（引号 / Git-Bash `/d/...`），缺失时从 cwd 向上找仓库根，覆盖 `code.bat` / `launch.json` 入口                                                                                                                                                                                                                                                                                                                           |
| 路径围栏         | `fsWorkspaceTools.ts` 在 win32 下大小写折叠后再比较（NTFS 不区分大小写）                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| TUI 宿主         | `session.ts` 的插件模块包含判定改用 `path.relative`；`run-shell.ts` 的 abort 在 Windows 走 `taskkill /T` 树杀；凭据与 `meta.sqlite` 增加 `icacls` ACL（`src/local/fs-perms.ts`）；`fs_browse.rs` 空路径回落家目录、识别 Windows HIDDEN 属性；`ssh_discover.rs` 支持 `~\.ssh\…`；`find_node()` 增补 Windows 候选；`process_alive` 的 tasklist 输出改 CSV 精确匹配 PID                                                                                                                                                                        |

验证（本机 Windows 11）：

- `pnpm --filter @waw/tui typecheck` 通过；编辑过的文件 ESLint 通过；`node scripts/check-boundaries.mjs` 通过。
- `pnpm --filter @waw/tui test -- src/agent/run-shell.test.ts` 11 通过 / 3 跳过。
- `pnpm --dir desktop/agent-desktop test` 904 通过、5 失败；唯一失败文件 `src/plugins/remote-exec.test.ts` 直接执行 `/bin/sh`（既有 Windows 不可移植）。
- `pnpm --dir desktop/agent-desktop build`（`tsc --noEmit && vite build`）通过；`fs-path.test.ts` 9 例通过。
- **TUI 全量测试在 Windows 上本来就大面积失败**（本次 39 例 / 119 文件）：多数是测试自身写死 POSIX 路径（`workspace-path`、`ssh-discover`）或断言 `chmod 0600` 生效（Windows 无效）。这是新发现，属于测试可移植性问题，不是本轮改动引入；未在本轮修。
- **实机安装（2026-11-25，本机 Windows 11）**：`install-desktop-win.ps1` 全流程跑通——extras（Go 1.26.0，`go1.26.0.windows-amd64`）→ 宿主 bundle → `tauri build --no-bundle`（release 2m30s）→ 安装到 `%LOCALAPPDATA%\Programs\WAW\WAW.exe`（0.5.1）+ 开始菜单快捷方式。启动后 `GET /health` 返回 `{"ok":true,"ready":true,"service":"tui-host"}`；`/tools`、`/plugins` 200；`/tree/netdisk/status` 返回 `available:true`（说明从 extras 解析到 `bdy-core.exe`）。关窗退出后宿主随 `POST /shutdown` 结束，无 `node`/`bdy-core.exe`/`waw-remote-agent.exe` 残留。
- **`desktop/vscode` 的 `npm run typecheck-client` 失败（20 条），但与本次改动无关**：全部落在上游文件——`test/electron-main/*.test.ts` 与 `workbenchTestServices.ts` 的 `TS2503 Cannot find namespace 'Electron'`（测试侧缺 electron 类型环境），以及 `sessions/workbench` 各入口对 `logs.contribution.js` 的 `TS2882 Cannot find module or type declarations`（生成/编译产物缺失）。输出中对 `webAgent`/`agentHost` 的匹配数为 **0**，本轮改的四个文件没有任何一条报错。webAgent 子树因此只做到 ESLint + 语法级验证，全量 typecheck 受上游既有问题遮蔽，无法作为本轮验收门槛（与仓库已知的 `format:check` 全量失败同类）。

## 本次未覆盖

- 安装包形态（MSI/NSIS）未验证；只验证了 `--no-bundle` 二进制 + 脚本安装这条路径。
- `desktop/vscode` 上游树（仅自研 webAgent 子树）；`desktop/backend`（尚不可运行，只抽样核对了 `run-shell`/`ssh-remote`/`plugin-local-install` 的 Windows 分支）。
- `tui/src/host/bdy/` 的网盘/时间线在 Windows 的完整链路（只核对了 bdy-core 进程管理与路径）。
