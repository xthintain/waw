# 桌面壳 Windows / Linux 结构分层（2026-11-26）

## 目标

把桌面壳（`desktop/agent-desktop` 的 Tauri 壳 + 它拉起的 TUI 宿主 `tui/src/host`）的平台差异，从
「同一批文件里的 inline `#[cfg]` / `process.platform`」改成 `native/waw-remote-agent` 的做法：
**成对的平台实现文件、同一组签名，共享文件里只做调度**。目标是以后加平台或改某个平台的
行为时，不需要在共享逻辑里找分支，也不会顺手改到另一个平台。

## 现状（2026-11-26 核实）

Windows 适配**已经存在**，不是从零开始：

- 安装链 `desktop/agent-desktop/scripts/install-desktop-win.ps1`（extras → 宿主 bundle →
  `tauri build --no-bundle` → `%LOCALAPPDATA%\Programs\WAW` → 开始菜单）；
- 壳内 Windows 分支：`CREATE_NO_WINDOW`、`tasklist`/`taskkill /T /F`、`node.exe`/`pnpm.cmd`
  候选、`%APPDATA%` 宿主目录、`file:///C:/` 加载；
- 前端 `src/lib/fs-path.ts`（盘符 / UNC）、`fs_browse.rs` 的 HIDDEN 属性、
  `tui/src/local/fs-perms.ts` 的 `icacls`。

问题在**区分方式**：

|          | remote agent                               | 桌面壳                                      |
| -------- | ------------------------------------------ | ------------------------------------------- |
| 进程     | `proc_unix.go` / `proc_windows.go`，同签名 | `tui_host.rs` inline `#[cfg(unix)]` + 空桩  |
| 身份校验 | 两套都实现                                 | 非 Linux `return true`                      |
| 孤儿进程 | Job Object `KILL_ON_JOB_CLOSE`             | 只在正常退出时 `taskkill /T /F`             |
| 平台策略 | `detectShells(goos, …)` 注入，可单测       | `process.platform` 散落                     |
| 原子写   | —                                          | tmp+rename 无重试（Windows 有 EPERM/EXDEV） |

参照 `docs/plans/2026-11-25-desktop-windows-compat-review.md` 的残余清单。

## 范围（本次）

### 1. Rust 壳：`src-tauri/src/platform/`

新增 `mod.rs` + `proc_unix.rs` + `proc_windows.rs`，对外只暴露一组与 OS 无关的函数：

| 函数                    | Linux（原文搬运）                         | Windows                                               |
| ----------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `quiet(&mut Command)`   | 空操作                                    | `CREATE_NO_WINDOW`                                    |
| `isolate(&mut Command)` | `process_group(0)`                        | 空操作（Job Object 在 spawn 后分配）                  |
| `after_spawn(&Child)`   | 空操作                                    | 分配进 `KILL_ON_JOB_CLOSE` 的 Job Object              |
| `attach(pid)`           | 空操作（被接管的宿主留在它原来的组里）    | 把**接管**来的宿主也收进同一个 Job Object             |
| `is_host_process(pid)`  | 读 `/proc/<pid>/cmdline` 含 `http-host`   | 镜像名 `node.exe` + `/health` 的 `service`/`protocol` |
| `process_alive(pid)`    | `/proc/<pid>/stat` 状态位 → `kill(pid,0)` | `OpenProcess`+`GetExitCodeProcess`，退回 `tasklist`   |
| `kill_soft(pid)`        | `SIGTERM`（进程组优先）                   | `taskkill /T`（无 `/F`）                              |
| `kill_hard(pid)`        | `SIGKILL`（进程组优先）                   | `taskkill /T /F`                                      |

`tui_host.rs` 只保留 adopt/spawn/watch/stop 的编排，调用 `platform::*`。新增依赖
`windows-sys`（仅 `cfg(windows)` 目标，features：`Win32_Foundation`、`Win32_System_JobObjects`、
`Win32_System_Threading`）。

**孤儿进程**：壳被强杀时 `taskkill` 不会执行；Job Object 的 `KILL_ON_JOB_CLOSE` 保证宿主的
node / bdy-core / MCP 子进程随壳的句柄关闭一起结束——这是 remote agent 已经验证过的机制。
接管的宿主（`pnpm --filter @waw/tui host` 手动起的、或上一个实例留下的）不是壳的子进程，
所以 `adopt()` 成功后会调 `platform::attach(pid)` 把它也收进同一个 Job；已在别的 Job 里的进程
无法再加入，`OpenProcess` 拿不到句柄时静默跳过，退出流程仍按 pid 收它。

