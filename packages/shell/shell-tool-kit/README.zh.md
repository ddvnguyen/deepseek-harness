---
description: "面向模型的单次 shell 工具（bash 与 pwsh）共享的非插件运行时工具包。"
kind: "library"
---

# @deepseek-ai/dsh-shell-tool-kit

[English](README.md) | 中文

## 概述

`@deepseek-ai/dsh-shell-tool-kit` 承载 `@deepseek-ai/dsh-tool-bash` 与 `@deepseek-ai/dsh-tool-pwsh` 共享的非插件运行时逻辑：后台任务适配、面向模型的结果渲染、沙箱提权审批以及参数化工具注册（`applyShellTool`）。两个插件不再复制对方的生命周期或渲染代码；各自仅提供 shell 方言参数（描述、工作目录解析、系统提示段及可选的 exec-host 运行器）。

## 导出

- `applyShellTool`、`ShellToolConfigSchema`、`validateShellArgs`、`canonicalShellResult`、`presentShellCall`、`presentShellResult`、`shellLaunchFailure`、`toolAborted`、`BACKGROUND_OUTPUT_PROPERTIES`、`BACKGROUND_UNAVAILABLE`
- `processJob`、`processOutcome`、`processSources`、`ringDelta`
- `renderResult`、`renderPromoted`、`renderJobRead`、`parseExitStatus`
