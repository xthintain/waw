---
name: waw-playbook-orchestrate
description: 编排与扩展链路：子代理并行、后台长任务、定时唤醒、工作流图、浏览器/远端/沙箱与插件工具；核心是先把边界写清，再决定并发、后台还是串行。
---

# 链路：编排与扩展

进入条件：可以拆成多个独立子任务、需要长任务不阻塞、需要定时执行、需要图编排，或要做浏览器/远端/插件操作。
这类能力是**横向挂件**：先确定主链路（onboard / diagnose / deliver / verify），再把编排挂进对应步骤，不要用编排代替主链路。

## 一、先判断能不能拆

拆的前提：

- 每个子任务有**独立边界与产出**（文件集、问题清单、结论），不依赖别的子任务中途结果；
- 写操作不碰同一批文件；读/调研/审阅可以并发，写按文件集串行；
- 主会话能对每个结果做二次验证。

拆不清就先在主会话串行做，不要为了并行而并行。

## 二、子代理（F1）

```
cmd::subagent {
  tasks: [{ id, prompt, system?, modelId?, maxRounds? }, ...],
  concurrency?, background?
}
```

- `prompt` 必须自带边界：目标、可读/可写范围、产出格式、禁止事项。子代理看不到主会话上下文。
- 单个任务用 `task`；多个用 `tasks`；`concurrency` 省略即全部并行。
- `background: true` 立即返回 `runId`，用 `action: 'status' | 'wait'` + `runId` 查询；**不自动唤醒**主对话。
- 汇总时逐项核对：结果、文件清单、失败原因；主会话必须自己再验证关键结论。
- 不在子代理里派发新的后台子代理链；层级越深越难归因。

## 三、后台长任务（F2）

```
cmd::task { action: 'start', command, cwd?, notify? }
cmd::task { action: 'status' | 'output' | 'wait' | 'kill', taskId, ... }
```

- 构建、安装、长测试、批量处理用 `start` 挂后台，然后继续别的工作；结束会通知本会话。
- `shell::exec` 超过前台预算也会自动转后台并给 `taskId`；不要因为超时重跑同一条命令。
- 用 `output` 读尾部、`wait` 等结束（上限 50s）、`kill` 终止；退出码与输出尾部写进验收证据。
- 宿主进程退出会终止这些任务；不要依赖它们跨重启。

## 四、定时任务（F3）

```
cmd::scheduler { action: 'schedule', runAt | delayMs, intervalMs?, task, id? }
cmd::scheduler { action: 'cancel', id }
cmd::scheduler { action: 'list' }
```

- `runAt` 支持 ISO、本地时间、epoch 毫秒；`delayMs` 是相对延时；`intervalMs` 是重复间隔。
- 到点若会话正忙会排队，不覆盖当前对话。
- 创建后回报任务 id、间隔、停止条件；用户要停时用 `cancel`。
- 一次性提醒不要设成 interval；重复任务先确认用户的停止条件。

## 五、工作流画布（F4）

顺序：`workflow::list_nodes` / `get_node_info` → `workflow::validate` → `save_template`（或 `update_template` / `patch_template`）→ `run`（或 `templateId`）→ `explore` / `fill_run` → `build_link`。

- 先校验再运行；校验失败不要强行 run。
- 模板是可复用资产：命名与说明写清输入/输出，避免下次重猜。
- **`run` / `explore` / `fill_run` 返回的是提交快照（`status: queued`），执行在宿主后台继续**——不要据此判断成败，也不要去找 `runs/*.jsonl`（run 只在宿主内存）。用 `workflow::get_run`（runId 省略=本会话最新）读终态、节点进度与 outputs，或 `workflow::list_runs` 先列 id。
- run 的状态与产物是验收证据；失败时读节点级错误，不要只看总状态。

## 六、浏览器与图像（G1）

- `browser_use` 跑脚本（可带 url）→ 截图落在工作区 → `workspace::read_image` 读取内容 → 断言/继续。
- 需要 API 层证据时用 `web::fetch`，不要用浏览器截图代替接口验证。
- 截图路径与断言结果一起写进证据；没有断言的操作只是「点过」，不算验证。
- 操作外部站点时遵守对方权限边界；涉及提交/发送/删除先问用户。

## 七、远端 / 沙箱 / 网盘（G2）

- 本地切根用 `workspace::switch`；确认当前根再动手。
- 隔离执行用 `sandbox::e2b` / `sandbox::envd`；远端文件用 `bdy::ls/search/mkdir/rm/cp/mv`。
- 远端工作区不支持 spec-kit；需要 spec 时回到本地。
- 操作前后各取一次状态（列表/校验命令），把差异写进证据。

## 八、插件与外部工具（G4）

1. 先用 `waw-tools` 分清内置/外部/技能书；
2. `tool::search` 查简要信息 → `tool::load` 加载详情 → 才能调用；
3. 安装插件：`plugin::search` → `install` / `import` → `configure` → `reload`；
4. 开发插件先 `plugin::help` + `waw-plugins`；失败时记录插件状态与错误原文；
5. 不要绕开工具面直接改插件目录，除非用户明确要求。

## 九、验收证据

- 子代理：每个子任务的 id、结果摘要、文件清单；主会话二次验证记录；
- 后台任务：taskId、退出码、输出尾部；
- 定时：任务 id、触发时间/间隔、取消方式；
- 工作流：模板 id、校验结果、run 状态与产物；
- 浏览器：截图路径 + 断言结果；
- 远端/沙箱：操作前后状态与校验命令；
- 插件：工具名可调用、插件状态、失败原因。

## 十、常见错误

- **为并行而并行**：子任务互相依赖，汇总时才发现结果不能用。
- **后台任务结果不回收**：挂起后忘了 `status/wait`，结论没有证据。
- **后台子代理当成会自动唤醒**：desktop 不自动唤醒，必须主动查询。
- **定时任务没有停止条件**：重复触发无法收场。
- **跳过工作流校验**：运行失败后从节点错误反推结构。
- **截图当验证**：没有断言，只证明「页面打开过」。
- **在远端工作区跑 spec**：直接失败或产物落错位置。

## 十一、切换点

- 编排发现根因/需求问题 → 回 `waw-playbook-diagnose` / `waw-playbook-deliver`。
- 发布相关编排 → `waw-playbook-verify-release`。
- 需要把编排结果沉淀 → `waw-playbook-observe`。
