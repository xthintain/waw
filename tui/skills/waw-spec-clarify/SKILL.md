---
name: waw-spec-clarify
description: 规格阶段 clarify（spec-kit）：找出 spec 里会导致返工的歧义，一次问全（≤3 问）并写回。
---

# 规格阶段：消歧

进入条件：`scaffoldStep === 'clarify'`，spec 已存在。目标是**消除会导致实现返工的歧义**，
不是把 spec 再写一遍。

## 先看什么

只看 spec 的相关节，不整篇读：

```
spec::read { artifact: "spec", section: "user-scenarios-testing" }
spec::read { artifact: "spec", section: "requirements" }
spec::read { artifact: "spec", section: "success-criteria" }
```

（section 名以 `spec::index` 返回的锚点为准。）

## 找什么

按影响排序，最多保留 3 个：

1. **范围**：P1 到底包含什么、明确不做什么。
2. **数据**：实体的关键字段、唯一性、删除/保留口径。
3. **行为**：失败、空值、并发、重复操作时的结果。
4. **非功能**：量级、时延、权限、审计——只有会改变设计时才问。
5. **外部**：依赖的系统行为、凭据、导入导出格式。

能在代码或文档里查到的，自己查，不要问用户。

## 怎么问

**一次** `misc::ask_human` 把所有问题连同选项和默认建议一起给出；不要一问一答。
每问：问题 + 为什么现在必须定 + 你的推荐选项。

## 写回

在 spec 末尾追加 `## Clarifications` 一节（`spec::clarify { mode:"append", content }`），
每条记成：

```
### Q: <问题>
- 答：<用户选择 / 默认值>
- 影响：<改了哪条 FR/AC>
```

然后只更新受影响的那几节，用 `mode:"replace"` + section，不要整篇覆盖。
没有需要澄清的 → 在 spec 里记一行"无需澄清"，直接进入 plan。

## 出口

调用 `spec::clarify` 写回后 todo 完成，进入 plan。
