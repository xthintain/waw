---
name: waw-spec-analyze
description: 规格阶段 analyze（spec-kit）：实现前做跨产物一致性审查——需求覆盖、重复、歧义、宪法违背，只报不改。
---

# 规格阶段：一致性分析

进入条件：`scaffoldStep === 'spec-analyze'`，spec/plan/tasks 都已存在。
**只读审查**：本阶段不改任何产物，除非用户要求。

## 读什么（一次一节）

- `spec::read { artifact: "spec", section: "requirements" }`
- `spec::read { artifact: "spec", section: "success-criteria" }`
- `spec::read { artifact: "tasks" }`（任务清单通常不长，可整篇）
- `spec::read { artifact: "plan", section: "constitution-check" }`
- `spec::read { artifact: "constitution" }`

## 查六项

1. **覆盖**：每条 FR / SC 是否至少有一个任务；每个任务是否都能追到某条需求。
2. **重复**：同一行为被两处不同措辞描述，或两个任务做同一件事。
3. **歧义**：缺少主语、量化、失败路径；能否有两种都说得通的实现。
4. **宪法**：是否有违反且未在 Complexity Tracking 说明。
5. **依赖**：任务之间的"隐式依赖"是否被写成显式依赖；并行标记 `[P]` 是否真的无冲突。
6. **可验收**：每条任务是否都有明确的"做完看什么"。

## 输出

按严重度列findings（每条：位置 → 问题 → 建议的最小修正），
最多 10 条；没有就明确写"未发现阻塞项"。**不要顺手改**；用户同意后回到对应阶段修。

## 出口

先调一次 `spec::analyze { feature }` 拿机械核对结果（缺产物、未覆盖的 FR/SC、未完成任务），
再按上面的六项补充人工审查。审查结论写进 todo 的完成依据；无阻塞项 → 进入 implement，todo 完成。
