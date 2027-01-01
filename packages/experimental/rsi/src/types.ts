/**
 * Type definitions for RSI SurfaceSpec evaluation.
 *
 * A SurfaceSpec addresses the six M-868 `dsh` Body/Equipment surfaces that are
 * genuinely patchable through `--patch` / Cordis overlays against
 * `packages/bundle/base/cordis.patch.yml`. Every surface maps to one or more
 * loader rows by id; the evaluator renders them as a top-level Cordis patch
 * array (see `packages/boot/app-boot/src/index.ts` `parsePatchList`).
 */

/**
 * Editable `dsh` Body/Equipment surface names (the M-868 `K` taxonomy).
 */
export type KSurfaceName =
  | 'dsh_instructions'
  | 'dsh_system_prompt'
  | 'dsh_guard'
  | 'dsh_compaction'
  | 'dsh_tools_mode'
  | 'skill'

/** All six editable surface names. */
export const K_SURFACE_NAMES: readonly KSurfaceName[] = [
  'dsh_instructions',
  'dsh_system_prompt',
  'dsh_guard',
  'dsh_compaction',
  'dsh_tools_mode',
  'skill',
]

/**
 * `dsh_instructions` surface: the `agent-instructions` row (`AGENTS.md` chain).
 */
export interface DshInstructionsSurface {
  /** Byte cap for the assembled instruction tree (`agent-instructions` `maxBytes`). */
  maxBytes?: number
  /** Extra instruction text appended for this evaluation only. */
  appendText?: string
}

/**
 * `dsh_system_prompt` surface: the `system-prompt` row.
 */
export interface DshSystemPromptSurface {
  /** Deployment persona prefix (`system-prompt` `personaPrefix`). */
  personaPrefix?: string
}

/**
 * `dsh_guard` surface: `repeat-tool-reminder` and `timeout-policy` rows.
 */
export interface DshGuardSurface {
  /** Consecutive-repeat reminder tuning (`repeat-tool-reminder` row). */
  repeatToolReminder?: {
    thresholds?: number[]
    argumentsPreviewChars?: number
  }
  /**
   * Per-tool budget note. `timeout-policy` reads `timeoutMs` from each tool
   * definition, so this surface only documents the eval default; the evaluator
   * does not emit a row for it.
   */
  defaultToolTimeoutMs?: number
}

/**
 * `dsh_compaction` surface: `tool-result-pruner` and `image-offload` rows.
 */
export interface DshCompactionSurface {
  /** Oversized-result pruning budget (`tool-result-pruner` row). */
  toolResultPruner?: {
    thresholdChars?: number
    headChars?: number
    tailChars?: number
  }
  /** Image offload toggle (`image-offload` row `disabled`). */
  imageOffloadEnabled?: boolean
}

/**
 * `dsh_tools_mode` surface: tool executor selection.
 *
 * The shared `tools` row rejects `mode`/`maxParallelSubCalls`
 * (`packages/core/tools/src/index.ts`); execution parallelism lives on the
 * `tool-executor-ptc` row, so this surface targets that row (and disables the
 * native executor when PTC is selected).
 */
export interface DshToolsModeSurface {
  /** Which executor row stays mounted. */
  executor?: 'native' | 'ptc'
  /** Parallel-safe nested call limit (`tool-executor-ptc` `maxParallelSubCalls`). */
  maxParallelSubCalls?: number
}

/**
 * One `skill` surface entry: a skill directory mounted through the
 * `skill-filesystem` row with project/user roots excluded.
 */
export interface SkillSurfaceEntry {
  name: string
  path: string
  priority?: number
  enabled?: boolean
}

/**
 * The six editable surfaces of one evaluation candidate.
 * At least one surface must be present.
 */
export interface KSurfaces {
  dsh_instructions?: DshInstructionsSurface
  dsh_system_prompt?: DshSystemPromptSurface
  dsh_guard?: DshGuardSurface
  dsh_compaction?: DshCompactionSurface
  dsh_tools_mode?: DshToolsModeSurface
  skill?: SkillSurfaceEntry[]
}

/**
 * One model entry in a custom `llm-pi-ai` provider route profile.
 */
export interface PiAiModelPin {
  id: string
  name?: string
  input?: string[]
  contextWindow?: number
  maxTokens?: number
  /** Selectable thinking levels (key = level, value = wire spelling), or `false` to disable reasoning. */
  reasoningEfforts?: Record<string, string | null> | false
}

/**
 * Pinned Brain for one evaluation (`agent-default-model` row).
 * The model weights are out of RSI scope; the pin only fixes the baseline.
 * Route fields (`api`, `baseURL`, `apiKeyEnv`, `displayName`, `models`) emit an
 * `llm-pi-ai` provider profile for custom/self-hosted endpoints; a
 * `deepseek-official` pin emits them on the `llm-deepseek` row instead.
 */
