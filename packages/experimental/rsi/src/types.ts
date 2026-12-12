/**
 * Core type definitions for the RSI toolkit.
 *
 * These types describe the declarative SurfaceSpec format, worktree
 * evaluation options, and telemetry extraction results.
 */

/**
 * Declarative description of an agent's configuration.
 *
 * A SurfaceSpec captures everything that defines an agent's behavior:
 * prompts, skills, tool configuration, and resource limits. Specs are
 * version-controlled and can be evaluated in isolated worktrees.
 */
export interface SurfaceSpec {
  /** Unique identifier for this agent configuration. */
  name: string
  /** Semver version of this configuration. */
  version: string
  /** System prompt and optional context additions. */
  prompt: PromptConfig
  /** Skills to load, in priority order. */
  skills: SkillConfig[]
  /** Tool enablement and configuration. */
  tools: ToolConfig
  /** Resource limits for evaluation runs. */
  limits: LimitsConfig
  /** Optional metadata for documentation. */
  metadata?: Record<string, unknown>
}

/**
 * Prompt configuration for an agent.
 */
export interface PromptConfig {
  /** System prompt text. */
  system: string
  /** Optional additional context appended to the system prompt. */
  context?: string
  /** Optional prompt template variables. */
  variables?: Record<string, string>
}

/**
 * Skill configuration entry.
 */
export interface SkillConfig {
  /** Skill identifier. */
  name: string
  /** Path to the skill definition file, relative to the spec. */
  path: string
  /** Optional skill priority (higher loads first). */
  priority?: number
  /** Optional enable/disable flag. */
  enabled?: boolean
}

/**
 * Tool configuration for an agent.
 */
export interface ToolConfig {
  /** Tools explicitly enabled. Empty array means all tools enabled. */
  enabled?: string[]
  /** Tools explicitly disabled (overrides enabled). */
  disabled?: string[]
  /** Tool-specific configuration overrides. */
  config?: Record<string, Record<string, unknown>>
}

/**
 * Resource limits for evaluation runs.
 */
export interface LimitsConfig {
  /** Maximum total tokens (prompt + completion). */
  maxTokens?: number
  /** Maximum number of steps in a single task. */
  maxSteps?: number
  /** Maximum wall-clock time in milliseconds. */
  maxDurationMs?: number
  /** Maximum number of compaction events before failing. */
  maxCompactions?: number
}

/**
 * Options for worktree-based evaluation.
 */
export interface EvaluateOptions {
  /** Path to the SurfaceSpec JSON file. */
  specPath: string
  /** Path to the task definition JSON file. */
  taskPath: string
  /** Base git branch for the worktree. */
  baseBranch?: string
  /** Root directory for DSH_HOME isolation. */
  dshHome?: string
  /** Root directory for DSH_AGENTS_HOME isolation. */
  dshAgentsHome?: string
  /** Preserve the worktree after evaluation (for debugging). */
  preserveWorktree?: boolean
  /** Timeout for the entire evaluation in milliseconds. */
  timeoutMs?: number
}

/**
 * Result of a worktree evaluation.
 */
export interface EvaluateResult {
  /** Task identifier. */
  taskId: string
  /** Whether the task passed the grader. */
  passed: boolean
  /** Extraction metrics. */
  metrics: TelemetrySummary
  /** Path to the raw NDJSON telemetry file. */
  telemetryPath: string
  /** Path to the session JSONL file. */
  sessionPath: string
  /** Grader output (stdout/stderr). */
  graderOutput?: string
  /** Error message if evaluation failed. */
  error?: string
}

/**
 * Summary of telemetry extracted from a run.
 */
export interface TelemetrySummary {
  /** Total prompt tokens across all steps. */
  promptTokens: number
  /** Total completion tokens across all steps. */
  completionTokens: number
  /** Total tokens (prompt + completion). */
  totalTokens: number
  /** Number of steps executed. */
  steps: number
  /** Number of compaction events. */
  compactions: number
  /** Total tokens freed by compaction. */
  tokensFreedByCompaction: number
  /** Wall-clock duration in milliseconds. */
  durationMs: number
  /** Per-step details. */
  stepDetails: StepDetail[]
  /** Compaction event details. */
  compactionDetails: CompactionDetail[]
}

/**
 * Detail for a single step.
 */
export interface StepDetail {
  /** Step index (0-indexed). */
  stepIndex: number
  /** Prompt tokens for this step. */
  promptTokens: number
  /** Completion tokens for this step. */
  completionTokens: number
  /** Total tokens (prompt + completion). */
  totalTokens: number
  /** Timestamp when this step completed. */
  timestamp: number
}

/**
 * Detail for a compaction event.
 */
export interface CompactionDetail {
  /** Compaction index (0-indexed). */
  compactionIndex: number
  /** Tokens before compaction. */
  tokensBefore: number
  /** Tokens after compaction. */
  tokensAfter: number
  /** Tokens freed by this compaction. */
  tokensFreed: number
  /** Timestamp when compaction occurred. */
  timestamp: number
  /** Optional summary text from compaction. */
  summary?: string
}

/**
 * Task definition for replay benchmarks.
 */
export interface ReplayTask {
  /** Unique task identifier. */
  id: string
  /** Human-readable task name. */
  name: string
  /** Setup configuration. */
  setup: TaskSetup
  /** Prompt to send to the agent. */
  prompt: string
  /** Grader configuration. */
  grader: GraderConfig
  /** Metrics to extract and compare. */
  metrics: string[]
}

/**
 * Task setup configuration.
 */
export interface TaskSetup {
  /** Files to create/modify before running. */
  files?: Record<string, string>
  /** Git state to set up (e.g., 'HEAD~1' for a specific commit). */
  gitState?: string
  /** Additional setup commands to run. */
  commands?: string[]
}

/**
 * Grader configuration.
 */
export interface GraderConfig {
  /** Grader type: 'command' for shell-based grading. */
  type: 'command'
  /** Shell command to run for grading. */
  command: string
  /** Expected exit code (default: 0). */
  expectExitCode?: number
  /** Optional expected output substring match. */
  expectOutput?: string
  /** Timeout for the grader in milliseconds. */
  timeoutMs?: number
}

/**
 * Benchmark suite definition.
 */
export interface BenchmarkSuite {
  /** Suite identifier. */
  name: string
  /** Tasks in this suite. */
  tasks: ReplayTask[]
  /** Number of runs per task (for variance reduction). */
  runsPerTask?: number
  /** Aggregation method: 'median', 'mean', 'min'. */
  aggregation?: 'median' | 'mean' | 'min'
}
