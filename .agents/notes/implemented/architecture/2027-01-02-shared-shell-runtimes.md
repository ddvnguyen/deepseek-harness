# Agent Note: Shared parameterized shell runtimes

Status: implemented

English | [中文](2027-01-02-shared-shell-runtimes.zh.md)

## Problem

The [pwsh tool bash parity decision](../../archived/feature/2026-08-02-pwsh-tool-bash-parity.md) previously kept four PowerShell packages as deliberate call-for-call mirrors of their Bash twins behind 18 `jscpd:ignore-start` blocks. Drift already occurred: `packages/shell/pwsh-sandbox/src/helpers.ts` retained 112 lines of copied diagnostic logic that `bash-sandbox` re-exported from `@deepseek-ai/dsh-sandbox`.

## Decision

Supersede the deliberate-mirror decision with parameterized shared runtimes while preserving every public package name, exported symbol, Cordis service registration, Schemastery config schema, and dialect-specific behavior:

- **Sandbox diagnostics:** `packages/shell/pwsh-sandbox/src/helpers.ts` re-exports `isRunnerSpawnFailure`, `classifyRunnerFailure`, and `matchesSignature` from `@deepseek-ai/dsh-sandbox`, matching `bash-sandbox`.
- **Local and sandbox executors (`@deepseek-ai/dsh-shell`):** `LocalShellExecutor` and `SandboxShellHelper` centralize subprocess lifecycle, deadlines, `executeArgv`, confinement wrapping, `processFacts` tracking, and settlement classification. `bash-local`, `pwsh-local`, `bash-sandbox`, and `pwsh-sandbox` are thin subclasses supplying only dialect config, `envOverrides`, `errorPrefix`, and `argv(spec)`.
- **One-shot shell tools (`@deepseek-ai/dsh-shell-tool-kit`):** A non-plugin library package owns background job adaptation, result rendering, escalation approval, and `applyShellTool`. `dsh-shell` stays a Service Definition (avoiding a `shell → shell-env → shell` cycle). `tool-bash` and `tool-pwsh` are thin leaves supplying dialect strings, workdir resolution, and `tool-bash`'s optional exec-host runner.
- **Persistent shell tools (`@deepseek-ai/dsh-persistent-shell-tool-kit`):** A non-plugin library package over `@deepseek-ai/dsh-terminal` (never `@deepseek-ai/dsh-shell`) owns the session registry, polling loop, scrollback retention, timeout handling, and reset contract. `tool-bash-persistent` and `tool-pwsh-persistent` pass quoting, wrapping, marker prefixes, status regex, trailing-newline trimming, echo stripping, init command, and messages.

## Alternatives considered

**Keep local copies with reduced `jscpd` suppressions.** Rejected because drift had already landed (`pwsh-sandbox/src/helpers.ts` carried 112 stale lines) and every lifecycle, rendering, or polling fix would still land twice.

**Put the shared tool and PTY runtime in `dsh-shell` or `dsh-terminal`.** Rejected because both are Service Definitions: the tool layer would force agent, llm, jobs, tools, and approval peers onto every executor consumer and create a `shell → shell-env → shell` manifest cycle. Separate non-plugin library packages keep the peer boundaries clean.

**Add policy exceptions instead of peer declarations.** Rejected: agents must not edit `SAFE_HOST_DEPENDENCY_EXPORTS` or `DUPLICATE_SAFE_PACKAGES`; declaring the kits as peers keeps the dependency policy intact.

## Consequences

- Zero `jscpd:ignore-start` suppressions remain across `packages/shell/`.
- Fixes to executor lifecycle, sandbox diagnostics, job adaptation, rendering, or PTY polling land once for both Bash and PowerShell.
- `dsh-shell-tool-kit` and `dsh-persistent-shell-tool-kit` are declared as peer dependencies of their consumer tool plugins (no `SAFE_HOST_DEPENDENCY_EXPORTS` or `DUPLICATE_SAFE_PACKAGES` exceptions added).
