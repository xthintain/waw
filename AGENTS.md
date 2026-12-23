# 全局规则（WebUI AI Agent 工作区）

本文件为 Agent 在本工作区执行任务时必须遵守的硬性规则，与 `CLAUDE.md` 一起注入每轮上下文。

## 项目概览

WAW（pnpm monorepo，包名 `webui-agent-workspace`，当前 `0.7.0`）是自托管的 AI Agent 工作区：同一套 agent 内核支撑三个用户端形态 —— 多用户 Web dashboard（`services/*` + `web/`）、独立终端 agent（`tui/`，从 agent-service fork 后独立演进，进程内内核、直连 LLM）、Tauri 2 桌面壳（`desktop/agent-desktop`，后端是 TUI 内核宿主 `:5191`）；另有 Go 写的无 UI 远端工具面（`native/waw-remote-agent`，只做工具、不调 LLM、不持密钥）。运行经 WebSocket 流式输出，断线不杀 run、重连 `sync` 补发；会话 / 记忆 / 工作流持久化在 PostgreSQL，会话计划是 `.waw/plans/` 下的 JSON（TUI 共用同一份）。

后端 NestJS（Fastify，非 Express）+ Prisma 微服务；前端 React + Vite（CSR）+ Zustand + React Query；工作流是自研图引擎（节点语义沿用 ComfyUI `INPUT_TYPES`/`RETURN_TYPES`，`@comfyorg/litegraph` 画布）。源码与文档以中文为主，提交信息用 Conventional Commits，版本号由提交历史推导。

pnpm workspace 成员：`services/*`、`web`、`tui`、`packages/*`。**`desktop/` 与 `native/` 不在 workspace 内**——根 `pnpm -r build|test|typecheck` 不会构建或测试它们；`services/workspace-service` 只是仅含 README 的预留骨架。

## 快速开始 / 常用命令（均已核对 `package.json`）

```bash
pnpm install                 # 原生依赖已在 pnpm-workspace.yaml 的 allowBuilds 白名单；新增未列入的才需 pnpm approve-builds
pnpm setup                   # 生成 .env（若缺）+ 准备嵌入式 PostgreSQL + prisma db push
pnpm start:local             # PG + auth/agent/gateway + web + 单入口反代 → http://127.0.0.1:8787/（无需 Docker）
pnpm stop:local / pnpm status:local
pnpm dev                     # 热重载：gateway:3000 agent:3001 auth:3002 web:5173（需外部 PostgreSQL）
pnpm db:init / pnpm db:serve # 仅数据库：一次性初始化 / 常驻

pnpm build                   # 全部 workspace 成员（agent/auth 的 build 内含 prisma generate）
pnpm build:backend           # shared-types + plan-core + auth/agent/gateway（不含 llm-compat）
pnpm test                    # = pnpm -r test（不含 Go 与 desktop/）
pnpm --filter @waw/agent-service test -- workflow-runner.test.ts   # 单个测试文件
pnpm --filter @waw/web test -- test/chat-page.test.tsx             # web 用 jsdom
pnpm lint                    # eslint . && node scripts/check-boundaries.mjs
pnpm lint:eslint / pnpm lint:boundaries
pnpm typecheck               # pnpm -r typecheck
go -C native/bdy-core test ./...
go -C native/waw-remote-agent test ./...
pnpm test:waw-tools            # cargo test native/waw-tools（Rust 工具运行时）

pnpm --filter @waw/tui build && pnpm --filter @waw/tui start       # 终端 agent
pnpm --filter @waw/tui host                                        # 内核宿主 :5191
pnpm --dir desktop/agent-desktop install --ignore-workspace        # --ignore-workspace 必须
pnpm --dir desktop/agent-desktop dev                               # 桌面 UI http://127.0.0.1:5190/
pnpm build:bdy-core && pnpm --dir desktop/agent-desktop tauri:build:bin   # 桌面二进制（缺 bdy-core 直接报错）
pnpm build:waw-tools                                                       # Rust 工具运行时（native/waw-tools/dist）
```

提交前最低门禁：`pnpm lint`（含模块边界检查）+ 受影响包的测试；前端 / 交互 / 布局改动还要在 8787 真实浏览器验证（见下节）。

## Rust 工具运行时（waw-tools，P5 Rust-only 收口）

