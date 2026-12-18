# packages/experimental/rsi

RSI (Recursive Self-Improvement) toolkit for DeepSeek Harness. Declarative surface specs over the six editable `dsh` Body/Equipment surfaces, isolated worktree evaluation through `dsh --profile headless --json`, telemetry extraction from NDJSON and session logs, and replay-based benchmarks for measurable agent improvement.

## Overview

The RSI toolkit measures agent configurations without polluting production state:

- **SurfaceSpec**: Declarative description of the six `dsh` surfaces genuinely patchable via `--patch` / Cordis overlays (`dsh_instructions`, `dsh_system_prompt`, `dsh_guard`, `dsh_compaction`, `dsh_tools_mode`, `skill`).
- **Worktree Evaluator**: Isolated git worktree evaluation with `DSH_HOME`/`DSH_AGENTS_HOME` overrides, `DSH_PERMISSION_MODE=danger-full-access`, and launch-time credentials.
- **Config Guard**: `--dump-config-schema` / `--dump-config` composition diffs so a whole-row overlay replacement never silently drops incumbent keys.
- **Telemetry Extraction**: Billed tokens from `--json` `step_end.usage`, plus compaction and `repeat-tool-reminder` events from persisted `session.vN.jsonl[.zstd]` logs (the `--json` projection omits both).
- **Replay Benchmarks**: Deterministic task replay with command graders in `benchmarks/mmx-replay/`.

## Quick Start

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

## Architecture

```
src/
├── index.ts              # Main exports
├── types.ts              # SurfaceSpec, K surfaces, telemetry, replay types
├── surface-spec.ts       # SurfaceSpec and BenchmarkSuite validation
├── evaluator.ts          # Overlay rendering, isolated env, worktree runner, grader
├── telemetry.ts          # NDJSON + session-log telemetry extraction
├── config-diff.ts        # Snapshot diffs and --dump-config whole-row guard
└── replay.ts            # Benchmark suite runner and aggregation

benchmarks/mmx-replay/
├── benchmark-suite.json  # 10 dev tasks + 5 held-out tasks (held_out)
├── dev-tasks/            # Per-task copies of the dev set
└── held-out-tasks/       # Per-task copies of the held-out set
```

## SurfaceSpec Schema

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

## Worktree Evaluator

`evaluate(specPath, taskPath, options)` runs one task in an isolated worktree:

1. Creates a git worktree under `<tmpRoot>/worktrees`.
2. Applies task setup files/commands and the `AGENTS.local.md` instruction append.
3. Writes `.rsi-overlay.patch.yml` and spawns `dsh --profile headless --json --patch <overlay>` with `DSH_HOME`/`DSH_AGENTS_HOME` isolated, `DSH_PERMISSION_MODE=danger-full-access`, and `DEEPSEEK_API_KEY`/`DEEPSEEK_BASE_URL` passed through (headless disables the credential store, so one-shot jobs resolve the key from the environment).
4. Writes NDJSON stdout to `<tmpRoot>/telemetry/<task>-<ts>.ndjson`, resolves the persisted session log under `<DSH_HOME>/sessions/<projectKey>/<sessionId>/`, and extracts billed usage.
5. Runs the task grader. Pass/fail follows the grader's own exit code against `expectExitCode` (default 0) plus the optional `expectOutput` substring — never the `dsh` process exit code, which is reported separately in `error`.

