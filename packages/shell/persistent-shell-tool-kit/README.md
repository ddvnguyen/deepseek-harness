---
description: "Shared non-plugin PTY session runtime for persistent shell tools (tool-bash-persistent and tool-pwsh-persistent)."
kind: "library"
---

# @deepseek-ai/dsh-persistent-shell-tool-kit

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-persistent-shell-tool-kit` owns the shared owner-scoped PTY session registry, polling loop, scrollback retention, timeout handling, and reset contract for `@deepseek-ai/dsh-tool-bash-persistent` and `@deepseek-ai/dsh-tool-pwsh-persistent`. It depends on `@deepseek-ai/dsh-terminal` and never on `@deepseek-ai/dsh-shell`.

## Exports

- `applyPersistentShellTool`, `createPersistentShellToolConfigSchema`
- Types: `PersistentShellToolConfig`, `PersistentShellDialect`, `CommandMarkers`
