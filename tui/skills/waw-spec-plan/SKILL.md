---
name: waw-spec-plan
description: 规格阶段 plan（spec-kit）：把 spec 转成技术计划——技术上下文、宪法门槛、研究项、数据模型与契约。
---

# 规格阶段：技术计划

进入条件：`scaffoldStep === 'spec-plan'`，spec 已澄清。产出 `plan.md`，以及按需的
`research.md`、`data-model.md`、`contracts/`、`quickstart.md`。

## 输入（按需读，不整篇）

```
spec::read { artifact: "spec", section: "requirements" }
spec::read { artifact: "spec", section: "success-criteria" }
spec::read { artifact: "constitution" }
```

再读项目自己的 `CLAUDE.md` / `AGENTS.md` 与相关代码（`codemap` / `rg`）确认现状。

## 步骤

1. **Technical Context**：语言/版本、主要依赖、存储、测试方式、目标平台、性能与规模。
   不确定的写 `NEEDS CLARIFICATION`，不要编。
2. **Constitution Check**：逐条对照宪法；违反项要么改设计，要么在
   `## Complexity Tracking` 写清为什么必须、更简单的方案为什么不行。门槛不过不许开工。
3. **Phase 0 研究**：每个 `NEEDS CLARIFICATION` 变成一条研究项，查代码/文档/依赖，
   结论用 `spec::research` 写进 `research.md`（每条：问题 → 结论 → 依据）。
4. **Phase 1 设计**：
   - 数据 → `spec::data-model` 写 `data-model.md`（实体、字段、关系、约束、状态迁移）
   - 对外接口 → `spec::contracts` 写 `contracts/`（每个契约一个文件）
   - 跑通用法 → `spec::quickstart` 写 `quickstart.md`
   - 目录落点 → `plan.md` 的 `## Project Structure`，写真实路径
5. **复查门槛**：设计完成后按宪法再查一遍；新违反项回到步骤 2。

## 硬规则

- 计划必须落在**本仓库真实存在的结构**上（先读目录与调用点，不要发明新层）。
- 每步可验证：说明改完看什么（命令、测试、现象）。
- 影响面写清楚：谁依赖、改哪几层、数据/协议是否变。
- 不做实现，不改源码；发现 spec 有误就回到 clarify 补一条，不要在这里悄悄改口径。

## 出口

`spec::plan { mode: "overwrite", content }`；
数据/契约/研究/快速验证分别用 `spec::data-model` / `spec::contracts` / `spec::research` / `spec::quickstart`。todo 完成。
