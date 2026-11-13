# WAW Desktop 稳定性审查（2026-11-09）

> 范围：`desktop/agent-desktop`（Tauri 2 壳 + React 前端）及其运行时后端 `tui/src/host/http-host.ts`（以下简称“宿主”）。
> 不在范围：`desktop/vscode`（上游 VS Code + webAgent 子树）、`desktop/backend`（尚不可运行的拆分快照）。
> 结论：**本审查只记录，不修改任何代码**（整改结果见第十节）。条目按“触发 → 现象 → 证据 → 等级”书写。
>
> 等级：**P0** 数据丢失或静默给出错误结果；**P1** 功能不可用且无提示；**P2** 可恢复的不一致、卡顿或竞态；**P3** 健壮性/维护风险。

## 一、进程与宿主生命周期

### A-01 系统 Node 版本没有校验，`node:sqlite` 直接把宿主按死（P0）

- 触发：机器上的 `node` 是 20/21，或 22.5–22.12（`node:sqlite` 仍需 `--experimental-sqlite`）。
- 现象：宿主启动即 `ERR_UNKNOWN_BUILTIN_MODULE` 退出；Tauri 只往 `tui-host.log` 写一行 `exited before listening`，随后窗口以 fixture 示例数据打开，看起来“能用”。
- 证据：`tui/src/local/meta-db.ts:7` 直接 `import { DatabaseSync } from 'node:sqlite'`；`tui/package.json` 的 `engines.node` 写 `>=20`；`tui_host.rs:186-196` 的 `find_node()` 只按固定路径/PATH 找 node，不读版本。
- 影响：换一台机器或 Node 被 nvm 切走就整机不可用，且没有前置提示。

### A-02 宿主依赖 devDependency（tsx），生产安装会缺件（P1）

- 触发：`pnpm install --prod`、清理 `node_modules`、或只拷贝 `dist`。
- 现象：`spawn_host` 找不到 `tui/node_modules/tsx/dist/preflight.cjs` 与 `loader.mjs`，退到 `pnpm --filter @waw/tui host`；该脚本本身也调用 `tsx`，仍失败。
- 证据：`tui/package.json` 的 `host` 脚本是 `tsx src/host/http-host.ts`，`tsx` 在 `devDependencies`；`tui_host.rs:202-235` 的三级回退全部依赖它。
- 影响：安装方式一变，桌面就只剩前端壳。

### A-03 桌面不是自包含产物：装到 `~/.local/bin` 仍绑死仓库（P1）

- 触发：仓库搬家、改名、删除，或把 `WAW` 二进制复制到另一台机器。
- 现象：找不到仓库根就 `note("repo root not found")` 后返回，窗口照常显示但没有宿主。
- 证据：`tui_host.rs:105-141` 的解析顺序是 `WAW_REPO_ROOT` → `~/.config/waw/desktop.json` → **编译期** `CARGO_MANIFEST_DIR` 上溯 → 可执行文件上溯；`scripts/install-local.sh` 只安装二进制与图标，不安装宿主与依赖。
- 影响：`~/.local/bin/WAW` 只是一个“需要源码树才能呼吸”的壳；换机/搬家后必须手工改配置。

### A-04 端口 5191 在四处硬编码，宿主却允许改（P1）

- 触发：设置 `WAW_TUI_HOST_PORT`（宿主支持），或该端口被别的实例/工具长期占用。
- 现象：Rust 仍只探 5191、前端仍只连 5191、Vite 代理仍只转 5191，宿主却监听在别的端口 → 桌面完全连不上。
- 证据：`tui_host.rs:31` 常量 `HOST_PORT: u16 = 5191`；`src/agent/tui-bridge.ts:47-54` 打包运行固定 `http://127.0.0.1:5191`；`vite.config.ts:11` 固定代理目标；`tui/src/host/http-host.ts:111` 读取 `WAW_TUI_HOST_PORT`。
- 影响：唯一的“可配置项”反而制造了不可用组合。

### A-05 端口被非宿主占用时静默降级到 demo（P1）

- 触发：5191 被其他程序监听，且 `/health` 不是本宿主的形状。
- 现象：`adopt()` 打印一行日志后返回，`ensure_running` 直接结束——**不换端口、不报错、不重试**；前端 `probeTuiHost()` 失败后停在 fixture 模式。
- 证据：`tui_host.rs:286-290`（`if listening() { adopt(app); return; }`）与 `269-283`（校验失败即 `false`）。
- 影响：用户看到的是一套“像真的”示例项目，实际没有任何后端。

### A-06 启动只 probe 一次；宿主晚到就永久失联（P0）

