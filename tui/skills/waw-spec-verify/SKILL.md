---
name: waw-spec-verify
description: 规格阶段 verify（spec-kit）：实现后收口——对照 SC/验收场景与 checklist，跑真实复现，补缺项，形成结论。
---

# 规格阶段：验收与收口

进入条件：`scaffoldStep === 'spec-verify'`，tasks.md 已全勾选。

## 三件事

1. **对照验收**：逐条读 `spec` 的验收场景与 `SC-###`，按真实路径复跑
   （命令 / 测试 / 手动操作）。结果只记事实：通过、失败、未验证。
2. **勾检查单**：读 `checklist.md`，逐条判定并勾选；不成立的条目写清原因，
   不要为了好看全勾。需要改文档就回到对应阶段改，不要改检查项本身。
3. **一致性复查**：`spec::read { artifact:"tasks" }` 确认没有遗留 `[ ]`；
   `spec::index` 确认所有产物都有索引且体量合理。

## 判定口径

- **通过**：验收场景全部有真实运行证据，SC 有数据或可观察结果，检查单无失败项。
- **未验证**：能跑但本机条件不足（外部服务、凭据、设备）。如实列出，不写成通过。
- **失败**：场景不成立或 SC 不达标 → 回 implement 补任务，重新走本阶段。

## 收口报告（对用户，简短）

- feature id 与最终 stage；
- 验收结果（通过 / 未验证 / 失败）；
- 未验证项及其原因；
- 任何偏离 spec 的实现与原因。

## 出口

通过 → `spec::write { artifact: "checklist", mode: "append", stage: "verify" }` 记录结论，
todo 完成；失败 → 新增 implement todo 并回到上一阶段。
