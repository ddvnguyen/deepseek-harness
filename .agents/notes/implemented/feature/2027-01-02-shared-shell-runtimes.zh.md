---
description: "通过将参数化共享 shell 运行时抽取到 dsh-shell、dsh-shell-tool-kit 与 dsh-persistent-shell-tool-kit，取代 Bash/PowerShell 的刻意镜像策略。"
status: implemented
---

# 参数化共享 shell 运行时

[English](2027-01-02-shared-shell-runtimes.md) | 中文

## 背景

[pwsh 工具与 bash 对齐决策](../../archived/feature/2026-08-02-pwsh-tool-bash-parity.zh.md)此前将四个 PowerShell 包保留为其 Bash 孪生包的刻意逐调用镜像，并使用 18 个 `jscpd:ignore-start` 块抑制重复检测。实际漂移已经发生：`packages/shell/pwsh-sandbox/src/helpers.ts` 仍保留了 112 行复制的诊断逻辑，而 `bash-sandbox` 已从 `@deepseek-ai/dsh-sandbox` 重新导出。

## 决策

以参数化共享运行时取代刻意镜像决策，同时保留所有公开包名、导出符号、Cordis 服务注册、Schemastery 配置 schema 以及方言专属行为：

- **沙箱诊断：** `packages/shell/pwsh-sandbox/src/helpers.ts` 与 `bash-sandbox` 一致，直接从 `@deepseek-ai/dsh-sandbox` 重新导出 `isRunnerSpawnFailure`、`classifyRunnerFailure` 与 `matchesSignature`。
- **本地与沙箱执行器（`@deepseek-ai/dsh-shell`）：** `LocalShellExecutor` 与 `SandboxShellHelper` 集中管理子进程生命周期、超时、`executeArgv`、隔离包装、`processFacts` 跟踪与结算分类。`bash-local`、`pwsh-local`、`bash-sandbox` 与 `pwsh-sandbox` 退化为仅提供方言配置、`envOverrides`、`errorPrefix` 与 `argv(spec)` 的薄子类。
- **单次 shell 工具（`@deepseek-ai/dsh-shell-tool-kit`）：** 非插件库包承载后台任务适配、结果渲染、提权审批与 `applyShellTool`。`dsh-shell` 保持为服务定义包（避免 `shell → shell-env → shell` 循环依赖）。`tool-bash` 与 `tool-pwsh` 为薄叶子插件，仅提供方言文案、工作目录解析及 `tool-bash` 的可选 exec-host 运行器。
- **持久 shell 工具（`@deepseek-ai/dsh-persistent-shell-tool-kit`）：** 基于 `@deepseek-ai/dsh-terminal`（绝不依赖 `@deepseek-ai/dsh-shell`）的非插件库包承载会话注册表、轮询循环、回滚保留、超时处理与重置契约。`tool-bash-persistent` 与 `tool-pwsh-persistent` 仅传入转义、包装、marker 前缀、状态正则、尾随换行裁剪、回显剥离、初始化命令与消息。

## 后果

- `packages/shell/` 下不再保留任何 `jscpd:ignore-start` 抑制标记。
- 执行器生命周期、沙箱诊断、任务适配、渲染或 PTY 轮询的修复只需修改一处即可同时覆盖 Bash 与 PowerShell。
- `dsh-shell-tool-kit` 与 `dsh-persistent-shell-tool-kit` 作为消费方工具插件的 peerDependencies 声明（不向 `SAFE_HOST_DEPENDENCY_EXPORTS` 或 `DUPLICATE_SAFE_PACKAGES` 添加例外）。