- `native/waw-tools` 是工具**执行层**的 Rust sidecar（stdio 4 字节大端长度 + JSON，和 bdy-core 同协议），一个宿主一个子进程；工具定义、描述、schema、审批 / 黑名单 / 路径策略仍全部在 TS，Rust 不读配置、不做权限判断。
- **Rust-only**：已移除 `WAW_TOOL_RUNTIME=ts|shadow` 运行时切换（`nativeToolRuntimeMode()` 固定返回 `'rust'`）；二进制缺失或原生工具未实现时 fail-closed 返回明确错误，不再静默回退 TS。CLI / `stdio-host` 经 `kernelFeed` 与 `http-host` 统一注入 `WawTools`。二进制查找顺序：`WAW_TOOLS_BIN` → 仓库 `dist` → `target/release` → `$WAW_EXTRAS_DIR/bin`。
- 已迁 62 个工具（`tui/src/agent/tools/desktop/native-runtime.ts` 的 `NATIVE_TOOL_NAMES`，POSIX 与 Windows 全量启用）：`misc::{echo,calc,now}`、`fs::*` 7 个、`skill::read`、`code::{map,syntax}`、`github::{inspect,search}`、`web::{fetch,search}`、`cmd::apply_patch`、`cmd::goal::{get,update,control}`、`llm::list_models`、`cmd::plan::*` 7 个、`sandbox::envd`、`bdy::{ls,search,mkdir,rm,cp,mv}`、`mem::*` 9 个、`spec::*` 17 个。**显式保留例外**：远端工作区 `fs::*`/`cmd::apply_patch` 经 `remote/adapters.ts`、`spec::*` 经 `host.fallbackTs` → `remoteSpecIo`；`code::syntax` 对 Lua 经 `NATIVE_SYNTAX_FALLBACK` 走 `luaparse`；`shell::exec` 原生 job 仅 POSIX（Windows 走 `shell-exec.ts`）；`bdy::{rm,cp,mv}` HITL 确认在 TS（`bdyConfirmGate` 经 `register.ts` 的 `beforeCall` 挂载）。其余机制/宿主族仍在 TS。
- 定义冻结：`tui/test/tool-catalog.snapshot.test.ts` 对 121 个工具的 name/description/usage/schema/source/scope/category 做摘要（以 fixture 与快照测试为准，当前 HEAD 为 121）；改定义必须显式更新 fixture，不能在迁移里顺带改。
- 构建 / 测试：`pnpm build:waw-tools`（Windows 用 `native/waw-tools/build.ps1`）、`pnpm test:waw-tools`；`install-extras.mjs` 已把 `waw-tools` 纳入 extras。

## 问题排查铁律（必须遵守）

**禁止简单归责**：遇到 Bug / 异常 / 行为不符时，不得凭表面现象或单一文件臆断结论，不得把问题轻率归咎于「没上线」「缓存」「前端状态」「配置」等单一原因。

**必须遵循完整排查链路**：

1. **先定性，再定位**：明确「现象 → 期望行为」的差距，列出所有可能环节。
2. **查依赖关系（codemap 优先）**：对相关文件先跑 codemap（`codemap --deps` / `codemap --importers <file> --depth 2`），确认调用链、依赖流、谁依赖谁，绘制完整链路再动手。
3. **沿链路逐层核实**：从数据源头到最终展示，逐层核对每个环节的输入/输出、状态转换、事件流，定位真正的断点或根本原因。
4. **用证据支撑结论**：每个结论必须有代码事实 / 日志 / 数据佐证；不确定就先查，不臆测。
5. **修复后验证根因是否消失**：修复后复现原场景，确认根因确实被消除，而非掩盖表面。

## 上下文/运行态相关排查要求

- 上下文用量（usedTokens/limitTokens）、运行态（运行中/已结束/中断）、会话状态等跨前后端链路的问题，**必须同时检查服务端（agent-service 事件/落盘/压缩）与前端（事件分发/状态 store/缓存）两侧**，不能只在一侧找原因。
- 配置来源（模型上下文上限、压缩阈值）以用户实际配置（DB llm-hub / env）为准，不得假设默认值。

## 本机部署与端口（必须遵守）

本地**生产部署**入口为 **http://127.0.0.1:3000/**，由 **gateway 单端口**提供 SPA、`/api`、同源 `/agent` WebSocket。**不使用 nginx、TLS、80/443/8090 或域名反代。**

| 端口     | 服务          | 角色                              |
| -------- | ------------- | --------------------------------- |
| **3000** | gateway       | 浏览器唯一入口                    |
| 3001     | agent-service | 内部；WS 经 gateway `/agent` 反代 |
| 3002     | auth-service  | 内部；经 gateway `/api`           |
| 5173     | Vite          | 仅 `pnpm dev`                     |
| 8787     | dev-runtime   | 仅 `pnpm start:local`             |