**`terminate_child` 的 Windows 收尾**：非强制的 `taskkill /T` 停不掉控制台进程，而紧接着的
`child.kill()` 只结束直接子进程；`try_wait()` 一旦看到根进程退出就返回，后面的强杀永远到不了，
孙进程会抱着管道不放。所以 Windows 上在 `child.kill()` **之前**直接 `kill_hard`（`taskkill /T /F`），
POSIX 仍是 `kill_soft`（SIGTERM 组），与原实现逐字一致。

### 2. `prefs.rs`：Linux 专属上 cfg（已实现）

DMABUF / NVIDIA / Wayland 检测与启动守卫整体 `#[cfg(target_os = "linux")]`；
`persists_choice_and_preserves_other_keys` 改为**注入配置目录**而不是 `XDG_CONFIG_HOME`
（`dirs::config_dir()` 在 Windows 忽略它，现在会让 `cargo test` 写真实 `%APPDATA%`）。
同一测试还会经 `set_webkit_dmabuf(true) → clear_renderer_state()` 删掉状态目录里的
`graphics-state.json`，所以**状态目录也加了注入缝**（`STATE_DIR_OVERRIDE`，仅 Linux），
测试不再碰真实 `$XDG_STATE_HOME` / `~/.local/state`。

### 3. 前端：OS 判定（已实现）

- 新增 `src/lib/platform.ts`（纯函数 `looksLikeWindows(userAgent)`，带单测；WebView2 恒报
  `Windows NT`，WebKitGTK 报 Linux）。`desktop_graphics_prefs` 返回 `supported:
cfg!(target_os = "linux")`，前端 `GraphicsPrefs` 同步该字段。
- `graphicsSupported()` = `isTauri() && !looksLikeWindows(...)`；`GraphicsRow` 在壳内但系统不适用
  时整行不渲染（浏览器 dev 仍保留只有标题的占位行），`prefs.supported === false` 时同样隐藏——
  Rust 的答案在后到达时仍是权威。
- 工程树路径：`src/lib/tree-project.ts` 经 `fs-path.ts` 的 `isAbsoluteFsPath` / `fsPathName` /
  `parentFsPath` 接受盘符与 UNC（保留用户写法，只去尾部分隔符），磁盘根给出明确拒绝。
  接受是**按平台开的**（`{ windows }` 选项，由 `looksLikeWindows(navigator.userAgent)` 传入）：
  Linux 上 `C:\…` 只是一个带冒号的名字，照旧以「不要写盘符路径 / 不能用反斜杠」拒绝；
  Windows 上 `C:repos` 这种盘符相对路径单独拒绝（冒号在 Windows 文件名里非法，绝不能进 mkdir）。
  `TreeProjectDialog` 的 `initialPath`、占位符（按平台给例子）与 `FolderBrowser` 的「是否绝对路径」
  提示同步。宿主侧 `workspace-path.ts` 用的 `node:path` 的 `isAbsolute` 本来就接受 `C:\…`，无需改动。

### 4. TUI 宿主：原子写重试（已实现，位置修正）

调查后与计划的差异（证据在「现状」的补充）：Node 的 `process.kill(pid, 0)` 在 Windows 上语义正确
（本机实测：存活 → 返回，退出 → `ESRCH`），重启监督内联脚本已经 `/proc` 失败后回退到它，因此
**不需要** `ProcessProbe` 端口；`/proc` 读取本身就是 POSIX 分支 + 回退。

真正缺的是原子写：Windows 的 `MoveFileEx` 在目标被其他进程以「不共享删除」方式打开时返回
`EPERM`/`EBUSY`（Defender 扫描刚写的文件、搜索索引、编辑器），瞬时失败会变成丢写或 500。

- 新增 `tui/src/local/atomic-rename.ts`：`renameWithRetry(from, to)`，**仅 Windows** 对
  `EPERM`/`EACCES`/`EBUSY` 做 20/40/80/160ms 的有界重试（`ENOENT` 等不重试；POSIX 保持单次语义，
  Linux 行为逐字不变）。放在 `local/`（与 `fs-perms.ts` 同一本地文件系统域）而不是 `host/platform/`：
  调用方跨 `agent/`、`report/`、`suggest/`、`plugins/`、`host/bdy/`，`host/` 作为 HTTP 壳不应被 `agent/` 依赖。
- 替换裸 `rename`：`host-restart.ts`（含 claim 锁）、`bdy-saga.ts`、`bdy-bindings.ts`、
  `bdy-credentials.ts`、`local/history.ts`、`local/attachments.ts`、`report/store.ts`、
  `suggest/store.ts`、`plugins/session-file.ts`（写入与损坏文件隔离两处）、
  `agent/task-registry.ts`、`agent/workspace-changes/git-local.ts`。