- 触发：宿主启动慢于窗口（`ensure_running` 12s 超时后返回）、首次 probe 瞬时失败、或 `VITE_DESKTOP_DEMO` 之外的任何早期失败。
- 现象：`probeTuiHost()` 返回 false 后 effect 直接 `return`：不 arm 健康检查定时器、不订阅事件流、`tuiLiveRef` 永远为 false。之后宿主就算起来了，页面也不会接上，直到整页重载。
- 证据：`src/store/provider.tsx:228-242`。
- 影响：这是“桌面偶尔像演示版”的最直接原因；只能重开窗口。

### A-07 宿主崩溃后没有任何自动重启（P1）

- 触发：宿主 OOM、插件把事件循环打死、`server.close`。
- 现象：Rust 只在 `setup` 里 spawn 一次；唯一的 `ensure_running` 调用点就是 `lib.rs:51`。前端 `forceReconnect()` 只重连 SSE，不会拉起新进程。单实例插件的第二次启动也只 focus 窗口。
- 证据：`src-tauri/src/lib.rs:47-51`、`31-37`、`158-165`；`src/agent/tui-bridge.ts:154-164`。
- 影响：一次宿主崩溃 = 本次使用结束，必须退出应用重开。

### A-08 Windows/macOS 上遗留宿主既不能接管也不能回收（P1）

- 触发：应用异常退出/被杀后留下宿主，用户重新打开应用。
- 现象：`is_host_process()` 在非 Linux 恒为 `false`，于是 `adopt()` 判定“不是我家的”，直接返回；因为端口已被占用，也不会 spawn 新宿主。应用连着旧进程，却**不拥有**它，退出时也不会结束它。
- 证据：`tui_host.rs:98-103`、`269-283`。
- 影响：旧代码版本可能长期服务；孤儿宿主会跨多次启动累积（虽然端口只允许一个）。

### A-09 Windows 上结束宿主不杀进程树（P1）

- 触发：正常退出应用。
- 现象：spawned 分支只 `child.kill()`（结束 node），bdy-core、MCP server、`shell::exec` 派生进程都不在 `taskkill /T` 的覆盖范围内；只有“接管的 pid”分支用了 `taskkill /T`（Windows 上又恰好走不到）。
- 证据：`tui_host.rs:381-401`（`#[cfg(not(unix))]` 分支仅 `let _ = child.kill();`）。
- 影响：后台任务、Go 子进程变孤儿；下次启动端口仍被占用（见 A-08）。

### A-10 接管的宿主若不是进程组组长，只能杀单个 pid（P2）

- 触发：宿主由用户手动 `pnpm --filter @waw/tui host` 启动（文档允许），随后被应用接管。
- 现象：`signal(-pid)` 作用于的是 shell/pnpm 的组或不存在，失败后回退 `kill(pid)`，宿主派生的 bdy-core/MCP 子进程存活。
- 证据：`tui_host.rs:326-336`。
- 影响：残留子进程持有文件锁/端口，下一次“同步进程超时”类问题更难恢复。

### A-11 退出时先 abort 运行、不等落盘就 exit（P0）

- 触发：跑着对话时关窗/退出（SIGTERM）。
- 现象：`feed.dispose()` 只 abort，不 await 每个 run 的 settle 与 `saveSession`；`http-host` 的 shutdown 在 `session.dispose()` 完成后直接 `process.exit(0)`。最后一轮的部分文本、`interrupted` 标记可能没写进 JSONL（虽然 `saveSession` 本身是 tmp+rename 的原子写）。
- 证据：`tui/src/feed/api-session.ts:413-437`（无 `state.done` 等待）；`tui/src/host/http-host.ts:407-411`；`tui/src/local/history.ts:200-207`。
- 影响：正常退出也可能丢最后一段；重启后 `repairStaleRuns` 只能把旧 header 标成 interrupted，已经丢的块找不回来。

### A-12 窗口创建被宿主启动同步阻塞最多 12 秒（P2）

- 触发：冷启动、`node_modules` 在慢盘、首次加载 tsx。
- 现象：`ensure_running` 在主线程轮询 `listening()`，窗口 `visible:false`，期间用户看不到任何东西；12 秒后才 show。
- 证据：`tui_host.rs:305-318`；`lib.rs:47-51`；`tauri.conf.json` 的 window `visible:false`。
- 影响：用户容易以为没启动而重复点击（单实例会吃掉第二下），体验上像“卡死”。

### A-13 二次启动只 focus，不检查后端（P2）

- 触发：宿主已死、用户点桌面图标“再打开一次”。
- 现象：单实例插件把请求转发给已有实例，只做 `show/unminimize/set_focus`，不触发 `ensure_running`。
- 证据：`src-tauri/src/lib.rs:31-37`。
- 影响：A-07 的恢复路径被堵死，用户必须显式退出再启动。