- 部署命令：`pnpm deploy:domain`（= `bash scripts/deploy-local-domain.sh`）或后台变体 `bash scripts/deploy-local-domain-bg.sh`（用户**明确说部署**时才执行）。
- 部署详情与排障：[`docs/deploy-local.md`](docs/deploy-local.md)。
- 前端生产 env：`VITE_API_URL=/api`；WS 走同源 `/agent`，**不要**写 `https://` 或独立 nginx 端口。
- gateway 静态目录：`WEB_DIST=<repo>/web/dist`（systemd unit 已配置）。

## 服务运维（必须遵守）

- 服务由 **systemd user** 托管：`waw-postgres`、`waw-auth-service`、`waw-agent-service`、`waw-gateway`（见 `infra/systemd/`）。
- 运行日志：`journalctl --user -u waw-gateway -u waw-agent-service -u waw-auth-service`（unit 用 journal，不依赖 `/tmp/waw-logs`）。
- 状态检查：`systemctl --user status waw.target`；健康：`curl http://127.0.0.1:3000/health`。
- **禁止**在排查「服务未启动」时假设是旧 nginx/证书问题；先查 systemd status 与 journal。

## 测试环境与前端验证（必须遵守）

- **测试环境常开**：本地测试环境入口 `http://127.0.0.1:8787`（`pnpm start:local` 启动、`pnpm stop:local` 停止、`pnpm status:local` 查状态），作为前端/联调默认验证环境，不主动停掉。
- **涉及项目改动，特别是前端，必须先在测试环境真实验证**：任何前端/交互/布局改动，改完必须在 8787 测试环境用浏览器（playwright）实际打开验证，确认现象符合预期后才算完成；不得只凭构建通过或代码审查下结论。
- **验证要「看位置」，不能只看有没有**：用浏览器截图 + OCR/读图时，不仅要确认图形/文字「是否出现」，还要确认其**几何位置**（是否在视口内、是否居中、是否被裁剪/溢出/遮挡）。优先用 `browser_evaluate` 读取 `getBoundingClientRect` 量化各关键区块与元素的 left/right/top/bottom，并与视口尺寸比对，越界元素集合必须为空。
- 测试环境注意：`start:local` 的 agent-service 跑 dist 产物，后端改动后需重建（`pnpm --filter @waw/agent-service build`）再重启；前端 dev 端口 18173 由 orchestrator 管理，`pnpm dev` 的热重载端口 5173 仅用于独立开发。
- 部署纪律见 `CLAUDE.md`：用户明确说「部署/deploy」时才执行 `scripts/deploy-local-domain-bg.sh`，部署会重启 agent-service 断开当前 WebSocket。

## 决策中心（agent 自己的工具，可选）

- **两个中心**，插件入口都是 `~/laya-decision-center/decide.py`：
  - `base` → `http://127.0.0.1:8000`（官方 laya-multilingual 322M 零样本）；
  - `ft` → `http://127.0.0.1:8001`（微调 `laya-spec-decisions` + **规范 K3 注入** + **决策记忆**）。
    用法：`./decide.py --center ft|base ...`（`--server-kb N` 调注入条数），实测与边界见 `PLUGIN.md`。
- **什么时候用**：只用于**低风险、选项边界清晰**的小取舍；它是「取舍提示器」，不是事实来源、不执行任何操作。
- **禁止用途（有实测证据）**：**不得用它决定架构选型/技术栈/协议变更/方向优先级**。40 道本仓库真实架构题：
  base **0.30** / ft **0.35**（与项目一致率），答错常带 0.85–0.99 置信度，换措辞/换顺序 20–35% 变答案
  （`ARCH-EVAL.md`）。架构决策仍走：调研 → 母本 M1 → 计划 → 用户确认。
- **三套口径的实测数字（不要混用）**：

  | 口径                                        | base  | ft    | ft + 规范注入 | ft + 规范 + 决策记忆 |
  | ------------------------------------------- | ----- | ----- | ------------- | -------------------- |
  | 基准 24 题（问法接近规范用词）              | 0.417 | 0.625 | **0.833**     | —                    |
  | 自然问法 18 题（基准外、改写选项）          | 0.222 | 0.444 | 0.500         | —                    |
  | 真实决策 29 条（`decisions/labeled.jsonl`） | 0.536 | 0.536 | 0.607         | **0.714**            |

  ⇒ 只有「问法接近规范用词」时才可信；自然问法下约一半，**不要外推**。

