# 去掉 stub 演示回路：没有 Key 就报真实的错（2026-11-26）

## 目标

TUI 内核在**没有 API Key** 时不再伪造一轮「演示对话」，而是让这一轮真实失败并给出可操作的报错。
同时删除 `AppConfig.stub` —— 它是加载时算一次的缓存标志，桌面通过 `POST /llm` 补上 Key 之后不会更新，
宿主会一直停在演示回路里，直到重启（已用 `tui/dist` 模块复现：空配置 `stub=true`，补 `apiKey` 后
`resolveLlm().stream()` 第一条仍是 `stub: no apiKey — demo loop`）。

## 现状（2026-11-26）

| 位置                                  | 行为                                                          |
| ------------------------------------- | ------------------------------------------------------------- |
| `tui/src/config/index.ts:438`         | `stub: !apiKey`，只在 `loadConfig` 时计算一次                 |
| `tui/src/agent/llm.ts:93`             | `cfg.stub \|\| !cfg.llm.apiKey` → `createStubLlm()`           |
| `tui/src/agent/stub-llm.ts`           | 演示回路：thinking + echo 文本 + `misc::echo` 工具调用 + 收尾 |
| `tui/src/feed/api-llm.ts`（applyLlm） | 只改 `llm.apiKey` 与 `runtime.llm`，不碰 `cfg.stub`           |

聊天页里看到的就是它：`stub echo loop (no apiKey) · received hello`，随后 runner 因「整段一次到达」
补一句「上游未流式 · 整段 45 字在 10ms 后一次到达」。

## 改动

1. **删除标志与演示回路**：`AppConfig.stub`（字段 + 赋值）、`agent/stub-llm.ts`、
   `resolveLlm` 的 stub 分支。
2. **新增 `agent/llm-unconfigured.ts`**：`LlmUnconfiguredError` + `createUnconfiguredLlm(model)`。
   它的 `stream()` 在被迭代时抛错（不在解析时抛，否则没有 Key 的宿主连启动都过不去），消息里带模型名
   与填 Key 的位置。
3. **runner 呈现**：`catch` 里识别该错误 → 输出 `{ kind:'meta', err:true, text }`，不带
   `run failed · ` 前缀；其余错误路径不变（仍保留完整错误正文与截断说明）。
4. **读点收敛**：`feed.ts` 的 `compactionMode` 与 `http-host.ts` 两处润色接口改为只看 `llm.apiKey`。
5. **测试**
   - `tui/src/agent/echo-llm.ts`：把原演示回路（含 5ms sleep，取消类用例依赖它）搬成仅测试用的
     `createEchoLlm()`（放在 `src/` 下是因为 tsconfig `rootDir: ./src`，`src/**/*.test.ts` 才 import 得到；
     文件头写明它不被生产代码引用）；单测经既有 `llm:` 注入使用。
   - `kernelFeed(config, { llm })` 增加注入位，`runtime.llm` / `llmForSession` / 按 provider 解析的
     那条路径都优先用它（生产默认仍 `resolveLlm`），会真正跑 turn 的 feed 测试改用它。
   - 所有 `AppConfig` fixture 删除 `stub:` 行；`config/index.test.ts` 的「marks stub」改为断言
     Key 为空；`llm.test.ts` 新增「无 Key 时第一次迭代抛 `LlmUnconfiguredError`」。
   - PTY：新增本机 `http` SSE 假模型（`tui/test/pty/fake-llm.ts`），`session.ts` 支持写入一份指向它的
     `config.json`；conversation / input / tool 三个用例的断言改到假模型固定回复，`tool.pty` 继续验证
     `misc::echo` 工具行。
6. **文档**：`README.md`、`CLAUDE.md`、`docs/tui.md` 里「无 key 降级 stub 演示」的说法。

## 影响面

- 只动 `tui/` 与三处文档；web / gateway / agent-service / desktop 前端不改，桌面照常渲染宿主发来的
  错误块与 `err` 终态。
- 没有 Key 的会话从「演示回声」变成「明确报错」，这是本次要的行为变化。
- **不放行无 Key 的本地端点**（ollama 等）：仍要求填 Key，避免向云端点发无鉴权请求；要不要放开另立议题。

## 回滚

一次提交完成；`git revert` 即恢复演示回路。

## 验证

1. `pnpm --filter @waw/tui build` → `typecheck` → `test` 全绿（含 PTY）。
2. 实机：`TUI_CONFIG_DIR=<temp>` 起一个宿主，`POST /run` 观察错误正文与 `state:'err'`；再对同一进程
   `POST /llm` 填 Key，下一条直接走真实模型（证明缓存标志问题消失）。
3. `node scripts/check-boundaries.mjs`（0 新增）+ 改动文件 eslint / prettier。
4. `pnpm --dir desktop/agent-desktop test` 复跑，确认壳不受影响。

## 结果（2026-11-26）

- `build` / `typecheck` 通过；`test` 281 文件 2653 通过；`test:pty` 5 文件 18 通过；
  `desktop/agent-desktop` 125 文件 926 通过；边界检查 0 新增；改动文件 eslint 干净、prettier 已格式化。
- PTY 首次跑完测试后 3 个 suite 的 teardown 以 `EPERM` 失败：Windows 上子进程退出前 `meta.sqlite-wal`
  句柄未释放，临时目录删不掉。`PtySession.dispose()` 改为 `async`：先等 `onExit`、再带重试删目录，
  失败不再让整套测试变红。同名假模型端点的 `close()` 也显式 `closeAllConnections()`，避免 keep-alive 挂住。
- 第 2 项的实机检查用 `tui/dist` 的模块直接做（`loadConfig` → `kernelFeed` → `feed.applyLlm`，正是
  `POST /llm` 的实现）：无 Key 的一轮只有一条 `err` 元信息块、假端点命中 0 次；`applyLlm` 返回 ok 后
  同一进程的下一轮 `text` 就是真端点回复、命中 1 次。
