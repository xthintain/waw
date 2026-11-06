---
name: waw-spec-data-model
description: 规格阶段 data-model（spec-kit）：把 plan 里的数据设计写成实体、字段、关系、约束与状态迁移。
---

# 规格阶段：数据模型

进入条件：`scaffoldStep === 'spec-plan'`，spec 的需求已稳定。
产出 `data-model.md`；只描述数据形状与约束，不写 ORM/表名/迁移脚本。

## 输入

```
spec::read { artifact: "spec", section: "requirements" }
spec::read { artifact: "plan", section: "technical-context" }
```

已有 schema 时先读现状，确认是新增、复用还是迁移。

## 写法

1. **实体**：名称、用途、所属边界。每个实体一节。
2. **字段**：名称、类型、必填、默认值、唯一性、索引需求。
3. **关系**：基数（1:1 / 1:N / N:N）、级联删除与否、引用完整性。
4. **状态迁移**：状态 → 触发条件 → 结果 → 失败路径。
5. **约束**：并发、幂等、审计、保留期限；与宪法冲突的写进 plan 的 Complexity Tracking。

- 不确定的类型/长度写 `NEEDS CLARIFICATION`。
- 敏感字段标注存储与访问要求，不写具体加密实现。

## 出口

`spec::data-model { feature, mode: "overwrite", content }`；todo 完成。
