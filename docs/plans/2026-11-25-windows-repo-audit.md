# 全仓 Windows 适配性审查（2026-11-25，实机）

> 范围：整个仓库（services / packages / web / tui / native / scripts / desktop）。
> 前序文档：`docs/plans/2026-11-25-desktop-windows-compat-review.md`（只覆盖 desktop 及其依赖）。
> 环境：Windows 11 Pro 26300、Node 26.13.1、pnpm 11.15.1、Go 1.26、pwsh 7.7。
> 方法：6 个静态审查员按子系统扫描 → 每条发现由独立 agent 对抗复核（要求它去读依赖源码、跑最小复现）→ 关键 P0/P1 再由主会话逐条回读代码确认。下表「验证」列标注证据级别。

## 一、实跑结果（本机 Windows）

先 `pnpm build` 补齐产物（`@waw/logger` dist、两份 Prisma 客户端）后：

| 命令                                        | 结果                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------- |
| `pnpm typecheck`                            | **10/10 包全绿**（未 build 前 gateway/auth/agent 的 102 条报错全部是缺产物） |
| `pnpm lint`（含边界检查）                   | 全绿，扫描 1568 文件，基线 0 新增 0                                          |
| `--filter @waw/gateway test`                | 7/7 文件通过                                                                 |
| `--filter @waw/auth-service test`           | 3/3 文件通过                                                                 |
| `--filter @waw/web test`                    | 62/62 文件、385/385 用例通过                                                 |
| `--filter @waw/llm-compat / plan-core test` | 179 / 23 通过                                                                |
| `--filter @waw/agent-service test`          | 109 通过 / 6 文件 18 用例失败（见下）                                        |
| `--filter @waw/tui test`                    | 2589 通过 / 40 用例失败（全部测试可移植性）                                  |
| `--dir desktop/agent-desktop test`          | 904 通过 / 5 失败（`remote-exec.test.ts` 调 `/bin/sh`）                      |

agent-service 的 18 条失败：15 条是测试自身写死 POSIX 路径 / 断言 LF / 断言 JSON 里未转义的反斜杠 / 依赖家目录无全局 CLAUDE.md；**3 条命中真实产品缺陷**——`apply-patch.tool.test.ts` 的 Codex 补丁用例（Windows 上 `isError:true`）与两个 `after\r\n` 断言（CRLF），`code-guard-hooks.test.ts` 的 `'skip'` vs `'pass'`（绝对路径被误判为根外）。

## 二、P0（Windows 上功能不可用或安全问题）

| #   | 位置                                                   | 现象                                                                                                                                                                                                                                                                                                                        | 修复                                                                                                            | 验证                                                                                                                  |
| --- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | `services/gateway/src/shared/serve-web.ts:43-50`       | `onRequest` 里 `resolve(root, rel)` 在 win32 会把 `/C:/…`、`//server/share/…`、`\\?\…` 还原成绝对路径；`relative()` 跨盘返回绝对路径，既不以 `..` 开头也不含 `..` 段 → 守卫放行。该 hook 早于 Nest 鉴权，`reply.send(createReadStream(file))` 直接吐文件。**未登录可读本机任意文件**（gateway 监听 0.0.0.0:3000 且开 CORS） | 判越界时先拒 `isAbsolute(relToRoot)`；或解码后拒绝反斜杠/盘符前缀，改用逐段校验                                 | 主会话 Node 实测四种输入全部 `PASSES-GUARD=true`；复核 agent 用真实 Fastify 5 复现 200 + 文件内容                     |
| 2   | `packages/dev-runtime/src/postgres.ts:58-69`           | `EmbeddedPostgres` 未传 `initdbFlags`，Windows 上 initdb 取 ANSI 代码页（英文系统 → WIN1252）建库，中文/emoji 写入报 `22P05`；集群已建好不会自愈                                                                                                                                                                            | `initdbFlags: ['--encoding=UTF8','--locale=C']`；启动前 `SHOW server_encoding` 非 UTF8 时明确提示重建 `.waw/pg` | 复核 agent 用同一 initdb 命令行实测 `server_encoding=WIN1252`，INSERT 中文+emoji 复现 22P05；主会话确认代码未传 flags |
| 3   | `native/bdy-core/internal/bdynd/timeline/layout.go:54` | `ObjectPath` 直接把 `oid` 拼进文件名，而 oid 形如 `sha256:<hex>`（`object.go:13`、`git_timeline.go:68` 的 `git:<sha>`），节点块名同族。Windows 文件名禁 `:` → 写入变成 NTFS ADS（只生成基础文件），`os.Rename` 报「参数错误」。**快照/回溯/网盘拉取/合并下载在 Windows 全断**                                               | oid 与 blockID 统一做文件名安全编码（`:`→`_`），对象按 hash 分片                                                | 复核 agent 在 Windows 实测 WriteFile 落 ADS、Rename 失败；主会话确认 oid 前缀                                         |