### A-14 `restart_app` 不先停宿主（P2）

- 触发：设置里切换硬件加速后“重启”。
- 现象：`restart_app` 直接 `app.restart()`，没有调用 `tui_host::stop`。Linux 上靠下次启动“接管”自愈；Windows 上因为 A-08 会留下不可回收宿主。
- 证据：`src-tauri/src/lib.rs:16-24`。

## 二、通信与事件流

### B-01 所有 HTTP 调用都没有超时（P1）

- 触发：宿主事件循环被同步工具/插件卡住，或 socket 处于半开状态。
- 现象：`post()` 与各 `fetch` 无限等待；`startTui` 的串行链（cancel → peek → new-session → workspace → model → reasoning → run）任意一步挂住，整条发送流程停在“生成中”，没有任何错误。
- 证据：`src/agent/tui-bridge.ts:92-116`（无 `AbortSignal.timeout`）；`src/store/api.ts:191-280`。
- 影响：无提示的永久挂起，用户只能强杀应用。

### B-02 SSE 重放不完整时客户端忽略 `gap`（P0）

- 触发：断线期间产生超过 2048 帧（环形缓冲上限），或宿主重启后 cursor 失效。
- 现象：宿主在连接首帧明确给出 `gap: true`，前端 `onmessage` 只读 `instance`/`lastEventId`，不读 `gap`，也不重载历史 → transcript 静默缺块，之后的内容接着错位追加。
- 证据：`tui/src/host/event-hub.ts:33, 140-142`；`tui/src/host/asset-routes.ts:169-178`；`src/agent/tui-bridge.ts:250-274`；`src/agent/tui-types.ts:254`（类型里根本没有 `gap`/`cursor`）。
- 影响：数据“看起来还在”，但已经和磁盘不一致；用户无法察觉。

### B-03 同一会话已有 run 时 `/run` 静默拒绝，HTTP 仍回 `ok:true`（P0）

- 触发：宿主里残留 controller（前一次 abort 未清、另一个窗口正在跑同一会话、或客户端重发）。
- 现象：`feed.run()` 在 `state.controller` 存在时直接 `return`；`/run` 路由无论结果都 `sendJson(200,{ok:true})`。前端已经插入用户气泡并把 run 标成 running，然后永远等不到输出。
- 证据：`tui/src/feed/api-run.ts:44-48`；`tui/src/host/run-routes.ts:92-114`。
- 影响：消息被吞且无错误、无法重试（重试同样被吞）。

### B-04 工具 run→done 按“工具名 + 最后一个 pending”配对（P1）

- 触发：同一轮里并行调用两个同名工具（两次 `read_file`、两次 `rg`），结果乱序返回。
- 现象：第二个结果被配给第一个卡片，第一个结果开新卡片；参数/结果/耗时全部错位。
- 证据：`src/agent/tui-feed-map.ts:381-386`（`findPendingIndex` 从后往前按 name）与 `507-527`。
- 影响：工具卡是用户核对“到底改了什么”的主要界面，错配会直接误导判断。

### B-05 `uncaughtException` 只记录不退出（P2）

- 触发：插件/流/工具里逃逸的异常。
- 现象：宿主继续服务，但可能已处于半坏状态（run 的 finally 未执行、锁未释放）；`host-errors.log` 有记录，界面无感知。
- 证据：`tui/src/host/http-host.ts:424-434`。
- 影响：比直接崩溃更难排查；需要用户主动看日志。

### B-06 客户端事件类型与宿主协议脱节（P3）

- 触发：新增 `host` 帧字段/事件。
- 现象：`TuiAgentEvent` 的 `host` 只有 `state/instance`，宿主的 `cursor/oldest/gap` 不在类型里；编译器无法提醒客户端处理。
- 证据：`src/agent/tui-types.ts:254` 对 `tui/src/host/asset-routes.ts:169-178`。
- 影响：B-02 这类问题会再次出现。

### B-07 实例切换时 cursor 归零，与历史重载并发（P2）

- 触发：宿主重启后第一次收到 `host` 帧（instance 变化）。
- 现象：`cursor = 0` + `forceReconnect()` 请求全量重放；同时 `host_restarted` 把 `bodyLoaded` 置 false，正文又从磁盘加载。两个通道同时改同一个 transcript，边界靠 React effect 的提交顺序，存在重复/覆盖窗口。
- 证据：`src/agent/tui-bridge.ts:256-264`；`src/store/reducer.ts:171-192`；`src/store/provider.tsx:436-479`。
- 影响：低概率但难复现的重复块/丢块。

### B-08 `/events` 的连接首屏依赖隐式顺序（P3）

