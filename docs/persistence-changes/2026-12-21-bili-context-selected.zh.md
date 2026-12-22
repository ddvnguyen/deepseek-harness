---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-21-bili-context-selected

[English](2026-12-21-bili-context-selected.md) | 中文

## 概述

新增普通会话事件 `bili-context/selected`，记录每会话一个粘性的 billion-context 开关选择；会话格式版本不变（same-version）。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-bili-context-selected
baseline: false
changes:
  - root: "event:bili-context/selected"
    previous: null
    after: "71c445f1fff8e11b3ebcb1b33782ecee7b8cbff0ee89a1a48d4a9bf2a6321ed0"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有该事件的日志仍然有效，按 bili 关闭读取，保留原有默认行为，因此新读者通过把缺失折叠为默认关闭的选择来保持历史含义。旧读者遇到带小布尔载荷的新普通事件类型时，将未知记录不透明保留，不执行任何必需功能，因此无需拒绝信号，已接受数据的解释不变。该事件可有可无：选择 bili 关闭始终安全，从不开启的会话行为与此前完全一致。

<a id="verification"></a>
## 验证

以 `pnpm --silent run persistence-changes --record 2026-12-21-bili-context-selected --prose .artifacts/persistence-change.prose.json --json` 记录；`pnpm run verify-persistence-changes --check` 通过，`gen-persistence-catalog` 输出已提交。行为规格：`packages/session/bili-session/tests/bili-session.spec.ts`（10 个测试）通过。

<a id="dev-note"></a>
## 开发备注

无。
