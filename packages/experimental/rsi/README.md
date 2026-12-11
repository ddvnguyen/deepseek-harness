# packages/experimental/rsi

RSI (Recursive Self-Improvement) toolkit for DeepSeek Harness. Declarative surface specs, isolated worktree evaluation, telemetry extraction, and replay-based benchmarks for agent self-improvement experiments.

## Overview

The RSI toolkit enables measuring and improving agent performance without polluting production state:

- **SurfaceSpec**: Declarative JSON/YAML descriptions of agent capabilities, skills, prompts, and tool configurations.
- **Worktree Evaluator**: Isolated git worktree evaluation with DSH_HOME/DSH_AGENTS_HOME override.
- **Telemetry Extraction**: Structured extraction of token usage, compaction events, and session metrics from `--json` NDJSON streams.
- **Replay Benchmarks**: Deterministic task replay with graders for measurable performance comparison.

## Quick Start

```bash
# Build the package
pnpm --filter @deepseek-ai/dsh-experimental-rsi build

# Run tests
pnpm --filter @deepseek-ai/dsh-experimental-rsi test

# Evaluate a surface spec against replay tasks
pnpm dsh-rsi eval --spec surface.json --tasks benchmarks/mmx-replay/tasks.json
```

## Architecture

```
src/
├── index.ts              # Main exports
├── surface-spec.ts       # SurfaceSpec schema and validation
├── evaluator.ts          # Worktree-based isolated evaluator
├── telemetry.ts          # NDJSON telemetry extraction
├── replay.ts             # Benchmark replay runner
└── types.ts              # Shared type definitions

benchmarks/
└── mmx-replay/
    ├── tasks.json        # Replay task definitions
    ├── dev-tasks.json    # Development iteration tasks
    └── held-out-tasks.json  # Held-out evaluation tasks
```

## SurfaceSpec Schema

A SurfaceSpec describes an agent's complete configuration in a declarative format:

```json
{
  "name": "my-agent",
  "version": "1.0.0",
  "prompt": {
    "system": "You are a helpful assistant...",
    "context": "Additional context..."
  },
  "skills": [
    {
      "name": "code-review",
      "path": "skills/code-review.md"
    }
  ],
  "tools": {
    "enabled": ["bash", "read", "write"],
    "disabled": []
  },
  "limits": {
    "maxTokens": 100000,
    "maxSteps": 50
  }
}
```

## Worktree Evaluator

The evaluator runs tasks in isolated git worktrees with overridden environment variables:

```typescript
import { evaluateInWorktree } from '@deepseek-ai/dsh-experimental-rsi'

const result = await evaluateInWorktree({
  surfaceSpec: './specs/agent-v2.json',
  task: './benchmarks/task-1.json',
  baseBranch: 'main',
  env: {
    DSH_HOME: '/tmp/rsi-eval',
    DSH_AGENTS_HOME: '/tmp/rsi-eval/agents'
  }
})

console.log(result.metrics)
// { tokensUsed: 12345, steps: 8, durationMs: 45000, ... }
```

### Isolation Guarantees

- **Git worktree**: Each evaluation runs in a separate worktree, preserving the main working tree.
- **DSH_HOME override**: Session persistence, logs, and temporary files go to the specified directory.
- **DSH_AGENTS_HOME override**: Agent state and skills are loaded from the specified directory.
- **Clean teardown**: Worktree is removed after evaluation (or on failure).

## Telemetry Extraction

Extract metrics from `dsh --json` NDJSON output:

```typescript
import { extractTelemetry } from '@deepseek-ai/dsh-experimental-rsi'

const events = await extractTelemetry('session.ndjson')
// events.usage → { promptTokens, completionTokens, totalTokens }
// events.compaction → [{ type: 'compaction', tokensFreed: 5000 }]
// events.steps → [{ step: 1, tool: 'bash', durationMs: 1234 }]
```

### Extracted Metrics

- **Token usage**: Per-step and cumulative prompt/completion tokens.
- **Compaction events**: Context compaction occurrences with tokens freed.
- **Step timing**: Duration and tool used per step.
- **Session metadata**: Model, temperature, and other configuration.

## Replay Benchmarks

Deterministic task replay with automated grading:

```bash
# Run development tasks
pnpm dsh-rsi replay --suite dev --spec surface.json

# Run held-out evaluation
pnpm dsh-rsi replay --suite held-out --spec surface.json

# Compare two specs
pnpm dsh-rsi compare --specs v1.json,v2.json --suite dev
```

### Task Format

```json
{
  "id": "fix-import-error",
  "name": "Fix TypeScript import error",
  "setup": {
    "files": ["src/broken.ts"],
    "gitState": "HEAD~1"
  },
  "prompt": "The TypeScript compiler is failing with 'Cannot find module'. Fix the import error.",
  "grader": {
    "type": "command",
    "command": "pnpm tsc --noEmit",
    "expectExitCode": 0
  },
  "metrics": ["tokensUsed", "steps", "durationMs"]
}
```

## Configuration

### DSH_HOME and DSH_AGENTS_HOME

When evaluating, set these environment variables to isolate state:

| Variable | Purpose |
|----------|---------|
| `DSH_HOME` | Root for session persistence, logs, and temporary files |
| `DSH_AGENTS_HOME` | Root for agent state and skill loading |

The evaluator creates subdirectories per task to prevent cross-contamination.

### Telemetry Events

The harness emits structured events when `--json` is enabled:

- `step_end`: Step completion with usage and tool information.
- `compaction`: Context compaction with tokens freed.
- `session_end`: Final session summary with cumulative metrics.

## Known Limitations and Deferred Work

- **No parallel evaluation**: Sequential execution only; parallel worktrees require coordination.
- **No incremental caching**: Each evaluation runs from scratch; no caching of intermediate results.
- **Skill filesystem patching**: Current implementation patches skill files in-place; future versions will use proper filesystem overlays.
- **Snapshot coverage**: Replay tasks require manual creation; no automatic generation from session history.
- **Grader types**: Only command-based graders are supported; file-content and LLM-based graders are planned.

## Model, Token, and KV-Cache Effects

The RSI toolkit is observational—it does not change model behavior, token efficiency, or KV-cache characteristics. However, evaluations should be designed to minimize noise:

- **Deterministic tasks**: Use fixed seeds and deterministic tool outputs.
- **Baseline comparison**: Always compare against a known baseline spec.
- **Multiple runs**: Run each task 3–5 times and report median metrics.

## Experimental Status

This package is experimental and does not carry a product-support commitment. APIs may change without notice. Experimental status is independent of optional delivery; see [packages/experimental/README.md](../README.md#status) for the full status definition.