- 触发：连接瞬间同时存在运行中的 run、plan/goal、任务。
- 现象：宿主先写 `host/metrics/context_stats`，再写 plan/goal/tasks 快照，最后 subscribe；客户端把这些都当普通事件按到达顺序应用。任何一处改为异步都会改变首屏一致性。
- 证据：`tui/src/host/asset-routes.ts:169-201`。

## 三、运行状态与本地数据

### C-01 模型目录与 API Key 存在 webview 的 localStorage（P1）

- 触发：Tauri 版本/标识符变化导致 origin 变化、用户清缓存、WebKit 数据目录被清理。
- 现象：模型、供应商、Key、会话级模型绑定全部消失；会话本身仍在宿主的 meta.sqlite 里，但每条会话的模型绑定回落到全局。
- 证据：`src/llm/store.ts:124, 140-148`；`src/llm/session-models.ts`；宿主侧对应数据在 `~/.waw/tui`（`tui/src/local/meta-db.ts`）。
- 影响：两套持久化不同步，且浏览器侧是易失的。

### C-02 localStorage 写失败被静默吞掉（P2）

- 触发：配额满、隐私模式、WebKit 存储异常。
- 现象：`write()` catch 后仅保留内存值；界面显示已保存，刷新即丢。
- 证据：`src/llm/store.ts:143-148`；`src/settings/app-settings.ts:118-126`（同样 `catch {}`）。

### C-03 损坏的 localStorage 直接重置为空 hub（P2）

- 触发：写一半崩溃、手工编辑、版本迁移失败。
- 现象：`readRaw()` 解析失败返回 `emptyHub()`，无备份、无提示；下一次写入就把原数据覆盖。
- 证据：`src/llm/store.ts:124-139`。

### C-04 SSH passphrase 明文存 localStorage（P1，安全）

- 触发：任何能读该 webview 存储的进程/页面。
- 现象：`waw:desktop:ssh-remote-passphrase` 直接是明文；同类凭据还在宿主 meta.sqlite。
- 证据：`src/settings/ssh-remote.ts:24-25, 67-79`。

### C-05 plan/goal 双份缓存，离线语义不一致（P2）

- 触发：宿主重启后、连接快照到达前，或 `/plan` `/goal` 查询无 sessionId。
- 现象：前端 Map 是内存镜像；`readPlan()` 在无 sessionId 时返回“最后插入的那条”，不是最近更新的那条。
- 证据：`src/slash/plan-store.ts:1-10, 30-31`；`src/slash/goal-store.ts` 同构；权威快照由 `tui/src/host/session-state.ts` 在 `/events` 连接时发送。
- 影响：短窗口内 `/plan` 可能显示别的会话的计划。

### C-06 会话级模型绑定只在 hydrate 时清理（P3）

- 触发：会话在别的客户端被删除，之后本机不再完整 hydrate。
- 现象：`pruneSessionModels` 只在启动 hydrate 时执行；残留 key 会一直躺在 localStorage（无害但会越积越多）。
- 证据：`src/store/provider.tsx:363-366`。

### C-07 推理强度去重“先记账后发送”（P2）

- 触发：`tuiSetReasoning` 因宿主不可用失败。
- 现象：`lastPushedReasoning` 在 await 之前就写入，失败不会重试；宿主恢复后如果期望值没变，这次推送永远不会补上。
- 证据：`src/agent/tui-llm-sync.ts:284-287`。

### C-08 tok/s 只用 delta 到达间隔计时（P3）

- 触发：系统休眠、调度抖动、GC。
- 现象：`noteDelta` 只累计 ≤ `GEN_BURST_GAP_MS` 的间隔，统计会偏低/跳变；只影响展示。
- 证据：`src/agent/stream-store.ts:71-77`。

### C-09 网盘登录轮询用全局 `polling` 标志，不按 generation 隔离（P2）

- 触发：第一次登录的 poll 还在飞行中时取消并重新发起登录。
- 现象：新 generation 的 `pollOnce` 看到 `polling === true` 直接 return，且不再 `schedule` → 新二维码永远不再轮询。
- 证据：`src/agent/netdisk-store.ts:63, 170-183`。

## 四、工作区与远端

### D-01 项目目录消失时静默回退到宿主 cwd（P0）

- 触发：项目目录被删除/移动/权限变化，发送消息。
- 现象：`tuiSetWorkspace` 返回 false 后前端再发一次 `null` 解绑；宿主于是把该会话的 root 落回 `workspaceRoot`（`<repo>/tui`）。turn 照常开始，agent 的 `shell::exec` 在源码仓库里执行。
- 证据：`src/store/api.ts:152-167`；`tui/src/host/workspace-routes.ts:96-112`；`tui/src/agent/session-workspace.ts:111-115`。
- 影响：用户以为在项目 A 工作，实际改动落在仓库自身；没有界面提示。