## 三、P1（可用但会丢数据/留孤儿/静默降级）

| #   | 位置                                                                                                                 | 现象                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `services/agent-service/.../tools/host/apply-patch-text.ts:43`（TUI 同源 `tui/src/agent/tools/apply-patch-text.ts`） | `base + '/'` 前缀判定在 win32 恒假 → Codex 格式补丁 100% 报 `patch path escapes workspace`；实测 `apply-patch.tool.test.ts` 直接失败                                               |
| 2   | 同上文件 `:62-68`                                                                                                    | hunk 用 `\n` 拼上下文再 `indexOf`，CRLF 工作副本多行匹配必失败；命中时写回改行尾（git diff 整文件）                                                                                |
| 3   | `services/agent-service/src/workflow/worker/spawn-workflow-worker.ts:107-120`                                        | 取消/超时只 `child.kill()`，Windows 上 TerminateProcess 不级联 → pwsh/node 子树成孤儿并继续写 run 目录；同仓 `shared/run-shell.ts:195-216` 已有 `taskkill /T /F`                   |
| 4   | `services/agent-service/src/business/remote/ssh-remote.service.ts:43-44`                                             | win32 把 `.exe` 排在同名无后缀之前，scp 上传同一个 bin 到 Linux 远端 → `Exec format error`，远程工具全挂                                                                           |
| 5   | `scripts/win/run-hidden.vbs:4-5`                                                                                     | 写死 `D:\gitRepo\web-agent` 与 `C:\nvm4w\nodejs\node.exe`（均已不存在）→ 计划任务 `WAW-Agent-Stack` 静默不启动；`//B` 吞掉错误                                                     |
| 6   | `packages/dev-runtime/src/ports.ts:9` + `proxy.ts`                                                                   | 探活只绑 127.0.0.1，Windows 允许 0.0.0.0 占用下再绑回环 → 误判空闲；反代 `listen` 无 error handler → `start:local` 崩溃并留下已拉起的子进程                                        |
| 7   | `tui/src/agent/tools/desktop/fs.ts:260-263`                                                                          | 根保护用 `resolved.path === base` 逐字符比较，`resolve()` 保留调用方大小写 → 传 `d:/workspace/waw` 即可递归删工作区根                                                              |
| 8   | `tui/src/agent/shell-target.ts:119-122`                                                                              | 默认 `pwsh.exe` 无存在性探测/回退；Win11 只自带 powershell 5.1，未装 PS7 的机器上所有命令类工具 ENOENT                                                                             |
| 9   | `tui/src/agent/tools/desktop/code.ts:119`                                                                            | 命令名被 `shellQuote` 成 `'codemap'`，pwsh 下引号首 token 是字符串表达式 → ParserError，structure/deps/importers/diff 全失败                                                       |
| 10  | `native/bdy-core/internal/bdynd/git_events.go:121,142`                                                               | hook 脚本里 `%q` 嵌入反斜杠路径，`for f in "$hook".bdynd-original*` 在 Git Bash 不展开 → 用户原有 hook 被备份后静默失效                                                            |
| 11  | `native/bdy-core/internal/bdynd/timeline/db.go:34`                                                                   | SQLite `file:` DSN 未转义：目录名含 `#` 时索引落到别处、工程被判重新导入（Linux 同样中招）                                                                                         |
| 12  | `web/src/lib/normalize-markdown.ts:407`                                                                              | 全局把 `\n` `\t` `\r` 还原成控制字符（含代码块）→ Windows 路径被改写：`D:\repo`→`D:epo`、`D:\node_modules` 断行                                                                    |
| 13  | `web/src/components/DirectoryPicker.tsx:86,120` + 后端 `workspace-fs.service.ts:116-119`                             | 面包屑按 `/` 拆分；后端父级用 `sep + parent` 拼出 `\D:` → 工程树「打开项目」不能向上、不能跨盘                                                                                     |
| 14  | `scripts/win/waw-service.mjs:143-155`                                                                                | `decodeURIComponent` 无 try/catch（`GET /%` 即让唯一入口进程退出）；`startsWith(WEB_DIST)` 无分隔符边界且解码出反斜杠 → 越界到同级 `dist*`；read stream 与 listen 无 error handler |
| 15  | `desktop/vscode/src/vs/platform/webAgent/node/webAgentProcess.ts:353-362`（**待核实**）                              | dispose 只 `SIGKILL` 直属进程，子进程里再拉起的 pwsh/worker 成孤儿；同仓其它位置均已改树杀                                                                                         |

