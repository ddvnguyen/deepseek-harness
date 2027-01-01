---
description: "Define editable dsh surfaces, evaluate tasks in isolated worktrees, extract telemetry, and run replay benchmarks."
kind: "package-reference"
---

# @deepseek-ai/dsh-rsi

English | [中文](README.zh.md)

## Summary

Measure a `dsh` configuration before adopting it: describe editable surfaces in a SurfaceSpec, run a pinned task in an isolated git worktree, and read billed token, compaction and guard-trigger telemetry. Compare a candidate overlay with the composed profile so a whole-row patch cannot silently drop incumbent keys, then replay dev and held-out tasks with deterministic command graders. The package is an evaluation toolkit, not a runtime plugin; it writes only under its scratch root and live runs need `DEEPSEEK_API_KEY`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The toolkit measures agent configurations without polluting production state:

- **SurfaceSpec**: Declares the six `dsh` surfaces patchable through `--patch` / Cordis overlays (`dsh_instructions`, `dsh_system_prompt`, `dsh_guard`, `dsh_compaction`, `dsh_tools_mode`, `skill`).
- **Worktree evaluator**: Runs one task in an isolated git worktree with `DSH_HOME`/`DSH_AGENTS_HOME` overrides, `DSH_PERMISSION_MODE=danger-full-access`, and launch-time credentials.
- **Config guard**: Compares `--dump-config-schema` / `--dump-config` output so a whole-row overlay replacement never silently drops incumbent keys.
- **Telemetry extraction**: Reads billed tokens from `--json` `step_end.usage`, plus compaction and `repeat-tool-reminder` events from persisted `session.vN.jsonl[.zstd]` logs (the `--json` projection omits both).
- **Replay benchmarks**: Replays deterministic tasks with command graders from `benchmarks/mmx-replay/`.
- **MMX run scoring**: Deterministic port of the MMX run scorer: outcome, verification, efficiency, and identity components renormalized over sourced weights, plus tier budgets, expected scores, and model-fit labels, pinned by golden vectors.

```bash
# Build the package
pnpm --filter @deepseek-ai/dsh-rsi build

# Run tests
pnpm --filter @deepseek-ai/dsh-rsi test
```

Evaluating one surface against one task from TypeScript:

```typescript
import { evaluate } from '@deepseek-ai/dsh-rsi'

const result = await evaluate('./surface.json', './task.json', {
  // Defaults to /mnt/workspace/tmp/rsi-eval; override per run.
  tmpRoot: '/mnt/workspace/tmp/rsi-eval',
})
console.log(result.passed, result.metrics.totalTokens)
```

A SurfaceSpec addresses the six editable surfaces. At least one must be present; every entry maps to a loader row id in the composed profile:

| Surface | Loader row | Fields |
|---|---|---|
| `dsh_instructions` | `agent-instructions` | `maxBytes`; `appendText` ships as worktree `AGENTS.local.md` (the row has no free-text field) |
| `dsh_system_prompt` | `system-prompt` | `personaPrefix` |
| `dsh_guard` | `repeat-tool-reminder` | `thresholds`, `argumentsPreviewChars` |
| `dsh_compaction` | `tool-result-pruner`, `image-offload` | `thresholdChars`, `headChars`, `tailChars`, `imageOffloadEnabled` |
| `dsh_tools_mode` | `tool-executor-ptc` / `tool-executor-native` | `executor`, `maxParallelSubCalls` (the shared `tools` row rejects both) |
| `skill` | `skill-filesystem` | `name`, `path`, `priority`, `enabled` (mounted with `includeDefaultRoots: false`) |

```json
{
  "name": "concise-guard",
  "version": "1.0.0",
  "surfaces": {
    "dsh_system_prompt": { "personaPrefix": "Be concise." },
    "dsh_guard": { "repeatToolReminder": { "thresholds": [3, 5, 8] } },
    "dsh_compaction": { "toolResultPruner": { "thresholdChars": 8192 } }
  },
  "model": { "provider": "deepseek-official", "model": "deepseek-flash" },
  "limits": { "maxDurationMs": 600000 }
}
```

