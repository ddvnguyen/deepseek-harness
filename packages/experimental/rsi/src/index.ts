/**
 * RSI (Recursive Self-Improvement) toolkit.
 *
 * Provides tools for evaluating agent configurations, extracting telemetry,
 * and running benchmark replays in isolated worktrees.
 */

export type {
  KSurfaceName,
  KSurfaces,
  DshInstructionsSurface,
  DshSystemPromptSurface,
  DshGuardSurface,
  DshCompactionSurface,
  DshToolsModeSurface,
  SkillSurfaceEntry,
  ModelPin,
  PiAiModelPin,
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
  MmxTierBudget,
  MmxScoreInput,
  MmxScoreOutput,
  MmxRunScoreRecord,
} from './types.js'
export { K_SURFACE_NAMES } from './types.js'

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
  dumpConfigSchema,
  dumpConfig,
  parseDumpedRows,
  diffDumpedConfigs,
  guardOverlayWholeRowReplacement,
  defaultDumpRunner,
  type ConfigSnapshot,
  type ConfigDiffResult,
  type DumpedRow,
  type DumpDiffResult,
  type DumpRunner,
} from './config-diff.js'

export {
  buildIsolatedEnv,
  buildOverlayEntries,
  renderOverlayYaml,
  generateOverlay,
  encodeSegmentForEval,
  projectKeyForEval,
  resolveSessionPath,
  extractSessionId,
  buildDshArgs,
  runGrader,
  evaluate,
  RSI_DEFAULT_TMP_ROOT,
  RSI_PERMISSION_MODE,
  type GraderVerdict,
  type IsolatedEnvOptions,
} from './evaluator.js'

export {
  extractStepsFromTelemetry,
  extractCompactionsFromSession,
  countRepeatReminders,
  extractSkillNamesFromSession,
  extractToolCountsFromSession,
  countTurnsFromSession,
  calculateTelemetrySummary,
  extractTelemetry,
} from './telemetry.js'

export {
  runBenchmark,
  runTask,
  aggregateResults,
  type ReplayOptions,
} from './replay.js'

export {
  MMX_SCORING_VERSION,
  scoreRun,
  mmxTierBudgetFor,
  effectiveTokens,
  retroAdjust,
  retroApply,
} from './scoring.js'

export {
  buildRunScoreRecord,
  type RunScoreRecordInput,
} from './run-score-record.js'
