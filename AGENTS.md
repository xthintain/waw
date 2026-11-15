# 全局规则（WebUI AI Agent 工作区）

本文件为 Agent 在本工作区执行任务时必须遵守的硬性规则，与 `CLAUDE.md` 一起注入每轮上下文。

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

- 部署命令：`pnpm deploy:domain` 或 `bash scripts/deploy-local-domain-bg.sh`（用户**明确说部署**时才执行）。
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

- **两个中心**，插件入口都是 `/home/xthintain/laya-decision-center/decide.py`：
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
- **规范知识库**：`/home/xthintain/laya-decision-center/spec_kb/`（93 条 + BM25 IDF 重排，检索 hit@1 **0.917**，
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

## 其他约定

- 工具调用、文件读写、部署纪律、计划先行等见 `CLAUDE.md`；与本文件冲突时以更严格者为准。