## 四、P2

Windows 专属：`services/{gateway,auth-service,agent-service}/package.json` 的 `PORT=…` 前缀（cmd.exe 下报「'PORT' 不是内部或外部命令」）；`code-guard-hooks.ts:188` 手拼 `${root}/` 前缀 → 绝对路径写入时语法/行数 hook 静默跳过；`workspace-settings.service.ts:49-55` 与 `cli/shell-policy.ts:41-46` 的 `startsWith(r+sep)` 大小写敏感；`workspace-fs.service.ts:116-119` 的父级计算；`llm-compat/src/debug/sse-capture.ts:8` 默认 `/tmp` → 落到 `<盘符>:\tmp`；`scripts/version.mjs:136` Cargo.lock 正则只认 LF；`native/bdy-core/internal/config/config.go:189-192` 的 0600 在 Windows 无效（Node 侧已有 icacls）；`native/waw-remote-agent/shell.go:196-207` 未设 `$OutputEncoding`（PS5.1 管道给原生命令时中文变 `?`）；`daemon.go:269-275` 的 /proc 清扫；`snapshot_manifest.go:229` 未校验 Windows 非法名/保留名/大小写冲突；`web/src/services/upload.ts:21` 依赖 `crypto.subtle`（非回环 HTTP 下附件上传全失败）；`tree-display.ts:5-7`、`WorkspaceProjectModal.tsx:24`、`SidebarSessionChrome.tsx:293` 的路径比较/取 basename。

与平台无关但顺带发现：`services/gateway/src/business/upload-cache.ts:60` 每次只写单条并把其它附件的快照覆盖掉（MinIO 模式下历史附件永久 400）；`services/auth-service/src/config/config.ts:30-33` 的 `.env` 回退算错一级；附件 chip 直接 `<a href>` 打开受 JWT 保护的 `/api/uploads/:id/content`，点击必 401。

## 五、复核为误报 / 已修（不要动）