### D-02 “创建项目”的目录在首次发消息时才创建（P2）

- 触发：相对路径越界（`../x`）之外的 `mkdir` 失败、磁盘满、父目录不可写。
- 现象：`/workspace` 返回 400；前端 `bindWorkspace` 不区分“网络失败/业务拒绝”，统一解绑 → 继续跑（见 D-01）。
- 证据：`tui/src/host/workspace-routes.ts:96-112`；`src/store/api.ts:161-166`。

### D-03 spec-kit 明确拒绝远端，但 feature 计划照常生成（P1）

- 触发：远端工作区里选了 feature 类型的计划。
- 现象：`spec::*` 全部返回“只作用于本地工作区”，而计划模板仍给出 7 个 spec todo，每个都指向一个必然失败的工具。
- 证据：`tui/src/plugins/spec/index.ts:49-55`；`tui/src/plugins/plan/service.ts:84-92`；`tui/src/plugins/plan/stages.ts:65-73`。
- 影响：整条计划和工具书指引在远端是死路。

### D-04 工作区绑定只存在宿主进程内存（P2）

- 触发：宿主重启 / 被替换。
- 现象：`__wawSessionWorkspaces` 是 `globalThis` 上的普通对象；重启后所有绑定清空。桌面在下一次 `startTui` 会重绑，但任何不经桌面的内部 run（续跑、定时任务）在重绑前没有 root。
- 证据：`tui/src/agent/session-workspace.ts:36-45`。
- 影响：取决于是否有宿主自发的 run；当前以用户回合为主，风险中低。

### D-05 `~/.ssh/config` 解析是近似实现（P2）

- 触发：配置里有 `Include`、`Match`、`ProxyJump`、多别名/通配。
- 现象：只认 `Host/HostName/User/Port/IdentityFile`；`Match` 段会被记到上一个 Host 上，多别名只取第一个；`Include` 完全不展开。远端项目可能连到错误的 host/端口。
- 证据：`src-tauri/src/ssh_discover.rs:66-115`。

### D-06 时间线/网盘只按 location 访问，不校验绑定（P3）

- 触发：项目目录被替换成另一份内容，或同一路径被两个项目记录引用。
- 现象：`/tree/*` 直接按客户端给的 location 访问磁盘，快照/恢复不校验“这条会话是否绑定该目录”。
- 证据：`tui/src/host/bdy/bdy-routes.ts`、`bdy-timeline.ts`；前端 `src/agent/tree-store.ts` 只按 projectId 分桶。

## 五、插件双运行时

### E-01 host 半与 UI 半没有版本/身份握手（P2）

- 触发：宿主重启、插件文件被编辑、host 与浏览器缓存的模块版本不同。
- 现象：UI 半从宿主拉 ESM（带 `?t=stamp`），host 半用 Node 加载同一文件；两半各自 eval，协议（消息名、`api` 形状）靠约定，不匹配时表现为“设置项在但点了没反应”。
- 证据：`tui/src/host/session.ts:89-128`；`src/plugin/backend/boot.ts:62-117`；`src/plugin/backend/sources.ts:60-77`。

### E-02 插件 UI 只在应用启动时加载一次（P1）

- 触发：宿主在页面启动后才起来、或之后安装了新插件。
- 现象：`resolvePluginSource()` 在宿主不可达时只返回 bundled 列表；没有重连后重新扫描的逻辑，新装的 drop-in 插件要整页重载才出现。
- 证据：`src/store/provider.tsx:186-198`；`src/plugin/backend/sources.ts:70-77`（`hostNames === null` 即只返回 bundled）；`src/plugin/backend/boot.ts:62-69`（`control` 一旦存在即 no-op）。

### E-03 `bootPlugins()` 是 fire-and-forget，无 catch（P3）

- 触发：`resolvePluginSource`/`createPluginHost` 抛出未预期异常。
- 现象：未处理的 Promise rejection；插件全部不出现且无 UI 提示（loader 只对单个插件兜底）。
- 证据：`src/store/provider.tsx:197`。

### E-04 启用/禁用跨两个运行时，无回滚（P2）

- 触发：宿主侧成功、UI 半失败（或反过来）。
- 现象：`setPluginEnabled` 先 `tuiPluginControl`，再 `ui.enable/disable`，任何一步失败都只返回结果，不撤销另一步；两侧状态分叉。
- 证据：`src/plugin/backend/boot.ts:130-160`。

### E-05 插件走动态 `import(http://…)`，依赖 CSP 为空（P3，安全见 G-03）

