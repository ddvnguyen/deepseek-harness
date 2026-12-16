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

// Stage 2B: RRSI search loop modules
export {
  calibrate,
  type CalibrationResult,
  type TaskCalibration,
} from './calibration.js'

export {
  selectRRSI,
  computeDeltaC,
  computeDeltaS,
  type RRSICandidate,
  type SelectionConfig,
  type SelectionResult,
} from './rrsi-selection.js'

export {
  validateHeldout,
  validateHeldoutBatch,
  type HeldoutValidation,
  type HeldoutOptions,
} from './heldout-gate.js'

export {
  shouldTestPruning,
  testPruneItem,
  testPruneSet,
  addToPruneSet,
  removePrunedItems,
  type PruneItem,
  type PruneSet,
  type PruneTestResult,
  type PruneTestOptions,
} from './prune-set.js'

export {
  runPPC,
  writePPCResult,
  type PPCProbe,
  type PPCConfig,
  type PPCResult,
} from './ppc.js'