export interface ModelPin {
  provider?: string
  model?: string
  reasoningEffort?: string
  /** Wire protocol for a custom `llm-pi-ai` route (e.g. `openai-completions`). */
  api?: string
  /** Endpoint base for the route (e.g. `http://127.0.0.1:8085/v1`). */
  baseURL?: string
  /** Credential reference (environment-variable name) resolved per request. */
  apiKeyEnv?: string
  /** Label shown by provider selectors; defaults to the provider key. */
  displayName?: string
  /** Explicit model catalog for the route; omitting serves the installed catalog. */
  models?: PiAiModelPin[]
  /**
   * Dotenv file (e.g. `~/.dsh/.env`) read for credential variables missing from
   * the process environment. The evaluator isolates `DSH_HOME`, so the
   * user-level `.env` is not otherwise visible to the spawned `dsh` process.
   */
  envFile?: string
  /** Quality score (0-100) for the pinned model; feeds the run-score record. */
  model_quality?: number
}

/**
 * Surface specification for a dsh evaluation.
 */
export interface SurfaceSpec {
  name: string
  version: string
  surfaces: KSurfaces
  model?: ModelPin
  limits: {
    maxTokens?: number
    maxSteps?: number
    maxDurationMs?: number
    maxCompactions?: number
  }
  metadata?: Record<string, unknown>
}

/**
 * Options for evaluation.
 */
export interface EvaluateOptions {
  specPath: string
  taskPath: string
  baseBranch?: string
  dshHome?: string
  dshAgentsHome?: string
  preserveWorktree?: boolean
  timeoutMs?: number
  worktreeParent?: string
  /** Scratch root for task files and default homes (`/mnt/workspace/tmp/...`). */
  tmpRoot?: string
  /** Model pin overriding `spec.model` for this run. */
  model?: ModelPin
  /** Path to the `dsh` binary (defaults to `PATH` lookup). */
  dshBin?: string
  /** Override the route dotenv file from the resolved model pin. */
  envFile?: string
}

/**
 * Result of evaluation.
 */
export interface EvaluateResult {
  taskId: string
  passed: boolean
  metrics: TelemetrySummary
  telemetryPath: string
  sessionPath: string
  graderOutput?: string
  error?: string
  /** Per-run MMX score record emitted with the evaluation result. */
  runScore?: MmxRunScoreRecord
}

/**
 * Telemetry summary with aggregated metrics.
 */
export interface TelemetrySummary {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  steps: number
  compactions: number
  tokensFreedByCompaction: number
  /** `repeat-tool-reminder` injections observed in the session log. */
  repeatReminders: number
  durationMs: number
  stepDetails: StepDetail[]
  compactionDetails: CompactionDetail[]
}

/**
 * Individual step telemetry detail.
 */
export interface StepDetail {
  stepIndex: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  timestamp: number
}

/**
 * Individual compaction telemetry detail.
 */
export interface CompactionDetail {
  compactionIndex: number
  tokensBefore: number
  tokensAfter: number
  tokensFreed: number
  timestamp: number
  summary?: string
  /** `compaction/end` failure detail when the attempt did not close cleanly. */
  error?: string
}

/**
 * Repository a replay task is pinned to. Only these three repositories are
 * part of the M-855 replay corpus; add others only with an Owner decision.
 */
export type ReplayTaskRepo = 'deepseek-harness' | 'moct' | 'multica-x'

/** Why a replay task exists in the suite. */
export type ReplayTaskKind = 'fix' | 'multi-step' | 'tool-loop' | 'compaction-pressure'

/**
 * Byte-exact source pin for one replay task. `blobSha` is the git blob hash of
 * the content stored at `setup.files[path]`; a verifier can recompute it
 * offline without network access to the source repository.
 */
export interface ReplayTaskSource {
  repo: ReplayTaskRepo
  /** Full 40-hex commit id in the source repository. */
  commit: string
  /** Path of the pinned file in the source repository. */
  path: string
  /** Git blob SHA-1 of the exact embedded content at `path`. */
  blobSha: string
  /** Full 40-hex id of the pre-fix commit for fix-style tasks. */
  parentCommit?: string
  /** Exact excerpt recorded by hash when only one function/file was embedded. */
  excerpt?: {
    sha256: string
    lines: [number, number]
  }
  /** Pinned acceptance test file and its blob hash. */
  test?: {
    path: string
    commit: string
    blobSha: string
  }
  /** Additional pinned paths embedded by a multi-file task. */
  paths?: string[]
}

/**
 * Replay task definition.
 */
