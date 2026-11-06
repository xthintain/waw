---
name: waw-spec-constitution
description: 项目宪法（spec-kit）：把不可谈判的工程原则写成可检查的条款，并作为 plan 阶段的门槛。
---

# 规格阶段：项目宪法

进入条件：新项目第一次走 spec 流程，或用户要修改项目原则。宪法只写一次、长期有效；
它不描述某个 feature，而是所有 feature 必须遵守的约束。

## 先看什么

1. `spec::index`——确认是否已有 feature。
2. `spec::read { artifact: "constitution" }`——已有宪法就只读它，不要重写。
3. 项目自己的 `docs/project-principles.md` / `CLAUDE.md` / `AGENTS.md`——宪法应当复述
   这些既有决策，而不是另起一套。

## 写什么

`spec::write { artifact: "constitution", content }`，结构固定：

- **Core Principles**：每条编号、一句话原则、可检查的判定方式（不是口号）。
- **Additional Constraints**：技术/安全/合规约束。
- **Development Workflow**：计划、评审、验证的必经步骤。
- **Governance**：谁可以改、怎么改、版本号与修订记录。

只写会改变实现选择的条款。放之四海皆准的话（"代码要整洁"）删掉。

## 门槛怎么用

plan 阶段会逐条对照宪法；违反且无法说明理由 → 阻塞。所以每条必须能被
"看代码/看运行结果"判定，否则它不是门槛，是愿望。

## 出口

- 宪法写入并读回确认；在 todo 里记下一行"宪法已存在/已更新（版本）"。
- 不改任何实现代码。
