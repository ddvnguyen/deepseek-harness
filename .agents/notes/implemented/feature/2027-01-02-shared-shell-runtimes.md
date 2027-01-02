---
description: "Supersede the deliberate Bash/PowerShell mirror policy by extracting parameterized shared shell runtimes into dsh-shell, dsh-shell-tool-kit, and dsh-persistent-shell-tool-kit."
status: implemented
---

# Shared parameterized shell runtimes

English | [中文](2027-01-02-shared-shell-runtimes.zh.md)

## Context

The [pwsh tool bash parity decision](../../archived/feature/2026-08-02-pwsh-tool-bash-parity.md) previously kept four PowerShell packages as deliberate call-for-call mirrors of their Bash twins behind 18 `jscpd:ignore-start` blocks. Drift already occurred: `packages/shell/pwsh-sandbox/src/helpers.ts` retained 112 lines of copied diagnostic logic that `bash-sandbox` re-exported from `@deepseek-ai/dsh-sandbox`.

## Decision

Supersede the deliberate-mirror decision with parameterized shared runtimes while preserving every public package name, exported symbol, Cordis service registration, Schemastery config schema, and dialect-specific behavior:

- **Sandbox diagnostics:** `packages/shell/pwsh-sandbox/src/helpers.ts` re-exports `isRunnerSpawnFailure`, `classifyRunnerFailure`, and `matchesSignature` from `@deepseek-ai/dsh-sandbox`, matching `bash-sandbox`.
- **Local and sandbox executors (`@deepseek-ai/dsh-shell`):** `LocalShellExecutor` and `SandboxShellHelper` centralize subprocess lifecycle, deadlines, `executeArgv`, confinement wrapping, `processFacts` tracking, and settlement classification. `bash-local`, `pwsh-local`, `bash-sandbox`, and `pwsh-sandbox` are thin subclasses supplying only dialect config, `envOverrides`, `errorPrefix`, and `argv(spec)`.
- **One-shot shell tools (`@deepseek-ai/dsh-shell-tool-kit`):** A non-plugin library package owns background job adaptation, result rendering, escalation approval, and `applyShellTool`. `dsh-shell` stays a Service Definition (avoiding a `shell → shell-env → shell` cycle). `tool-bash` and `tool-pwsh` are thin leaves supplying dialect strings, workdir resolution, and `tool-bash`'s optional exec-host runner.
- **Persistent shell tools (`@deepseek-ai/dsh-persistent-shell-tool-kit`):** A non-plugin library package over `@deepseek-ai/dsh-terminal` (never `@deepseek-ai/dsh-shell`) owns the session registry, polling loop, scrollback retention, timeout handling, and reset contract. `tool-bash-persistent` and `tool-pwsh-persistent` pass quoting, wrapping, marker prefixes, status regex, trailing-newline trimming, echo stripping, init command, and messages.

## Consequences

- Zero `jscpd:ignore-start` suppressions remain across `packages/shell/`.
- Fixes to executor lifecycle, sandbox diagnostics, job adaptation, rendering, or PTY polling land once for both Bash and PowerShell.
- `dsh-shell-tool-kit` and `dsh-persistent-shell-tool-kit` are declared as peer dependencies of their consumer tool plugins (no `SAFE_HOST_DEPENDENCY_EXPORTS` or `DUPLICATE_SAFE_PACKAGES` exceptions added).