The evaluator renders this as a top-level Cordis patch array (`--patch` overlay):

```yaml
- id: system-prompt
  config:
    personaPrefix: "Be concise."
- id: repeat-tool-reminder
  config:
    thresholds: [3, 5, 8]
```

`model` also accepts custom provider-route fields: `api`, `baseURL`, `apiKeyEnv`, `displayName`, `models` (each entry taking `id` and optional `name`/`input`/`contextWindow`/`maxTokens`/`reasoningEfforts`), and `envFile`. These emit an `llm-pi-ai` provider profile for that route, or `baseURL`/`apiKeyEnv` on the `llm-deepseek` row for `deepseek-official`. `envFile` (for example `~/.dsh/.env`) supplies credential variables that the isolated `DSH_HOME` would otherwise hide.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`evaluate(specPath, taskPath, options)` runs one task in an isolated worktree:

1. Creates a git worktree under `<tmpRoot>/worktrees`.
2. Applies task setup files/commands and the `AGENTS.local.md` instruction append.
3. Writes `.rsi-overlay.patch.yml` and spawns `dsh --profile headless --patch <overlay> --json <prompt>` with `DSH_HOME`/`DSH_AGENTS_HOME` isolated, `DSH_PERMISSION_MODE=danger-full-access`, and launch-time credentials passed through — `DEEPSEEK_API_KEY`/`DEEPSEEK_BASE_URL`, the pin's `apiKeyEnv`, and entries from its `envFile` (headless disables the credential store, so one-shot jobs resolve the key from the environment).
4. Writes NDJSON stdout to `<tmpRoot>/telemetry/<task>-<ts>.ndjson`, resolves the persisted session log under `<DSH_HOME>/sessions/<projectKey>/<sessionId>/`, and extracts billed usage.
5. Runs the task grader. Pass/fail follows the grader's own exit code against `expectExitCode` (default 0) plus the optional `expectOutput` substring — never the `dsh` process exit code, which is reported separately in `error`.

