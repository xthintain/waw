---
name: waw-playbook-deliver
description: 功能交付链路：小改走 quick 三步、标准功能走 spec-kit 七步、需要防回归时测试先行；核心是每一步都能独立验收，最后必须在真实入口跑一遍。
---

# 链路：功能交付

进入条件：新增能力、改变现有行为、小改动或单点修复的「做出来」部分。
先按范围选档，再按档走步骤；**不要把所有任务都套成 spec-kit**，也不要把多文件功能压成三步。

## 一、按档位取步骤

怎么定级、怎么定形、怎么拆 todo 只在 `waw-plan-frame` 维护，这里不重判；本链路只关心选出来的档走哪套步骤：

| 档位 / 情况                    | 本链路的步骤                      |
| ------------------------------ | --------------------------------- |
| `quick`（1–2 文件、可逆）      | 三步：定形 → 改动 → 验证          |
| `feature/standard`（需要验收） | spec-kit 七步                     |
| 协议、数据、发布、不可逆       | 转 `waw-playbook-deep-change`     |
| 行为明确、已有测试、怕回归     | 标准功能 + 先写失败用例（第四节） |

口径说不清就不选 quick，先走 `waw-spec-clarify`；规模判断变了回 `waw-plan-frame` 重定级，不要硬塞。

## 二、quick：三步走完

1. **定形**：目标、非目标、验收命令、落点文件；读 `waw-plan-frame`，然后 `cmd::plan::create { kind, weight: 'quick' }`。
2. **改动**：`cmd::apply_patch` 做最小改动；不顺手重构，不引入无关依赖。
3. **验证**：`code::syntax` 检查语法 → 真实入口跑一次 → 把命令与输出写进 todo 完成依据。

quick 不建 spec、不写 docs；若中途发现需要规格或跨层，停下改计划（删除/新增 todo），不要硬塞。

## 三、standard：spec-kit 七步

每个 todo 对应一个 `spec::*` 能力工具，工具会自动附带方法书，不需要另行 `skill::read`：

1. `spec::new` 建 `specs/<NNN>-<slug>/`；
2. `spec::specify` 写用户故事与 FR/SC；
3. `spec::clarify` 消除歧义（一次问全，最多三问）；
4. `spec::plan` 技术计划；
5. `spec::tasks` 拆成可独立验收的任务；
6. `spec::analyze` 一致性检查（规格/计划/任务互相矛盾就回去改）；
7. `spec::implement` + `spec::verify`。

按需插入：`spec::research`（外部资料）、`spec::data-model`、`spec::contracts`、`spec::quickstart`、`spec::tests`、`spec::checklist`。
实现阶段读 `waw-stage-implement`；验收阶段读 `waw-stage-verify`。

**一致性优先于进度**：规格、计划、任务三处说法不一致时，先修文档再写代码；不要用代码「兼容」自相矛盾的需求。

## 四、测试先行（C4）

1. 用 `spec::tests` 或既有测试框架写**会失败**的用例，先跑一次确认是红的。
2. 实现到绿；不要改测试来迁就实现，除非能说明原断言是错的。
3. 记录：失败输出、通过输出、断言覆盖的行为清单。
4. 没有测试设施时，用一条可重放的脚本/命令代替，并说明为何没有单测。

## 五、验收证据

- 一条可复跑的命令或一个可观察现象；
- 标准功能：spec 的验收场景逐条通过 + checklist 勾选；
- 测试先行：先红后绿的记录；
- 与需求不符或未覆盖的点写在总结里，不要省略。

## 六、常见错误

- **quick 当万能**：多文件、跨层、需要别人验收的需求压成三步，最后没有验收依据。
- **spec 流程走形式**：规格没消歧就往下写，任务拆得不可独立验收。
- **只跑单测**：没有在真实入口验证；用户路径与测试路径经常不同。
- **顺手重构**：交付链路只做本次需求，重构另开计划。
- **改测试迁就实现**：等于把回归网剪断。
- **跳过 `spec::analyze`**：一致性检查是发现「规格和任务对不上」的最后一道门。

## 七、切换点

- 动手前想先只读扫一遍目标范围的漏洞与缺口 → `waw-playbook-preflight-audit`。
- 需求含糊、无法写验收 → `waw-spec-clarify`（或先 `misc::ask_human` 一次问全）。
- 改动涉及协议/数据/发布 → `waw-playbook-deep-change`。
- 交付后要审验/上线 → `waw-playbook-verify-release`。
- 多文件可并行、或有长任务 → `waw-playbook-orchestrate`。
