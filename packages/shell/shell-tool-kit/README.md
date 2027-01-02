---
description: "Shared non-plugin runtime kit for model-facing one-shot shell tools (bash and pwsh)."
kind: "library"
---

# @deepseek-ai/dsh-shell-tool-kit

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-shell-tool-kit` holds the shared non-plugin runtime logic used by `@deepseek-ai/dsh-tool-bash` and `@deepseek-ai/dsh-tool-pwsh`: background job adaptation, model-facing result rendering, escalation approval, and parameterized tool registration (`applyShellTool`). Neither plugin duplicates the other's lifecycle or rendering code; each supplies only its shell dialect (descriptions, workdir resolution, prompt section, and optional exec-host runner).

## Exports

- `applyShellTool`, `ShellToolConfigSchema`, `validateShellArgs`, `canonicalShellResult`, `presentShellCall`, `presentShellResult`, `shellLaunchFailure`, `toolAborted`, `BACKGROUND_OUTPUT_PROPERTIES`, `BACKGROUND_UNAVAILABLE`
- `processJob`, `processOutcome`, `processSources`, `ringDelta`
- `renderResult`, `renderPromoted`, `renderJobRead`, `parseExitStatus`
