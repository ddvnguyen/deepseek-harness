---
description: "面向持久 shell 工具（tool-bash-persistent 与 tool-pwsh-persistent）共享的非插件 PTY 会话运行时。"
kind: "library"
---

# @deepseek-ai/dsh-persistent-shell-tool-kit

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-persistent-shell-tool-kit` 承载 `@deepseek-ai/dsh-tool-bash-persistent` 与 `@deepseek-ai/dsh-tool-pwsh-persistent` 共享的所有者隔离 PTY 会话注册表、轮询循环、回滚保留、超时处理和重置契约。它依赖 `@deepseek-ai/dsh-terminal`，绝不依赖 `@deepseek-ai/dsh-shell`。

## 导出

- `applyPersistentShellTool`、`createPersistentShellToolConfigSchema`
- 类型：`PersistentShellToolConfig`、`PersistentShellDialect`、`CommandMarkers`
