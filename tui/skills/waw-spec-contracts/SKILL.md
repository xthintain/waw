---
name: waw-spec-contracts
description: 规格阶段 contracts（spec-kit）：把对外接口写成可核对的契约，一个接口一份文件。
---

# 规格阶段：接口契约

进入条件：`scaffoldStep === 'spec-plan'`，plan 已确定要对外暴露什么。
产出 `contracts/<name>.md`——HTTP、事件、CLI、工具调用各一份，不写实现。

## 输入

```
spec::read { artifact: "spec", section: "requirements" }
spec::read { artifact: "plan", section: "project-structure" }
```

已有接口时读现有实现/文档，契约必须与真实路径和字段一致。

## 每份契约写什么

1. **目的**：谁调用、解决什么问题、不在范围内的是什么。
2. **形状**：方法/事件名、路径、参数与类型、必填与默认值。
3. **成功响应**：状态码/事件名、字段、示例。
4. **失败路径**：每种错误的条件、状态码/错误码、调用方应如何处理。
5. **兼容与版本**：破坏性变更怎么标注；是否需要灰度或兼容期。
6. **幂等与并发**：重复调用的结果、并发写冲突的处理。

- 一个契约一个文件，文件名用 `<name>.md`（如 `http-api.md`、`events.md`）。
- 示例用真实字段名；不要写"返回相应数据"。
- 契约与 spec 冲突时回到 spec 改口径，不要在这里悄悄扩展。

## 出口

`spec::contracts { feature, file, mode: "overwrite", content }`；多份就多调几次；todo 完成。