`buildOverlayEntries`, `renderOverlayYaml`, `buildIsolatedEnv`, `runGrader`, `resolveSessionPath`, and `projectKeyForEval`/`encodeSegmentForEval` (exact ports of the session backend's `projectKey`/`encodeSegment`) are exported for testing.

### Isolation guarantees

- **Git worktree**: Each evaluation runs in a separate worktree, preserving the main working tree; removed afterwards unless `preserveWorktree` is set.
- **DSH_HOME override**: Session persistence lands under an isolated sessions root.
- **DSH_AGENTS_HOME override**: Agent state and skills load from an isolated root, and `skill-filesystem` mounts only `customSkillDirs` (`includeDefaultRoots: false`).
- **Scratch root**: Defaults to `/mnt/workspace/tmp/rsi-eval` (override with `tmpRoot` or `RSI_TMP_ROOT`); nothing is written to `/tmp` or the repo checkout.

### Telemetry extraction

```typescript
import { extractTelemetry } from '@deepseek-ai/dsh-rsi'

const summary = extractTelemetry('run.ndjson', 'session.v4.jsonl.zstd', durationMs)
// summary.promptTokens / completionTokens / totalTokens come from
// step_end usage; summary.compactions / tokensFreedByCompaction from
// compaction/summary shadowedTokenCount and compaction/prune shadow prices;
// summary.repeatReminders counts user/message injections stamped
// { kind: 'repeat-tool-reminder' }.
```

- **Token usage**: Per-step and cumulative prompt/completion tokens from `--json`.
- **Compaction events**: `compaction/summary` shadow prices, standalone `compaction/prune` shadow prices, and `compaction/end` failure details.
- **Guard triggers**: `repeat-tool-reminder` injection count.
- **Step timing**: Total wall duration per run.

### Config guard

```typescript
import { guardOverlayWholeRowReplacement } from '@deepseek-ai/dsh-rsi'

// Compose headless with and without the overlay; fail when a whole-row
// replacement drops incumbent keys.
const diff = guardOverlayWholeRowReplacement('headless', 'candidate.patch.yml')
```

A `--patch` entry replaces its row's whole `config` rather than merging, so an overlay that restates one key of a multi-key row would silently drop the rest. The guard reports dropped keys per row id before the overlay is ever evaluated.

### Replay benchmarks

```typescript
import { runBenchmark, runTask } from '@deepseek-ai/dsh-rsi'

// Dev set only by default; held-out tasks stay out of the iteration loop.
await runBenchmark('benchmarks/mmx-replay/benchmark-suite.json', 'surface.json')
// Include the held_out set for a final validation pass.
await runBenchmark('benchmarks/mmx-replay/benchmark-suite.json', 'surface.json', { includeHeldOut: true })
```

Every task prompt names the exact artifact its grader checks (a prompt/grader mismatch fails review). The 10 dev and 5 held-out tasks are pinned byte-for-byte to real commits in `deepseek-harness`, `moct`, and `multica-x`; each task carries `source.repo`, `source.commit`, `source.path` and a git blob SHA-1 so each source pin is verifiable offline. `source.parentCommit` marks the pre-fix state used as setup; `source.test` records the pinned upstream acceptance test; `source.excerpt` records an exact function/file excerpt by SHA-256.

The corpus mixes `fix` (real upstream bug fixes graded by the commit's own `node:test` or `python3 -I` test), `multi-step`, `tool-loop` (repeated edits across six real scripts with a per-file log, exercising `repeat-tool-reminder`), and `compaction-pressure` (chunked reads of real 40 KB session logs and schemas). Every grader was checked to fail on the pre-fix setup and pass on the pinned fixed state; graders use only Node/Python standard libraries and POSIX tools, with scratch inside the isolated worktree. `packages/experimental/rsi/tests/benchmark-sources.spec.ts` re-verifies blob hashes, task counts, repository coverage and suite/per-task agreement.

- [Source](src/index.ts)
- [Tests](tests/)

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md): package status and delivery rules.
- [SurfaceSpec source](src/surface-spec.ts): validation rules for the surface and benchmark schemas.
- [Replay corpus](../../../benchmarks/mmx-replay/benchmark-suite.json): the pinned dev and held-out task definitions.
- [MMX scoring source](src/scoring.ts): the ported deterministic run scorer.

-----

<a id="model-experience"></a>
## Model Experience

### RSI evaluation toolkit

#### What the model sees

The package registers no prompt, tool or schema. Its evaluator spawns `dsh --profile headless --json --patch <overlay>` against a task worktree and inspects that run's NDJSON stdout and persisted session log; model input changes only through the candidate SurfaceSpec overlay and task files the evaluator writes.

#### Token effect

The evaluator does not change request tokens. It reports billed tokens from `step_end.usage`, compaction shadow prices, and `repeat-tool-reminder` injections so a candidate's token cost can be compared with its baseline.

#### KV Cache effect

Evaluation runs use fresh isolated `DSH_HOME` and worktree paths, so runs do not reuse a production conversation's prefix. The package performs no production request mutation; any cache effect comes from the evaluated SurfaceSpec overlay.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

This package is experimental and does not carry a product-support commitment. APIs may change without notice. Experimental status is independent of optional delivery; see [packages/experimental/README.md](../README.md#status) for the full status definition.

- **No parallel evaluation**: Sequential execution only; parallel worktrees require coordination.
- **No incremental caching**: Each evaluation runs from scratch; no caching of intermediate results.
- **No live smoke in CI**: The 1-task headless smoke needs `DEEPSEEK_API_KEY`; unit, typecheck, and constraint evidence substitute where the key is absent.
- **Grader types**: Only command-based graders are supported; file-content and LLM-based graders are planned.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
