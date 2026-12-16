/**
 * Type definitions for RSI SurfaceSpec evaluation.
 */

/**
 * Surface specification for a dsh evaluation.
 */
export interface SurfaceSpec {
  name: string
  version: string
  prompt: {
    system: string
    context?: string
    variables?: Record<string, string>
  }
  skills: Array<{
    name: string
    path: string
    priority?: number
    enabled?: boolean
  }>
  tools: {
    enabled?: string[]
    disabled?: string[]
    config?: Record<string, unknown>
  }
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
}

/**
 * Benchmark suite definition.
 */
export interface BenchmarkSuite {
  name: string
  tasks: ReplayTask[]
  runsPerTask?: number
  aggregation?: Record<string, unknown>
}

export interface PromptConfig {
  system: string
  context?: string
  variables?: Record<string, string>
}

export interface SkillConfig {
  name: string
  path: string
  priority?: number
  enabled?: boolean
}

export interface ToolConfig {
  enabled?: string[]
  disabled?: string[]
  config?: Record<string, Record<string, unknown>>
}

export interface LimitsConfig {
  maxTokens?: number
  maxSteps?: number
  maxDurationMs?: number
  maxCompactions?: number
}

export interface TaskSetup {
  files?: Record<string, string>
  gitState?: string | Record<string, unknown>
  commands?: string[]
}

export interface GraderConfig {
  type: 'command'
  command: string
  expectExitCode?: number
  expectOutput?: string
  timeoutMs?: number
}