- `tui/src/host/workspace-path.ts` 不认 `~\`：桌面三个入口都先拒反斜杠/盘符，正常 UI 到不了该函数。
- `packages/dev-runtime/src/processes.ts:146` 的 5s 兜底 taskkill：唯一调用点随后就 `process.exit`，定时器已销毁；`stop:local` 不走这里。
- `scripts/win/waw-service.mjs:181` 只杀直属子进程：bdy-core 读到 stdin EOF 会自退，正规停止路径本来就 `taskkill /T /F`。
- 桌面安装链、pnpm 打包、fs-path、code-oss-dev.ps1、webAgentProcess 结算、fsWorkspaceTools 大小写、run-shell abort、插件路径等上一轮已修项，本轮复核仍在。

## 六、建议修复顺序

1. **P0-1 网关路径逃逸**（安全，改动小，先加单测）。
2. **P0-2 Postgres 编码**（新建 Windows 集群即中招，改一行 + 启动自检）。
3. **P0-3 bdy-core 文件名编码**（工程树 Windows 链路的前提）。
4. P1 的补丁/进程树/远程三件（agent-service 侧，和 Windows agent 体验直接相关）。
5. `run-hidden.vbs` 与 `waw-service.mjs`（Windows 单机入口可用性）。
6. tui 的 fs 根保护、pwsh 回退、code::map；web 的 markdown/目录选择器。
7. P2 与测试可移植性（写死 POSIX 路径的用例按平台 `skipIf`）。

## 七、修复记录（2026-11-25，已落地并提交：3d083e80 + 测试修复提交）

规模：**127 个文件修改 + 30 个新增**（+2724 / −602）。修复按 7 个区域并行执行，每区由独立 agent 对抗复核，复核后统一回修一轮（复核抓出 5 处「假绿」：只在 Linux 分支成立的断言、把 `--locale=C` 误扩散到 Linux 的回归、部署脚本里失效的 sed、远端二进制环境变量回归、非真正级联的树杀）。

### P0（三条全部闭环）

| #   | 改动                                                                                                                                                                                                                                                                                                                                               | 验证                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `gateway/src/shared/serve-web.ts`：`decodeURIComponent` 包 try/catch（返回 404 而非抛错）；解码后拒绝 `\`、`\0`、`//` 前缀与盘符前缀；越界判定加 `isAbsolute(relToRoot)`                                                                                                                                                                           | `test/serve-web.test.ts` 新增盘符、UNC（含 `%5C%5C`）、`%2e%2e%2f` 与真实跨盘（单盘环境自动跳过）用例；主会话真实 Fastify 复测原四种逃逸输入全部 404 |
| 2   | `dev-runtime/src/postgres.ts`：导出 `pgInitdbFlags(platform)`（固定 `--encoding=UTF8`，仅 win32 追加 `--locale=C`）、`embeddedPostgresOptions()`、`isUtf8ServerEncoding()`、`recreateClusterCommand(dir, platform)`（Windows 给 `Remove-Item -Recurse -Force`）；每次启动都 `SHOW server_encoding`，非 UTF8 时告警并给重建命令（老集群也能被发现） | `packages/dev-runtime/test/` 新增 flags 组合、win32/linux 分支、重建命令文案用例；Linux 分支未传 `--locale=C`（复核发现的回归已回修）                |
| 3   | `bdy-core/internal/bdynd/timeline/layout.go`：`LocalFileName(id)` 把 `: / \` 统一换成 `_`，`ObjectPath` 改用它；保留 `LegacyObjectPath`，读侧（`ReadContentObject`、`Store.LocalObjectPath`、`LoadConversationJSON`、netdisk 上传）优先新名、回落旧名 —— Linux 既有仓库不受影响                                                                    | `local_name_test.go` 覆盖 `sha256:…`/`git:…`；`go -C native/bdy-core test ./...` 全绿                                                                |

### P1（15 条全部落地）

| #   | 改动                                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–2 | `agent-service/tools/host/apply-patch-text.ts`（TUI 同源 `tui/src/agent/tools/apply-patch-text.ts` 同步）：越界判定改用 `isPathInsideRoot`；新增 `detectDominantEol`，按 CRLF / 裸 LF 计数决定匹配与写回行尾              |
| 3   | `workflow/worker/spawn-workflow-worker.ts`：`killProcessTree` 在 win32 走 `taskkill.exe /PID <pid> /T /F`（`windowsHide: true`），失败回落 `child.kill`；新增 `test/spawn-workflow-worker.test.ts`                        |
| 4   | 新增 `business/remote/remote-agent-binary.ts`：本机 spawn 优先 `.exe`；上传到 Linux 远端固定无后缀（`WAW_REMOTE_AGENT_LINUX_BIN` 覆盖，`.exe` 不再冒充）；仓库根靠 `pnpm-workspace.yaml` + `native/` 锚定                 |
| 5   | `scripts/win/run-hidden.vbs`：仓库根从 `WScript.ScriptFullName` 推导；node 依次找 `%ProgramFiles%\nodejs`、`%ProgramFiles(x86)%\nodejs`、PATH；错误写 `logs\win\run-hidden.log`                                           |
| 6   | `dev-runtime/src/ports.ts` + `proxy.ts`：探活同时看 `0.0.0.0` 与回环；proxy `listen` 加 error handler，失败时回收已拉起的子进程并以非零码退出                                                                             |
| 7   | `tui/src/agent/tools/desktop/fs.ts`：根保护改 `relative(resolve(root), resolve(target)) === ''`（大小写/斜杠安全）                                                                                                        |
| 8   | `tui/src/agent/shell-target.ts`：`pickWindowsShell` 用 `readdirSync` 探测（能看见 App Execution Alias），回退 pwsh → powershell 5.1 → cmd，结果按 PATH 缓存                                                               |
| 9   | `tui/src/agent/tools/desktop/code.ts`：命令统一经 `buildCodemapCommand`，pwsh 下用调用运算符 `& 'codemap' …`                                                                                                              |
| 10  | `bdy-core/internal/bdynd/git_events.go`：hook 备份/恢复不再依赖 `for f in "$hook".bdynd-original*` 的 glob 展开                                                                                                           |
| 11  | `bdy-core/internal/bdynd/timeline/db.go`：SQLite `file:` DSN 转义 `#` 与 `%`（Linux 同样受益）                                                                                                                            |
| 12  | `web/src/lib/normalize-markdown.ts`：`unescapeLiteralControlChars` 增加 `isPathEscape` —— 保护盘符、UNC 与相对反斜杠路径，遇到中文正文即停止                                                                              |
| 13  | `web/src/components/DirectoryPicker.tsx` + `workspace-fs.service.ts`：新增可编辑绝对路径输入（回车跳转）+ 盘符面包屑；后端父级改用 `path.dirname`（根返回 null）、默认落到当前盘根、子项判定归一尾分隔符                  |
| 14  | `scripts/win/waw-service.mjs` + 新增 `static-path.mjs`：非法百分号编码返回 400 而不是崩进程；静态文件判定改用 `path.relative` + `isAbsolute` + 分隔符边界；读流/listen 均有 error handler，起不来时退出码 1               |
| 15  | `desktop/vscode/.../webAgentProcess.ts`：`killChildTree()`（`taskkill /T /F`）；dispose 在 win32 且 `activeRuns > 0` 时立即树杀；pending 改 `{resolve, reject}` 以便失败可见；测试注入 `platformIsWindows` / `killTreeFn` |