- **硬性约束**：① 项目规则（含 Q74 计划先行）**优先于它的结论**（rules > model）；② `needs_user=true`
  （选了「需要澄清」/ 置信度 < 0.6 / `rule_flags` 命中前提不足·超范围·安全敏感）时**必须回头问用户**，不得硬选；
  ③ 服务端会回传 `spec.brief`（注入的规范原文）与 `spec.memory`（命中的真实决策），**采纳前要自己比对**，不要只看 confidence；
  ④ 采纳后说明「它给了什么、置信度多少、采纳与否及理由」，并按 `decisions/README.md` 追加一条留档。
- **决策记忆**：`decisions/labeled.jsonl`（29 条真实采纳/否决标注，来源：`docs/project-principles.md`
  §一/§二/§三 与 `decisions/2026-09-26.md`）已烘焙进 ft 镜像并默认注入 2 条——实测**记忆注入 > 规范注入 > 微调本身**。
  每做一次真实取舍就按 `decisions/README.md` 的格式追加；**攒到 200–300 条再谈训练**。
- **训练结论（重要教训）**：用合成数据做小规模补丁微调**两轮都未过门槛**（K3 0.875→0.75；自然问法 0.500→0.444，
  见 `FINETUNE-EVAL.md`）——**不要再用合成数据微调**；真实记录的正确用法是「当记忆/上下文」，不是「当权重」。
- **规范知识库**：`~/laya-decision-center/spec_kb/`（93 条 + BM25 IDF 重排，检索 hit@1 **0.917**，
  去重 Q39/Q54 后）。规范与项目母本有冲突项（规范 Q70 推荐 SSE、Q67 docker-compose，本项目选 WebSocket/dev-runtime）：
  用户指示「模型执行时以规范为主」，故**决策模型按规范**，**项目代码决策仍按本仓库母本**。
- **运维**：base `laya-decision-center/run.sh`，ft `laya-decision-center/spec_center/run.sh`（镜像已烘焙规范库与决策记忆，
  只挂模型权重）。服务不可用（`decide.py` 返回 `unreachable`）时**跳过它继续工作**，不要阻塞、不要自动启动/重装（需用户同意）。

## 模块与方法隔离（必须遵守）

此后**所有改动与重构**都必须遵守本节的隔离规则；完整表述与示例见根 `CLAUDE.md` 同名章节，门禁与契约归属见 `docs/architecture.md` §2.1。

**模块隔离**

- 依赖单向：`packages/*` ← app（services / web / tui / desktop）；`packages/shared-types` 是叶子，不 import 任何 `@waw/*`；服务之间、web / tui / desktop 之间不互相 import 源码。
- 分层只向下：`api → business → shared/config`；`business` 不 import `api`、`agents`；`shared` / `config` 不 import `business`；`workflow/graph` 只依赖 shared-types 与同域纯函数（禁 `node:fs`、`@nestjs/*`、`prisma`）。
- 跨模块只走公开入口：目录对外用 `index.ts`（或区块的 `public.ts`），不绕过入口 import 深层文件；新接缝用 `ports.ts` / `contracts.ts`，真实实现在组合根绑定。
- 禁止 god-domain（一个目录背多个域）与 god-file（>800 行，或同时处理 I/O、协议、UI）；拆分按职责，不按行数切。
- 跨端契约只在 `@waw/shared-types`；确因构建链保留副本时，必须有一致性测试并写进 `docs/architecture.md` §2.1。
- 前端另守：`stores` / `lib` / `hooks` 不依赖 `components/*`（共享类型下沉 `lib/`）；组件只经统一 public 入口取其他区块的组件。

**方法隔离**

- 一个函数一件事；副作用（I/O、网络、时钟、随机、全局状态）集中在 service / tool / controller 边界，纯逻辑放 `lib/` 或同域纯函数模块。
- 依赖经参数/端口注入，不在函数里直接 `new` 别的业务实现或 import 其单例；单例只允许已登记的接缝（如事件总线 setter）。
- 参数超过 3 个或需要布尔开关时改传对象/上下文，不用一个布尔参数切换两套行为。
- 只操作自己拥有的状态：不改别的 store / service 内部字段，只调其公开方法；React 侧不跨 store 直接改 state。
- 同一逻辑出现第二次就抽到所属域；确因构建链不能共享时，加一致性测试。
- 拆分/搬迁只做移动：导出名、路由、事件名、action 形状、selector 与 CSS 顺序逐字保持；行为变化另起提交。

