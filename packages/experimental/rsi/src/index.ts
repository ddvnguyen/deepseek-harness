/**
 * RSI (Recursive Self-Improvement) toolkit.
 *
 * Provides tools for evaluating agent configurations, extracting telemetry,
 * and running benchmark replays in isolated worktrees.
 */

export type {
  SurfaceSpec,
  PromptConfig,
  SkillConfig,
  ToolConfig,
  LimitsConfig,
  EvaluateOptions,
  EvaluateResult,
  TelemetrySummary,
  StepDetail,
  CompactionDetail,
  ReplayTask,
  TaskSetup,
  GraderConfig,
  BenchmarkSuite,
} from './types.js'

export {
  validateSurfaceSpec,
  validateReplayTask,
  validateBenchmarkSuite,
  parseSurfaceSpec,
  parseBenchmarkSuite,
  type ValidationResult,
} from './surface-spec.js'

export {
  captureSpec,
  compareSnapshots,
  type ConfigSnapshot,
  type ConfigDiffResult,
} from './config-diff.js'

export {
  evaluate,
} from './evaluator.js'

export {
  extractStepsFromTelemetry,
  extractCompactionsFromSession,
  calculateTelemetrySummary,
  extractTelemetry,
} from './telemetry.js'

export {
  runBenchmark,
  runTask,
  aggregateResults,
} from './replay.js'