### P2 与平台无关项

- **脚本/构建**：三个服务 `package.json` 去掉 POSIX `PORT=…` 前缀（新增 `package-scripts.test.ts` 守住）；`scripts/version.mjs` 的 Cargo.lock 正则改 `\r?\n` 并保留原行尾（新增 `scripts/lib/version-manifests.mjs` 与 `scripts/test/`）；新增 `.gitattributes`（`*.sh`、`.husky/*` 固定 LF）；`.gitignore` 增 `*.exe`。
- **路径判定统一**：`code-guard-hooks.ts`、`workspace-settings.service.ts`、`cli/shell-policy.ts` 全部改用 `isPathInsideRoot` / `normalizeRootPath`（win32 大小写不敏感），不再手拼 `${root}/`。
- **Go 侧**：`config.go` 保存后追加 `restrictToCurrentUser`（win32 走 `icacls`，POSIX 走 chmod，拆 `perms_windows.go` / `perms_other.go`）；`waw-remote-agent/shell.go` 补 `$OutputEncoding` + `InputEncoding`；`daemon.go` 的 /proc 清扫拆到 `stray_unix.go` / `stray_windows.go`，Windows 用 tasklist 过滤镜像+命令行，并给 worker 挂 KILL_ON_JOB_CLOSE 的 Job Object；`snapshot_manifest.go` 校验 Windows 非法名/保留名/大小写冲突。
- **Web**：新增 `web/src/lib/sha256.ts`（`crypto.subtle` 缺失时的纯 JS 分块回退），`upload.ts` 改用它；新增 `web/src/lib/fs-path.ts` 与 `AttachmentChip.tsx`；`tree-display.ts`、`WorkspaceProjectModal.tsx`、`SidebarSessionChrome.tsx` 的路径比较/取 basename 走统一函数（Windows 反斜杠）。
- **平台无关三 bug**：`gateway/business/upload-cache.ts` 写快照先合并磁盘已有记录（原实现每写一条就覆盖其它附件的快照），rename 失败退化为原地覆写；`auth-service/config/config.ts` 的 `.env` 回退改以服务根为基准（原来算错一级）；附件 chip 改为带 Bearer 取 blob 再预览/下载（原来 `<a href>` 直连受保护接口必 401，且用同步 `window.open('')` 占位避免弹窗拦截）。