**执行**：`pnpm lint` 已包含 `node scripts/check-boundaries.mjs`；`scripts/boundaries-baseline.json` 必须保持为空，新增依赖方向要先改设计与 `docs/architecture.md` §2.1，不得加基线。

## 命名与文件归属（从仓库观察所得）

- 文件 kebab-case（`session-run.service.ts`）；React 组件 PascalCase 且与文件同名（`SettingsPage.tsx`）。不要新建 `misc/`、`utils.ts`、`helpers.ts`、`common.ts` 这类无主文件或目录。
- 后端目录名即业务域（`session/`、`plugin-hub/`、`llm-hub/`、`bdy/`）；Nest 构件层后缀固定 `*.controller.ts` / `*.gateway.ts` / `*.service.ts` / `*.guard.ts`；工具单工具 `*.tool.ts`（`shell-exec.tool.ts`），成族 `*.tools.ts`（`memory.tools.ts`）。
- 前端按界面区块分（`components/<区块>/`），页面进 `pages/`，状态 `stores/<域>.store.ts`，纯函数进 `lib/`，hook 用 `useXxx.ts`；CSS 一区块一文件，入口只写 `@import`，**加载顺序本身是规则**（主题与插件覆盖依赖它）。
- 测试与被测模块同名 `*.test.ts`，放同目录或包内 `test/`（agent-service / tui / web 的 vitest 两者都收；web 用 jsdom + Testing Library）。
- 提交信息 Conventional Commits：`commitlint.config.cjs` 限定 subject ≤72，husky 的 `pre-commit` 跑 `pnpm lint-staged`、`commit-msg` 跑 commitlint。

## 坑（实测会浪费时间）

- `pnpm format:check` 目前 **exit 1**：约 60 个既有未格式化文件（`web/src/styles` 与 `desktop/agent-desktop/src` 的 CSS、`scripts/*.mjs`、设计板 HTML）。只格式化自己改的文件：`npx prettier --write --end-of-line auto <files>`，**不要** `pnpm format` / `prettier --write .` 全量重排（会改出无关 diff，还会被 lint-staged 带进提交）。
- `pnpm test` 覆盖不到 Go 与 `desktop/`：Go 用 `go -C native/bdy-core test ./...`、`go -C native/waw-remote-agent test ./...`；Rust 工具运行时用 `pnpm test:waw-tools`；`desktop/agent-desktop` 有自己的 vitest；`desktop/backend` 无 runner。
- 根 `engines` 是 `>=20`，但 `tui` 要求 `>=22.13`（Ink 7 + React 19）——改 TUI 或其宿主时用 Node 22。
- `start:local` 与 systemd 跑的都是 **dist** 产物：后端改动要 `pnpm --filter @waw/agent-service build` 再重启；`start:local` 的内部端口默认 `18000/18001/18002/18173`，占用时顺延，真实值看 `.waw/runtime.json`（`.waw/` 与 `.env` 均被 gitignore）。
- `desktop/`、`native/` 不在 workspace：`pnpm --dir desktop/agent-desktop install --ignore-workspace` 必须带 flag；`pnpm build:backend` 不含 `@waw/llm-compat`，干净检出先 `pnpm build`。
- `infra/systemd/*.service` 里的绝对路径是作者机器的安装产物，仓库搬家后要同步 unit 再 `systemctl --user daemon-reload`。
- 工作流 runner 单测在 vitest 下自动内联执行（需要 `WORKFLOW_INLINE=1` 的场景已在测试文件内自设）；TUI 的 PTY 测试走 `pnpm --filter @waw/tui test:pty`，需先 build 且依赖 node-pty 原生构建。
- 仓库**没有 CI**（无 `.github/`），门禁全在本地；发版 = 打 tag + 本机构建 + `gh release`。密钥只放未跟踪的 `.env` / `infra/docker.env` / `config.toml`，仓库只提交 `.example`。

## 其他约定

- 工具调用、文件读写、部署纪律、计划先行等见 `CLAUDE.md`；与本文件冲突时以更严格者为准。
- 文档：运行 / 协议 / 数据流 `docs/architecture.md`，技术决策（Q 编号）`docs/project-principles.md`，部署排障 `docs/deploy-local.md`，版本与发版 `docs/versioning.md`，TUI `docs/tui.md`，工程计划 `docs/plans/`，桌面子项目 `desktop/CLAUDE.md`。
