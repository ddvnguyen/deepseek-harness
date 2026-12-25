---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-24-session-external-owner

[English](2026-12-24-session-external-owner.md) | 中文

## 概述

为持久化的会话头部添加可选的 externalOwner 元数据。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-24-session-external-owner
baseline: false
changes:
  - root: "JsonlHeaderLine"
    previous: "2026-12-03-session-origin-rewind"
    after: "a1a11bf229e64271a733c15b7d70441426a4451eef5cf041b4fa3e9cfbb3ac4d"
    decision: same-version
  - root: "SessionHeader"
    previous: "2026-12-03-session-origin-rewind"
    after: "25d7a2fca70877edf45a550a369003a51d8fa37503db1705da4db56664ae80aa"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新读取器接受缺少 externalOwner 的旧头部。旧读取器会在打开或修改会话前验证并拒绝未知头部键，持久化日志保持完整；对于不支持的可选标签，这是安全的拒绝处理。该值仅用于展示，不授予写入权限。

<a id="verification"></a>
## 验证

会话外部跟随、编辑器、租约和观察相关的定向测试通过：4 个文件共 58 项测试。已检查旧头部验证器：它会在会话恢复或修改前拒绝未知键。

<a id="dev-note"></a>
## 开发备注

无。