### 测试可移植性

写死 POSIX 路径 / 断言 LF / 断言 JSON 未转义反斜杠 / 依赖家目录无全局 CLAUDE.md 的用例，统一改为按平台分支或 `skipIf`。`desktop/agent-desktop` 的 `remote-exec.test.ts` 在 win32 改用 powershell。

补充（提交后复跑发现）：上一轮的「全绿」是从 Git Bash 启动时得到的——那一层的 PATH 自带 Git `usr/bin`，掩盖了另一类可移植性问题：

- `run-shell-watch.test.ts` 用 `tail -f` 制造长驻命令；PowerShell 启动时找不到 `tail.exe`，命令立即退出，断言不到 `timedOut`。win32 改用 pwsh 的 `sleep` 别名（→ `Start-Sleep`，`isWatchCommand` 同样识别）。
- `workspace-changes/local.test.ts`、`tracker.test.ts` 用 `printf … > f && rm g` 写夹具，经 `exec` 走的是 cmd.exe，`printf` 不存在。改为通过 tui 自身的 `runShell`（Windows 上是 pwsh）执行，win32 用 `Set-Content` / `Remove-Item`。
- `workspace-changes/remote.test.ts` 探到了 Git 的 `sh.exe`，但非登录 `sh -c` 不会把 `<git>/usr/bin` 加进 PATH，`mkdir`/`rm` 报 `command not found`（`printf` 是内建所以看着像「部分可用」）。现在给探测到的 sh 前置它自己的 bin 目录，并用一次能力探测（`mkdir`/`printf`/`rm`）决定启用还是跳过。
- tui 的 vitest 未设单测上限，默认 5s 在 `pnpm -r` 全包并行时被 CPU 争用打穿（失败点恰好停在 5006ms）；`tui/vitest.config.ts` 把 `testTimeout` / `hookTimeout` 提到 30s。

修完后**从 PowerShell（不含 Git Bash PATH）**重跑 `pnpm test`：agent-service 116 文件 / 714 通过、tui 280 文件 / 2647 通过（34 跳过），全仓 exit 0。

### 最终验证矩阵（合并树，Windows 11 实机）

| 命令                                                                           | 结果                               |
| ------------------------------------------------------------------------------ | ---------------------------------- |
| `pnpm build` / `pnpm typecheck` / `pnpm lint`（含边界）                        | 全部 exit 0，边界基线 0 新增       |
| `@waw/gateway` / `@waw/auth-service`                                           | 9 文件 / 5 文件全通过              |
| `@waw/agent-service`                                                           | 116 文件、714 用例全通过           |
| `@waw/web`                                                                     | 67 文件、422 用例全通过            |
| `@waw/tui`                                                                     | 280 文件，2647 通过 / 34 跳过      |
| `@waw/llm-compat` / `@waw/plan-core` / `@waw/dev-runtime`                      | 23 文件 181 用例 / 2 文件 / 全通过 |
| `go -C native/bdy-core test ./...`、`go -C native/waw-remote-agent test ./...` | 全 ok                              |
| `pnpm --dir desktop/agent-desktop test` / `build`                              | 124 文件 909 用例 / 构建通过       |