- **不在本轮**：同步 `renameSync`（`plugins/scheduler` 的 jobs 文件、skill-book 的安装/播种、
  `tool-guidance-store` 的损坏隔离）与模型可调用的 `fs::move` 工具——前者失败是 best-effort 且
  同步等待会阻塞宿主事件循环，后者的错误应原样报给模型。

## 影响面

- **Linux**：只有两种改动动作——「原样搬家」与「经由端口调用」；不新增 inline Windows 分支，
  不改任何导出名、事件形状、文件内容与退出码。Rust 用 `cfg` 选实现（不查运行时 OS）。
- **Windows**：身份校验从恒真变成「镜像名 + `/health`」，接管更保守；宿主被强杀不再留孤儿；
  原子写不再瞬时失败；DMABUF 开关不再显示；工程树可直接用 `C:\…`。
- **不影响**：web / agent-service / gateway；`windows/` 目录仍是只放 Windows 专属插件。

## 回滚

按阶段提交，每阶段独立可回退：`platform/` 新增文件 + 调用点替换、prefs 的 cfg 收缩、前端
判定、宿主端口各一次提交。回退任一提交即回到该阶段的 inline 分支（共享文件里的实现是从
原处搬来的，`git revert` 不产生语义冲突）。

## 验证

1. `cargo test`（`desktop/agent-desktop/src-tauri`，Windows 本机）：prefs 单测不再碰 `%APPDATA%`。
   结果：15 passed，0 failed；`cargo check --all-targets` 无 warning。
2. `pnpm --dir desktop/agent-desktop test` + `build`（`tsc --noEmit && vite build`）：916 passed
   （新增 `platform.test.ts`、盘符/UNC 用例）；build 通过。
3. `pnpm --filter @waw/tui test` + `typecheck`：281 个文件 / 2653 passed / 34 skipped / 0 failed，
   本机 Windows 上全绿（计划里「既有 39 例不可移植」的记法已过时，本次实测无失败）。
4. `node scripts/check-boundaries.mjs`（0 新增）与改动文件 ESLint / prettier：通过。
5. 实机：`install-desktop-win.ps1` 重装 → 启动 → `/health`、`/plugin-files`、插件生效；
   关窗后无 `node.exe` / `bdy-core.exe` 残留；**强杀 `WAW.exe`** 后同样无残留（Job Object 生效）。
6. 前端改动按仓库约定在真实应用里验证几何（设置行隐藏、工程树对话框接受 `C:\`）。

实机结果（2026-11-26，`install-desktop-win.ps1` 全量重装后）：

- 设置 → 通用不再出现「硬件加速」行（DMABUF 开关只在 WebKitGTK 上存在）。
- 工程树对话框（Windows 占位符为 `eng/demo、C:\repos\demo 或 \\server\share\repo`）输入
  `C:\nonexistent-waw-check` 后提交，错误来自宿主（`目录不可用：…`），说明前端不再以
  「不要写盘符路径」拦截。
- `Stop-Process -Force` 强杀 `WAW.exe` 后 3s：宿主 pid 消失、无 `bdy-core.exe` 残留（Job Object）。
  重启后 `/health` 正常（新的 `instance`/pid）。

### 提交前审查修正（对抗式复查发现的真实问题）

- `persists_choice_and_preserves_other_keys` 在 Linux 上经 `clear_renderer_state()` 删真实
  `graphics-state.json` → 增加状态目录注入缝（见范围 2）。
- 接管的宿主没进 Job Object，强杀壳仍会留孤儿 → 新增 `platform::attach` 并在 `adopt()` 调用。
- `terminate_child` 在 Windows 上退化成「只杀根进程」→ 强制 `taskkill /T /F` 移到 `child.kill()` 之前。
- `plugins/session-file.ts` 的损坏文件隔离还是裸 `rename` → 一并换掉。
- 工程树解析接受 Windows 路径时顺手放行了 `C:repos`（盘符相对）→ 单独拒绝；并且把接受范围
  按平台收紧（Linux 恢复原有拒绝文案），避免 Linux 上多创建一个 `C:\x` 名字的目录。

## 不做（本轮）

- Windows 数据目录改到 `%LOCALAPPDATA%\waw`（会牵动安装器、宿主、壳三处）。
- MSI/NSIS、install.json、WebView2 预检、代码签名。
- `renameSync` 系统级安装/播种路径与模型可调用的 `fs::move` 工具（见「范围 4」）。
- 接管句柄的 pid 复用防护（`HostHandle::Pid` 只记 pid；若该进程退出后 pid 被别的进程占用，
  退出时可能误杀）。这是既有风险，修它要记进程创建时间（Win32 `GetProcessTimes` /
  `/proc/<pid>/stat` 第 22 字段）并改句柄结构，另立计划。
