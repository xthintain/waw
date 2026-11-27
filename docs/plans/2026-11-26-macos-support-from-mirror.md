# 回迁 macOS 支持：从 waw-plugin-remote-agent 镜像取回 waw 缺的那部分

## 背景

用户要求「同步」同级目录 `D:\workspace\waw-plugin-remote-agent`（remote-agent 插件的可单独安装镜像）。
核对结果：

- 镜像本地已与 GitHub 一致（`main` = `origin/main` = `2cabe39`，今天 06:35 推送），`git pull` 是空操作。
- 镜像多出的提交 `d026be4`「适配 macOS / Linux / Windows 三端并补充实机校验与 CI」，是在 **2026-11-20 的旧快照**上做的：
  它把 waw 在 11-24/25 已经落地的 Windows 能力改了回去 —— 协议号 6→5、删 `shellSet` 与 `exec`/`job_start` 的 `shell` 参数、
  删 `taskkill /T /F` 进程树与 `armCancel`、删 daemon worker 的 Job Object、e2e 不认 `.exe`。
- 镜像真正**领先** waw 的只有 macOS 侧（以及 win32 OpenSSH 的细节），与 waw 的较新实现在不同文件/不同位置，可单独取回。

方向已与用户确认：**回迁 macOS 支持，不采纳镜像里降低 Windows 能力的那批**；完成后按文档方向（waw → 镜像）重建镜像。

## 目标

1. waw 的远端 agent 在 macOS 上功能完整：残留进程回收真的生效、SSH 控制套接字不超过 `sun_path` 上限、`build.sh` 产出本机可执行的 darwin 二进制。
2. Windows / Linux 现有行为不变（协议号、shell 选择、进程树、Job Object 全保留）。
3. 有单测覆盖新增的平台判断，`go test` 与插件 vitest 在本机（Windows）通过。

## 改动

### Go（`native/waw-remote-agent/`）

- 删 `stray_unix.go`（`//go:build !windows`，在 macOS 上读 `/proc` 只会失败静默返回）。
- 新增 `stray_linux.go`（`//go:build linux`）：沿用原实现，补 `realPath` 双向比较（`self` 可能是软链）。
- 新增 `stray_darwin.go`（`//go:build darwin`）：`/bin/ps -axo pid=,command=` 找出同二进制的非 daemon 进程，SIGTERM + 2s 后 Kill。
- 新增 `stray_ps.go`（无 build tag）：解析 BSD `ps` 输出；命令行未加引号且路径可能含空格，先按已知拼写做前缀匹配，再退回「首词的 real path」比较。
- 新增 `stray_ps_test.go`：镜像里的两条用例（普通路径、含空格路径）。
- 新增 `stray_other.go`（`//go:build !linux && !darwin && !windows`）：静默空实现，保证其它 GOOS 仍可编译（原来的 `!windows` 覆盖面由这三个文件补回）。
- `stray_windows.go` 不动。

### 插件（`desktop/agent-desktop/src/plugins/remote-bridge.mjs`）

- 新增并导出 `resolveControlMasterDir(platform, home)`：macOS 下 `~/.waw/ssh-cm/<40 位 hash>` 逼近 104 字节 `sun_path` 上限时改落 `/tmp/waw-cm-<uid>`。
- `multiplexArgs(platform, home)`：win32 的 OpenSSH 没有 Unix 域控制套接字，只给 `ConnectTimeout`；其余平台走原 `ControlMaster` 参数，并 `mkdir` 解析出的目录（`0700`）。
- `ensureAskpassScript(platform, home)`：win32 写 `askpass.cmd`（`@echo off` + `echo %WAW_SSH_ASKPASS_PASS%`），POSIX 仍是 `askpass.sh`。
- 删除模块级 `CM_DIR` / `ASKPASS_PATH` 常量，避免它们绕过上面的解析。

### 构建脚本（`native/waw-remote-agent/build.sh`）

- 主机探测（`uname -s` / `uname -m`）+ `--all`（六目标）。
- 默认矩阵仍是 `linux/amd64,windows/amd64,windows/arm64`，但**本机目标始终补入**；`dist/waw-remote-agent[.exe]` 改为复制本机目标（原来固定复制 linux 产物，macOS 上等于给本机装了个跑不了的二进制）。
- `WAW_REMOTE_TARGETS` 语义保留；PATH 补 `/opt/homebrew/bin`（Apple Silicon Homebrew）。