- 触发：收紧 CSP。
- 现象：drop-in 插件的 UI 半立即加载失败。
- 证据：`src/plugin/backend/sources.ts:60-77`；`src-tauri/tauri.conf.json` 的 `"csp": null`。

## 六、构建、安装与版本

### F-01 `bundle.targets: "all"` 对本机安装方式是过度约束（P3）

- 触发：Linux 上缺 AppImage/deb/rpm 打包依赖。
- 现象：`pnpm tauri:build` 在打包阶段失败，尽管实际使用只依赖 `target/release/WAW`。
- 证据：`src-tauri/tauri.conf.json` 的 `bundle.targets`。

### F-02 安装脚本不校验版本/哈希（P3）

- 触发：手工/脚本重复安装，或安装了错误构建。
- 现象：`install-local.sh` 只做 rename 覆盖；没有版本输出、没有和运行中进程的版本比对。
- 证据：`scripts/install-local.sh:15-45`。

### F-03 前端与宿主版本各自独立、无协议版本（P2）

- 触发：只重建其中一端。
- 现象：`@waw/agent-desktop` 0.1.0 与 `@waw/tui` 0.1.99 互不感知；宿主是源码直跑，前端是打包产物，二者可能来自不同提交。
- 证据：`desktop/agent-desktop/package.json`、`tui/package.json`；`/health` 只返回 pid/时间戳，无协议版本。

### F-04 bdy-core 只在打包时检查（P3）

- 触发：运行期删除/未构建 `native/bdy-core/dist/bdy-core`。
- 现象：时间线整块隐藏（设计如此），但网盘设置仍可见，部分功能半可用。
- 证据：`scripts/check-bdy-core.mjs`；`tui/src/host/bdy/bdy-core.ts:164-168`。

## 七、安全边界（会放大上述稳定性问题）

### G-01 宿主 CORS `*`，且没有 token（P1）

- 触发：用户访问任意恶意网页。
- 现象：页面可跨域 `POST http://127.0.0.1:5191/run`（`/run`、`/cancel`、`/respond`、`/sessions/history`、`/permissions` 等都不要求 token），并读取响应。等于任意网页都能驱动本机 agent、读取会话内容。
- 证据：`tui/src/host/http-io.ts:10-14`；`tui/src/host/http-host.ts:236`（`/run` 没有 loopback 参数）。

### G-02 `isLoopback` 挡不住浏览器（P2）

- 触发：同上。
- 现象：浏览器发起的请求源地址就是 `127.0.0.1`，所以“危险路由只允许 loopback”对网页无效，只挡住网络上的其他机器。
- 证据：`tui/src/host/http-host.ts:190-193`。

### G-03 CSP 为 null（P2）

- 触发：插件/渲染内容里出现注入。
- 现象：webview 无任何内容安全策略；任何注入都能发起网络请求或执行脚本。
- 证据：`src-tauri/tauri.conf.json` 的 `"csp": null`。

### G-04 多数路由的 JSON body 没有大小上限（P3）

- 触发：误发/恶意超大 body 到非附件路由。
- 现象：`readJson()` 无上限地拼接 Buffer；只有附件上传用了 `readBody(limit)`。
- 证据：`tui/src/host/http-io.ts:21-31`。

### G-05 bdy-core 的 `--token` 不校验（P3，已在根 CLAUDE.md 记录）

- 触发：把 bdy-core 暴露成网络服务。
- 现象：任何能连上的人都可调用 RPC。
- 证据：根 `CLAUDE.md`「工程树与 bdy-core · 信任边界」；`native/bdy-core` 的 `handle`。

## 八、已经做得好的部分（避免误判）

- 安装用 rename 替换运行中的二进制（避免 ETXTBSY）。
- 会话 JSONL 用 tmp + rename 原子写。
- `/health` 用 `instance=pid-ts` 识别进程身份，并用 `/proc/<pid>/cmdline` 防误杀。
- 运行态有 HTTP `sync` 路径（`/run-state` + `/resume`），明确“静默不等于可结算”。
- 每会话独立的 run/queue/controller，支持多会话并发。
- 事件重放有 cursor（`?after=` / `Last-Event-ID`），并区分 ping 与业务帧。
- 工具卡、计划、任务、工作流、汇报各有独立的单调更新/去重规则。
- 图形兼容性有崩溃判定 + 按 WebKit 版本记忆 + 不篡改用户设置。

## 九、建议的处理优先级（不含本次改动）

1. **先修 A-01/A-02/A-03/A-06**：这是“换台机器/换次启动就变 demo”的主因；需要版本校验、失败可见、可重试。
2. **再修 B-03/B-02/A-11**：吞消息、静默丢块、退出丢尾，都会造成用户数据不可信。
3. **然后 B-04/B-01**：工具卡错配和无限等待，是日常使用中最容易被注意到的错误。
4. **安全项 G-01/G-02 应单独排期**（Origin 白名单或一次性 token，配合收紧 CORS）。
5. 其余按 P2/P3 逐项排；每项都应带一个可复现的验收方式。

