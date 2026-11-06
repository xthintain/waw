---
name: waw-spec-specify
description: 规格阶段 specify（spec-kit）：把需求写成可独立验收的用户故事与 FR/SC，禁止技术细节。
---

# 规格阶段：写 spec

进入条件：`currentTodo.scaffoldStep === 'specify'`。本阶段只产出 **spec.md**，
不选技术、不写文件路径、不做接口设计——那些属于 plan。

## 开局

1. `spec::index` 看有没有同名 feature；没有就 `spec::new { name, description }`。
2. `spec::read { artifact: "spec" }` 读模板骨架（只读需要的节）。
3. 需要理解现状时读代码/文档，但 spec 里不出现实现名。

## 核心规则

- **用户故事按优先级排**：P1 是最小可用切片；每个故事能独立开发、独立测试、
  独立交付价值。只实现 P1 也必须是一个可用的 MVP。
- 每个故事写：为什么是这个优先级、**独立验证方式**、Given/When/Then 验收场景
  （至少 1 条，边界与失败路径各考虑一条）。
- **Functional Requirements** 统一编号 `FR-001`…，使用 MUST/SHOULD/MAY；
  每条一个可判定的行为。
- **Success Criteria** 编号 `SC-001`…，必须可度量、与技术无关
  （时间、比例、次数、可观察结果），不能写"更好/更稳"。
- 不明确处**不要猜**：写 `[NEEDS CLARIFICATION: 具体缺什么]`，下一阶段 clarify 消解。
- 假设单列 `## Assumptions`，写明取的是哪个合理默认值。

## 自检（写完前）

- 通篇没有框架名、库名、文件路径、表结构、API 形状。
- 每个 FR 都能被某个验收场景或独立测试覆盖。
- 没有占位符式的空话（"处理各种情况"）。

## 出口

`spec::write { artifact: "spec", mode: "overwrite", content, stage: "clarify" }`
（已有内容时用 section 替换，不要整篇重写）。todo 标记完成后进入 clarify。