### 文档

- `native/waw-remote-agent/README.md`：平台一节补 macOS（`ps` 回收、`/tmp` 控制套接字）、构建一节补 `--all` 与「不带后缀 = 本机目标」。

## 不采纳（镜像里有，但会回退 waw）

协议号改回 5、去掉 `shellSet` 与逐命令 `shell`、去掉 Windows 进程树 / `armCancel` / Job Object、e2e 去掉 `.exe`、`build.ps1` 改写、`.github/workflows/ci.yml`（本仓库按 Q 决策没有 CI）、`scripts/verify-macos.sh`（校的是镜像自己的根目录布局与 `install.sh`，waw 没有这两样）。

## 影响面与回滚

- 只动 `native/waw-remote-agent/` 与两个插件文件；不触碰协议、shared-types、宿主路由。
- 行为差异面：macOS（新增）、Windows SSH 调用（不再带 ControlMaster 选项、askpass 改 `.cmd`）、`dist/` 里不带后缀那份的含义。Linux 完全等价。
- 回滚：`git revert` 单次提交即可（`stray_unix.go` 也随之恢复）。

## 验证

1. `go vet ./...` + `go test ./...`（含新的 `stray_ps_test.go`）。
2. 交叉编译 `darwin/amd64`、`darwin/arm64`、`linux/amd64`、`windows/amd64` —— 证明 macOS 分支真的能编译。
3. 实跑 `./build.sh --all`，确认产出六个带后缀文件 + 本机目标的无后缀副本。
4. `pnpm --dir desktop/agent-desktop test -- remote-bridge`（新增三条用例）。
5. `node scripts/check-boundaries.mjs` + 改动文件的 eslint / prettier（`--end-of-line auto`）。
6. 镜像侧：改完 waw 后再跑 `sync-from-web-agent.sh`（需先修它 `read` 的 CRLF 问题，见「结果」），让镜像回到投影状态。

## 结果（2026-11-26）

- Go：`go vet ./...` 无输出；`go test ./...` 全绿（新增两条 `findStrayPIDsFromPS` 用例）。
- 交叉编译通过：`darwin/amd64`、`darwin/arm64`、`linux/amd64`、`windows/amd64` 四个目标均产出二进制（darwin 分支只在 macOS 上编译，交叉编译是唯一本机可做的验证；实机 `ps` 行为未验证）。
- `./build.sh --all`：六个目标 + 本机 `dist/waw-remote-agent.exe` 副本，正常。
- 插件：`pnpm --dir desktop/agent-desktop test -- remote-bridge` 通过（三条新用例一起跑）。
- 边界与 lint：`check-boundaries.mjs` 无新增（1578 文件、基线 0）；改动文件 eslint 通过。`remote-bridge.mjs` 在 HEAD 就不符合 prettier（5 处既有行，与本改动无关），新增代码本身是格式化的 —— 只格式化自己的改动，不重排既有行。
- 桌面壳全量 `pnpm test`：125 文件 / 929 用例通过。
- 镜像仓库未改动，两个原因：
  1. `sync-from-web-agent.sh` 在本机（`core.autocrlf=true`）会把清单行读成带 `\r`，所有文件都报 `missing source`；要跑得先在 POSIX 检出上执行，或先修该脚本的 `read`。
  2. 更实质的一条：镜像不只是文件投影，它有自己的一套 harness —— `test/remote-bridge.test.mjs`（`node --test test/`）与 `install.sh` 里的二进制发现，都写的是 **旧版 bridge 的导出**（`normalizeRemoteOs` / `hostTargetPlatform` / `extrasDirs` / `resolveLocalBinary`）。waw 现在的 `remote-bridge.mjs` 把这些拆去了 `remote-os.mjs` / 宿主侧，并改用 `binaryNamesFor`。所以「从 waw 重建镜像」= 同步文件 + 重写镜像的测试与安装脚本 + 更新清单（补 `remote-os.mjs`、`shell.go`、`stray_windows*.go` 等上游有、清单没列的文件）+ 处理档案里那份旧 patch。这是另一件独立的事，未在本轮做。