**浏览器实机验证**（项目铁律，`pnpm start:local` 8787 + 无头 Chrome/CDP，注入 `localStorage['waw.auth']`）：`/trees` 正常渲染；「打开项目」弹窗 480×433 @ (472,186)，`scrollHeight` 未溢出视口（1424×805）；新增路径输入框占位符「输入绝对路径后回车，如 D:\work\project」完整可见；输入 `D:\workspace\waw` 回车后面包屑变为 `D:\ > workspace > waw`，列出真实目录，「↑ 上级」可用 —— 跨盘/绝对路径入口与向上导航在 Windows 上成立。验证后已 `pnpm stop:local`，8787/18000/18001/18002/18173 端口全部释放，无残留 node/postgres 进程。

## 八、修复记录（2026-11-27，内置工具 Windows 适配复审）

> 第二轮审查只问一件事：模型实际会调用的 40+ 内置工具，在这台只装了 PowerShell 5.1 的 Win11 上能不能用。方法同上：静态审查 → 4 维 finder → 每条发现由独立 agent 对抗反驳（跑真实 spawn / 真实字节复现）→ 主会话修确认项。

| 级别           | 问题                                                                                                                     | 改动                                                                                                                                                                                                                                                                                                     | 验证                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| P0             | agent-service 默认 `pwsh.exe` 无存在性探测；Win11 只自带 powershell 5.1 → 所有命令类工具 ENOENT（TUI 侧已于 P1 #8 修过） | 新增 `shared/windows-shell.ts`：`readdirSync` 探测（能看见 App Execution Alias）→ pwsh → 内置 5.1；`shellKindHint()` 让模型看到真正会跑的 shell（5.1 不支持 `&&` / 三元 / `??`）；pwsh 包裹补 `$ProgressPreference='SilentlyContinue'`（5.1 把「Preparing modules for first use」写成 CLIXML 到 stderr） | `test/run-shell-win32.test.ts` 实跑 5.1（中文 UTF-8、stderr 为空）；提交 `f4b4e512`    |
| P0             | `web::fetch` 走裸 `curl`，5.1 里那是 `Invoke-WebRequest` 别名，`-sS -L --max-time` 全不认                                | 两包各加 `curlBinary()`，win32 用 `curl.exe`（System32，Win10 1803+）                                                                                                                                                                                                                                    | 单测 + smoke                                                                           |
| P1             | cmd 兜底缺 `windowsVerbatimArguments`：libuv 把 `"C:\a b\x"` 转义成 `\"…\"`；补上后发现 `/s` 还会剥掉命令自己的首尾引号  | cmd 分支 verbatim + 命令整串套一层引号（与 Node `shell:true` 同形，`/s` 剥的就是这层）；TUI 同步                                                                                                                                                                                                         | 实跑用例：「带空格的引号路径」与「以引号路径开头」                                     |
| P1             | apply_patch 一律按 UTF-8 读写：GB18030 先解成 U+FFFD 再写回 = 毁掉全文；UTF-16 永远匹配不到 hunk                         | 新增 `text-file-encoding.ts`（两包各一份，见 `docs/architecture.md` §2.1 重复表）：UTF-8 / UTF-8 BOM / UTF-16LE/BE 能往返就保留编码与 BOM；GB18030、无 BOM UTF-16、二进制明确拒绝并带文件名；`TextDecoder` 加 `ignoreBOM` 保住双 BOM 文件的正文                                                          | 两包各 7 条编码用例（BOM / 双 BOM / LE / BE / GB18030 拒绝 / NUL 拒绝 / 错误点名文件） |
| P1             | agent-service `fs::remove` 的根保护是 `===` 逐字符比较（TUI 早已改 `relative`）                                          | `resolve-execution-roots.ts` 新增 `isSamePath`（`relative(a,b) === ''`，win32 大小写/分隔符安全）                                                                                                                                                                                                        | `test/workspace-fs-remove.test.ts`（根/带尾分隔符/win32 盘符大小写/子路径仍可删）      |
| P1（复审追加） | TUI 的 `detached: true` 在 Windows 上让 cmd 拉起的外部程序（git / node / where）stdout 全空，内建 `echo` / `type` 正常   | 仅 POSIX 传 detached；Windows 树杀本来就走 `taskkill /T`，不依赖进程组                                                                                                                                                                                                                                   | 「以引号路径开头」用例在 cmd 下断言真实 stdout（去掉该修复即失败）                     |