## 十、整改状态（2026-11-09 实施）

### 已修复

- **进程与宿主**：A-01 Node 版本预检（`tui/src/host/preflight.ts` + `node-version.ts`，engines `>=22.13`）；A-02 `tsx` 移入 dependencies；A-04 端口由 `WAW_TUI_HOST_PORT` / `desktop.json` 的 `tuiHostPort` 统一到 Rust 与前端（Vite 代理同步）；A-06 前端改为重试循环；A-07 新增 `restart_tui_host` 命令 + 断线后延迟重启；A-08 `/health` 增加 `service`/`protocol`，非 Linux 也能识别宿主；A-09 Windows 用 `taskkill /T /F`；A-11 退出时等待 run settle 与保存链（2.5s 上限）；A-12 宿主异步启动，窗口先绘制；A-13 二次启动会 `ensure_running`；A-14 `restart_app` 先停宿主。A-05 仍不换端口，但界面现在明确显示“TUI 宿主未响应”与地址。
- **通信**：B-01 控制请求 30s / 健康检查 2.5s 超时，发送链补 catch；B-02/B-06 `gap` 进入类型并在空闲会话触发正文重载；B-03 会话忙时 `/run` 返回 409（`code: busy`），前端显示“上一轮仍在运行”；B-04 工具 run→done 优先按 `callId` 配对。
- **本地状态**：C-02 存储写失败显示提示条；C-03 损坏的模型目录先备份再重置；C-04 passphrase 只进 sessionStorage（旧值自动迁移并删除）；C-05 plan/goal 无会话时按 `updatedAt` 取最新；C-07 推理强度推送成功后才记账；C-09 网盘轮询去掉全局 `polling` 标志。
- **工作区/远端**：D-01/D-02 绑定失败不再静默跑在宿主 cwd，而是中止本轮并说明原因；D-03 远端会话的 feature 计划改用普通模板（`spec::*` 在远端必然失败）；D-05 两处 SSH config 解析都支持 `Include`、跳过 `Match`、展开多别名。
- **插件**：E-02 冷启动等待宿主后再解析插件源；E-03 boot 失败有提示；E-04 启用/禁用跨两半失败时回滚。
- **安全/构建**：F-03 `/health` 带协议版本，前端不一致时提示；G-01/G-02 Origin 白名单（Tauri origin + 任意 loopback 端口，可用 `WAW_TUI_ALLOWED_ORIGINS` 扩展）；G-04 非附件 JSON body 上限 1 MiB。

### 稳定性测试中新发现并修复

- **内置照片壁纸被白名单吞掉**：`isAllowedBackgroundUrl` 只接受 `https:` / `blob:` / `data:image/*`，而两张随包照片（`/wallpapers/gothic-rose.jpg`、`n.jpg`）是站内相对路径，注册时被丢弃，画廊里有名字没有图，控制台反复报错。现允许站内相对路径，仍拒绝协议相对 `//host` 与 `/\host`；`src/plugin/backgrounds.test.ts` 增加对应用例。

### 未改（原因）

无。第二批补齐了首轮留下的全部条目（见下）。

### 第二批整改（2026-11-09，补齐首轮“未改”项）