## 镜像重建（2026-11-26，后续单独完成）

镜像仓库 `waw-plugin-remote-agent` 已按本页结论重建，提交 `32734f8`（`2cabe39..32734f8`，已推送），作为 waw `d53372bd` 的逐字节投影；随后的 `build.ps1` 对齐（waw `ada8389f`）已再次同步为镜像 `64a0a3f`。

- 文件：6 个运行期 `.mjs` 与 `native/waw-remote-agent/` 全部 Go 源码/测试/构建脚本按 `scripts/sync-manifest.txt` 同步；`remote-rpc.test.ts`、`remote-status.test.ts`、`macos-cross-platform-support.patch`、`BINARY-README.md` 删除。
- 镜像自有件重写：`install.sh`（按宿主机选 `WAW_REMOTE_AGENT_WIN_BIN`/`_BIN`；仓库 `dist/` 产物不再当成「装好就能用」，改为打印 `export` 或复制进 extras 的指引）、`scripts/sync-from-web-agent.sh`（CRLF 容忍、copy 模式失败退出非零、`--check` 双向检查漏登记）、`test/`（remote-os 规则、协议号、SSH 控制套接字、镜像不变量）、`scripts/verify-macos.sh`、`.github/workflows/ci.yml`（Windows 上 Go 步骤用 bash，`go vet` 失败不再被测试通过掩盖）、README、`package.json`（`upstream.commit: d53372bd`）。
- 验证：镜像内 `node --test test/` 20 通过；`sync --check` 报 up to date；`bash -n` + `node --check` 全过；`go vet`/`go test -count=1` 通过；`install.sh` 在隔离 `TUI_CONFIG_DIR` 下复制 6 个文件并给出二进制指引；copy 模式在源缺失时以 1 退出；`--check` 对上游新增未登记文件报错（用临时上游副本验证）。
- 交叉审查（4 路复核 + 逐条反驳）确认并已修：`install.sh` 误报仓库 `dist` 可用、环境变量按目标 OS 选错、`--build` 提示缺 `.exe`、测试里的同模块自证（`PS_PRELUDE`）、ControlPath 用例在真实文件系统外 `mkdir`、协议号正则未匹配时 `Number(undefined)` 也能相等、copy 模式不传失败、`--check` 只看一个方向、grep 里 `\r` 不是转义。
- 未在镜像修（属上游、改了会破坏投影），留作 waw 侧的独立改动。其中第 1 条已在随后一轮完成：
  1. ~~`native/waw-remote-agent/build.ps1` 与 `build.sh` 不对齐~~ —— 已修（独立提交）：`build.ps1` 现在自己探测宿主 GOOS/GOARCH、支持 `-All` 与 `WAW_REMOTE_TARGETS`（去空白/丢空段，与 `build.sh` 一致）、不再用 `$IsWindows` 判断（PS 5.1 走 `$env:OS` 兜底），无后缀产物固定为本机目标。随之改的还有：`build.sh` 补目标校验与同样的去空白；`agent-service` 的上传解析改认 `waw-remote-agent-linux-amd64`（无后缀那份只在 linux/amd64 宿主上才等同，macOS 上是 Mach-O），`$env:GOOS` 不再参与选目标；`remote-bridge.mjs` 的 Windows 分支把无后缀 `.exe` 限定在本机同名目标（Windows on ARM 上它是 arm64）；`scripts/smoke-remote-agent.sh` 改挂 Linux 目标产物并固定 `--platform linux/amd64`；`.ps1` 文件改带 BOM（`.editorconfig` 的 `[*.ps1] charset = utf-8-bom`）—— 否则中文注释在 CP936 的 Windows PowerShell 5.1 下会被 ANSI 解码吞掉换行、整段代码变成注释。
  2. POSIX 侧 `armCancel` 是空实现：`exec` 超时只杀掉直接子进程（`bash`），孙进程可能继续持有 stdout 管道。Windows 侧已有 `taskkill /T /F` + Job Object。
  3. `go vet`/`go test` 可能按 `-mod=mod` 重写 `go.mod` 的 `// indirect`（历史上发生过一次），镜像 README 已写明「跑完 Go 命令先 `sync` 再提交」。