`buildOverlayEntries`, `renderOverlayYaml`, `buildIsolatedEnv`, `runGrader`, `resolveSessionPath`, and `projectKeyForEval`/`encodeSegmentForEval` (exact ports of the session backend's `projectKey`/`encodeSegment`) are exported for testing.

### Isolation Guarantees

- **Git worktree**: Each evaluation runs in a separate worktree, preserving the main working tree; removed afterwards unless `preserveWorktree` is set.
- **DSH_HOME override**: Session persistence lands under an isolated sessions root.
- **DSH_AGENTS_HOME override**: Agent state and skills load from an isolated root, and `skill-filesystem` mounts only `customSkillDirs` (`includeDefaultRoots: false`).
- **Scratch root**: Defaults to `/mnt/workspace/tmp/rsi-eval` (override with `tmpRoot` or `RSI_TMP_ROOT`); nothing is written to `/tmp` or the repo checkout.

## Telemetry Extraction

```typescript
import { extractTelemetry } from '@deepseek-ai/dsh-rsi'

const summary = extractTelemetry('run.ndjson', 'session.v4.jsonl.zstd', durationMs)
// summary.promptTokens / completionTokens / totalTokens come from
// step_end usage; summary.compactions / tokensFreedByCompaction from
// compaction/summary shadowedTokenCount and compaction/prune shadow prices;
// summary.repeatReminders counts user/message injections stamped
// { kind: 'repeat-tool-reminder' }.
```

### Extracted Metrics

- **Token usage**: Per-step and cumulative prompt/completion tokens from `--json`.
- **Compaction events**: `compaction/summary` shadow prices, standalone `compaction/prune` shadow prices, and `compaction/end` failure details.
- **Guard triggers**: `repeat-tool-reminder` injection count.
- **Step timing**: Total wall duration per run.

## Config Guard

```typescript
import { guardOverlayWholeRowReplacement } from '@deepseek-ai/dsh-rsi'

// Compose headless with and without the overlay; fail when a whole-row
// replacement drops incumbent keys.
const diff = guardOverlayWholeRowReplacement('headless', 'candidate.patch.yml')
```

A `--patch` entry replaces its row's whole `config` rather than merging, so an overlay that restates one key of a multi-key row would silently drop the rest. The guard reports dropped keys per row id before the overlay is ever evaluated.

## Replay Benchmarks

```typescript
import { runBenchmark, runTask } from '@deepseek-ai/dsh-rsi'

// Dev set only by default; held-out tasks stay out of the iteration loop.
await runBenchmark('benchmarks/mmx-replay/benchmark-suite.json', 'surface.json')
// Include the held_out set for a final validation pass.
await runBenchmark('benchmarks/mmx-replay/benchmark-suite.json', 'surface.json', { includeHeldOut: true })
```

Every task prompt names the exact artifact its grader checks (a prompt/grader mismatch fails review). The 10 dev and 5 held-out tasks are pinned byte-for-byte to real commits in `deepseek-harness`, `moct`, and `multica-x`; each task carries `source.repo`, `source.commit`, `source.path` and a git blob SHA-1 so provenance is verifiable offline. `source.parentCommit` marks the pre-fix state used as setup; `source.test` records the pinned upstream acceptance test; `source.excerpt` records an exact function/file excerpt by SHA-256.

The corpus mixes `fix` (real upstream bug fixes graded by the commit's own `node:test` or `python3 -I` test), `multi-step`, `tool-loop` (repeated edits across six real scripts with a per-file log, exercising `repeat-tool-reminder`), and `compaction-pressure` (chunked reads of real 40 KB session logs and schemas). Every grader was checked to fail on the pre-fix setup and pass on the pinned fixed state; graders use only Node/Python standard libraries and POSIX tools, with scratch inside the isolated worktree. `packages/experimental/rsi/tests/benchmark-provenance.spec.ts` re-verifies blob hashes, task counts, repository coverage and suite/per-task agreement.

## Known Limitations and Deferred Work

- **No parallel evaluation**: Sequential execution only; parallel worktrees require coordination.
- **No incremental caching**: Each evaluation runs from scratch; no caching of intermediate results.
- **No live smoke in CI**: The 1-task headless smoke needs `DEEPSEEK_API_KEY`; unit, typecheck, and constraint evidence substitute where the key is absent.
- **Grader types**: Only command-based graders are supported; file-content and LLM-based graders are planned.

## Model, Token, and KV-Cache Effects

The RSI toolkit is observational — it does not change model behavior, token efficiency, or KV-cache characteristics. Evaluations are designed to minimize noise:

- **Deterministic tasks**: Fixed setup content and POSIX-only graders.
- **Baseline comparison**: Always compare against a known incumbent spec.
- **Multiple runs**: Run each task 3–5 times and report median metrics.

## Experimental Status

This package is experimental and does not carry a product-support commitment. APIs may change without notice. Experimental status is independent of optional delivery; see [packages/experimental/README.md](../README.md#status) for the full status definition.