export interface ReplayTask {
  id: string
  name: string
  setup: {
    files?: Record<string, string>
    gitState?: Record<string, unknown>
    commands?: string[]
  }
  prompt: string
  grader: {
    type: 'command'
    command: string
    expectExitCode?: number
    expectOutput?: string
    timeoutMs?: number
  }
  metrics: string[]
  /** Pinned upstream source record; required for the curated M-868 suite. */
  source?: ReplayTaskSource
  /** Trigger category (tool-loop and compaction-pressure exercise guards). */
  kind?: ReplayTaskKind
  /** Declared complexity tier (C1-C5); drives the MMX run-score tier budget. */
  complexity_tier?: string
}

/**
 * Benchmark suite definition. The on-disk JSON carries held-out tasks under
 * the `held_out` key; validation exposes them as `heldOut`.
 */
export interface BenchmarkSuite {
  name: string
  tasks: ReplayTask[]
  heldOut: ReplayTask[]
  runsPerTask?: number
  aggregation?: Record<string, unknown>
}

/**
 * Prompt surface fields for a generated harness configuration.
 */
export interface PromptConfig {
  system: string
  context?: string
  variables?: Record<string, string>
}

/**
 * Skill surface fields for a generated harness configuration.
 */
export interface SkillConfig {
  name: string
  path: string
  priority?: number
  enabled?: boolean
}

/**
 * Tool surface fields for a generated harness configuration.
 */
export interface ToolConfig {
  enabled?: string[]
  disabled?: string[]
  config?: Record<string, Record<string, unknown>>
}

/**
 * Run-limit fields for a generated harness configuration.
 */
export interface LimitsConfig {
  maxTokens?: number
  maxSteps?: number
  maxDurationMs?: number
  maxCompactions?: number
}

/**
 * Setup fields for a replay task worktree.
 */
export interface TaskSetup {
  files?: Record<string, string>
  gitState?: string | Record<string, unknown>
  commands?: string[]
}

/**
 * Grader command fields for a replay task.
 */
export interface GraderConfig {
  type: 'command'
  command: string
  expectExitCode?: number
  expectOutput?: string
  timeoutMs?: number
}

/**
 * Resource budget for one MMX complexity tier, mirroring the Go tier table.
 */
export interface MmxTierBudget {
  tier: string
  number: number
  weight: number
  worktimeMin: number
  turns: number
  handoffsMax: number
}

/**
 * Sourced measurements for one MMX run, mirroring the Go ScoreInput.
 * Absent fields stay unsourced and drop out of scoring.
 */
export interface MmxScoreInput {
  /** Every field is optional and may be explicitly undefined when unsourced. */
  tier?: string | undefined
  outcome?: string | undefined
  infraFailure?: boolean | undefined
  expectedWorktimeMin?: number | undefined
  activeWorktimeSec?: number | undefined
  expectedTurns?: number | undefined
  expectedEffTokens?: number | undefined
  effectiveTokens?: number | undefined
  turnsCount?: number | undefined
  toolErrorRate?: number | undefined
  repeatToolLoops?: number | undefined
  acEvidence?: number | undefined
  ciFirstPass?: boolean | undefined
  testsExecuted?: number | undefined
  identity?: number | undefined
  modelQuality?: number | undefined
}

/**
 * Scoring result for one MMX run. Null score fields mean the run was
 * excluded or the component was unsourced; modelFit is '' when no fit
 * label applies.
 */
export interface MmxScoreOutput {
  rawScore: number | null
  expectedScore: number | null
  lift: number | null
  modelAdjScore: number | null
  modelFit: string
}

/**
 * One MMX run-score record emitted per replay run. Field names mirror the
 * server `mmx_run_score` columns. Measurements offline replay cannot observe
 * are null, never 0.
 */
export interface MmxRunScoreRecord {
  /** Declared task complexity tier (C1-C5); null when the task declares none. */
  complexity_tier: string | null
  /** Model-pin quality score (0-100); null when the pin declares none. */
  model_quality: number | null
  /** Active worktime in seconds from telemetry; null when unobservable. */
  active_worktime_sec: number | null
  /** Estimated run cost in USD; not observable in offline replay, always null. */
  cost_usd_est: number | null
  /** Turn count from the session log; null when the session log is missing. */
  turns_count: number | null
  /** JSON-encoded map of tool name to call count; null when the session log is missing. */
  tools_used_json: string | null
  /** JSON-encoded list of loaded skills; not observable in offline replay, always null. */
  skills_loaded: string | null
  /** JSON-encoded identity behavior observations; not observable in offline replay, always null. */
  identity_behavior_json: string | null
  /** Identity score (0-100); not observable in offline replay, always null. */
  identity_score: number | null
  /** Raw composite score (0-100); null on infrastructure failure or missing outcome. */
  raw_score: number | null
  /** Expected score for the tier and model quality; null on infrastructure failure. */
  expected_score: number | null
  /** Harness lift (raw minus expected); null on infrastructure failure. */
  harness_lift: number | null
  /** Scoring formula version that produced this record. */
  scoring_version: number
  /** True when the run failed for infrastructure reasons; score fields stay null. */
  infra_failure: boolean
}