- **A-03 自包含产物**：新增 `desktop/agent-desktop/scripts/pack-tui-host.mjs`，产出 `~/.local/share/waw/host`（编译后的 `dist` + 生产 `node_modules` + 本地 workspace 包 + `host-bundle.json` 版本戳），并在打包内做一次真实 `/health` 冒烟和依赖解析检查。`tui_host.rs` 先找 `WAW_HOST_BUNDLE`，再找 `~/.local/share/waw/host`，最后才回退源码树；release 构建优先跑 `tui/dist/host/http-host-entry.js`（普通 `node`，不再依赖 tsx）。`install-local.sh` 默认安装该 bundle，失败只告警（仍可回退源码树）。
- **A-10 接管的宿主子进程**：宿主新增 `POST /shutdown`（仅 loopback），按「会话 settle → bdy-core `stopAndWait` → 关闭 SSE → 退出」顺序收尾；supervisor 在发信号前先请求它，等 1.2s 再回退进程组信号。这样由 `pnpm --filter @waw/tui host` 手动启动、没有自己进程组的宿主也能回收 bdy-core/MCP/后台任务。
- **B-05 `uncaughtException`**：仍然写 `host-errors.log`，随后走同一条受控退出（2.5s 上限，失败再强杀），由外壳的重试循环拉起干净进程；`unhandledRejection` 仅记录（多为 fire-and-forget 探测）。
- **B-07 实例切换**：宿主 `/events` 支持 `after=-1`（只从现在开始）；前端在实例变化时用 `?after=-1` 重连，正文只由 `host_restarted` 的磁盘重载写入，消除两条通道同时改 transcript 的竞态。
- **B-08 首屏顺序**：`/events` 先 await 全部快照（plan/goal/report、任务、metrics、context_stats），再按固定顺序一次性写出，并以 `{type:'host', bootstrap:'start'|'done'}` 包住这段快照；客户端类型同步补齐 `cursor`/`oldest`/`gap`/`bootstrap`。
- **C-01/C-06 模型目录与会话绑定**：新增宿主 `GET/POST/DELETE /state`（loopback、key 白名单、值 ≤512 KiB），落在 `meta.sqlite` 的 `app_state` 表；模型目录和 `session-models` 启动时从宿主取（宿主优先），首次运行把 localStorage 的旧值推上去，之后每次写入都镜像到宿主。清站点数据/换 origin/重装壳不再丢 API Key。
- **C-08 tok/s**：同一未提交缓冲内的 delta 间隔现在全部计入生成时间，只有 >30s 的停顿视为新 burst（工具/HITL 本来就会提交缓冲并重置计时）。旧 1.5s 截断会把慢模型的合法间隔丢掉，读数偏高。
- **D-04 工作区绑定**：新增 `session_workspace` 表；宿主启动时 hydrate（日志 `hydrated N workspace binding(s)`），`setSessionWorkspace` 通过单一 persister 写入/删除，宿主重启后会话仍指向原项目。
- **D-06 时间线校验**：`tree.restore` 现在要求 `projectId` 对应的项目目录与解析出的 root 一致，并拒绝“节点绑定的会话属于另一个项目/远端”的恢复；不匹配时在 `restorePrepare` 之前失败。
- **E-01 插件握手**：两个运行时都暴露 `api.contract`（`waw-plugin/1`），宿主 `/plugin-files` 返回 `contract`；桌面发现不一致时跳过宿主插件文件并提示，而不是把文件当兼容版本执行。
- **E-05/G-03 CSP**：`tauri.conf.json` 设置生产 CSP（`default/script/style/img/media/font/connect/worker/frame`），允许 `http://127.0.0.1:*` 以加载宿主插件与附件，`style-src 'unsafe-inline'` 供 React/插件主题；`devCsp` 另给 Vite/HMR 放宽。内联启动错误提示由 Tauri 构建期自动加 hash，无需 `'unsafe-inline'` 脚本。
- **F-01/F-02/F-04**：新增 `tauri:build:bin`（`tauri build --no-bundle`）与 `pack:tui-host` 脚本；`install-local.sh` 写 `~/.local/share/waw/install.json`（版本、commit、二进制 sha256、宿主 bundle 版本戳）并打印；bdy-core 缺失时安装阶段即告警（时间线隐藏/网盘提示沿用运行时 503 说明）。

### 验证

- `pnpm --filter @waw/tui typecheck`、`pnpm --filter @waw/tui test`（204 文件，1983 通过 / 4 跳过）；`pnpm --dir desktop/agent-desktop exec tsc --noEmit`、`pnpm --dir desktop/agent-desktop test`（430 通过）、`pnpm --dir desktop/agent-desktop build`；`mbx test --lib`（13 通过）。
- 宿主 bundle：`node scripts/pack-tui-host.mjs /tmp/…` 产出 80 MB 目录并通过内置冒烟；用 `cd /tmp && TUI_CONFIG_DIR=… node dist/host/http-host-entry.js` 独立启动，`/health` 正常；`/plugin-files` 返回 `contract`；`/state` 写入后重启宿主仍可读；`POST /workspace` 后 `meta.sqlite` 出现 `session_workspace` 行，重启日志出现 `hydrated 1 workspace binding(s)`；`/events?after=-1` 返回 `bootstrap:start/done` 且无回放；`POST /shutdown` 后进程自行退出。
- 桌面冒烟（临时宿主 5299 + Vite 5190）：宿主 `llm-hub` 被页面采纳并回写（`Host Model` 出现在模型选择器），清空 localStorage 再刷新仍从宿主恢复；`session-models` 写入宿主且清理失效会话。
- CSP：用构建后的 `dist` + 与 Tauri 配置相同的 CSP 头（加 Tauri 构建期会计算的内联脚本 hash）在浏览器中加载，新标签页控制台零错误，页面正常渲染并连上宿主。
- 前一批冒烟结论仍然成立（Origin 白名单、1.2 MB body 413、晚启动宿主自动接上、壁纸缩略图）。