P2（同日接着修完）：win32 shell 黑名单覆盖缺口 —— `Remove-Item -r` / `ri`、`Format-Volume`、`Clear-Disk`、`takeown`、无 `/q` 的 `del /s`。整行 glob 表达不了「参数在任意位置」，两包各加一层 `matchBuiltinDestructiveRule`（按 `;` / `&&` / `||` / `|` / 换行切段，只看每段**第一个词**）：递归删除动词 + `-r`…`-Recurse` / `/s` / `-rf` / `--recursive`、磁盘类 cmdlet（`Format-Volume` / `Clear-Disk` / `Initialize-Disk` / `Remove-Partition`）、`takeown`，命中记 `builtin:*` 走同一条 HITL 越权路径；`git rm -r --cached .`、`echo del /s /q x` 不误伤。TUI 的这条规则**不受** `shellPolicy.blacklist` 为空影响（此前开箱状态没有任何黑名单）。

实现后第三轮对抗复审（18 agent：3 维 finder + 逐条反驳，跑真实函数复现）确认 6 条，均已修：

1. 包装里的脚本原来「只剥不切」：`pwsh -Command "cd x; Remove-Item -Recurse C:\tmp"` 剥完只看得到 `cd` → 剥出的原文**再切一次段**（包装最多剥两层）。
2. `splitShellSegments` 把落单的 `'` 当开引号：cmd 路径 `C:\Users\O'Brien && del /s /q *` 整行被吞成一段 → 撇号总数为奇数时按字面字符处理（cmd 的语义），成对时仍当引号。
3. 包装标记只认裸 `-c`：`bash -lc` / `sh -ec` / `zsh -ic` 漏掉 → 接受 POSIX 短参数集合内的合并写法（`-ConfigurationName` 这类长参数不算），并补上 cmd 的 `/k`。
4. TUI 原来从 shell flavor 推规则族：`/config` 切到 cmd / Git Bash 后 flavor 是 `posix`，所有 win32 动词失效 → 规则族改按**宿主平台**（与 agent-service 一致），`evaluateShellPolicy` 新增 `family` 选项。
5. 动态注册工具（`shell::register`）命中黑名单只回 `isError`：`rm --recursive build` 这类原本能跑的命令被永久封死、用户没有越权入口（`sandbox::e2b` 同缺口）→ 抽出 `tools/host/shell-approval-result.ts` 统一回审批标记，`detectToolApproval` 的 shell 门改为**按 payload 认**（`'*'`，不再绑 `shell::exec`）。
6. 文档与工具描述过期：`/config` 面板没有黑名单项、「名单为空直接执行」也不再成立 → `docs/tui.md`、`docs/tui-implementation-map.md`、两包 `shell::exec` 描述按实际行为改写。

验证：`@waw/agent-service` 119 文件 771 通过 / 3 跳过；`@waw/tui` 281 文件 2701 通过 / 34 跳过；两包 `tsc --noEmit` 干净；改动文件 ESLint 干净；`check-boundaries` 1582 文件 0 新增；改动文件 prettier 干净。
