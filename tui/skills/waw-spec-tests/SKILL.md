---
name: waw-spec-tests
description: 规格阶段 tests（spec-kit）：把验收场景落成测试用例，先写失败再实现。
---

# 规格阶段：测试设计

进入条件：`scaffoldStep === 'spec-tasks'`，spec 的验收场景与 tasks 的拆分已成形。
产出 `tests.md`——用例与需求一一对应，供 implement 先写测试、verify 复跑。

## 输入

```
spec::read { artifact: "spec", section: "user-scenarios-testing" }
spec::read { artifact: "spec", section: "success-criteria" }
spec::read { artifact: "spec", section: "requirements" }
spec::read { artifact: "tasks" }
```

## 每条用例写什么

| 项       | 要求                                           |
| -------- | ---------------------------------------------- |
| 编号     | `TC###`，全局递增                              |
| 覆盖     | `FR-###` / `SC-###` / 验收场景，一一对应       |
| 层       | 单测 / 集成 / 端到端；说明为什么是这一层       |
| 前置     | 数据、账号、开关、mock                         |
| 步骤     | 可执行的动作，不写"正常操作"                   |
| 预期     | 可判定的结果（值、状态码、错误信息）           |
| 失败路径 | 至少一条：空值、越权、重复、超时（按相关性选） |

## 硬规则

- 每个 P1 验收场景至少一条用例；没有用例覆盖的 FR/SC 要写进 `## Gaps`。
- 测试先失败再通过：写下当前应失败的理由（缺实现/缺路由）。
- 不写依赖真实外部服务且无法复跑的用例；必须依赖时写清替身方案。
- 测试代码放哪、跑什么命令，写在 `## Running` 一节。

## 出口

`spec::tests { feature, mode: "overwrite", content }`；tasks 里的测试任务指向这些 TC 编号；todo 完成。
