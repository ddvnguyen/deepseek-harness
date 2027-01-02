/**
 * Baseline noise calibration for RRSI Stage 2B.
 *
 * Runs the unchanged incumbent harness N times (default 3) against dev + held-out
 * replay tasks with a pinned Brain, records S_0 (baseline score), C_0 (baseline
 * token cost), and delta (noise floor), then evaluates the Epic M-855 reversal
 * condition: if delta swamps meaningful harness differences, narrow Plane 1 to
 * deterministic replay + task-level PPC on hard tasks only.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import type { TelemetrySummary } from './types.js'
import { runTask } from './replay.js'
import { parseBenchmarkSuite } from './surface-spec.js'
import { createHash } from 'node:crypto'

/**
 * Result of one calibration run (one harness invocation against one task).
 */
export interface CalibrationRun {
  /** Task identifier. */
  taskId: string
  /** Pass/fail from grader. */
  passed: boolean
  /** Telemetry extracted from this run. */
  telemetry: TelemetrySummary
  /** Raw grader output. */
  graderOutput?: string | undefined
  /** Error if the run failed. */
  error?: string | undefined
}

/**
 * Aggregated calibration result for one task across all runs.
 */
export interface TaskCalibration {
  /** Task identifier. */
  taskId: string
  /** Number of successful runs. */
  runs: number
  /** Pass rate (0..1). */
  passRate: number
  /** Variance of pass/fail across runs (pass-rate variance). */
  passRateVariance: number
  /** Median pass count across runs (S_0 for this task). */
  s0: number
  /** Median total tokens across runs (C_0 for this task). */
  c0: number
  /** Standard deviation of total tokens (noise floor delta for this task). */
  delta: number
  /** Individual run results. */
  runs_detail: CalibrationRun[]
}

/**
 * Full calibration report across all tasks.
 */
export interface CalibrationReport {
  /** Number of calibration runs per task. */
  runsPerTask: number
  /** Per-task calibration results. */
  tasks: TaskCalibration[]
  /** Aggregate S_0 across all tasks (median). */
  s0_total: number
  /** Aggregate C_0 across all tasks (median). */
  c0_total: number
  /** Aggregate delta across all tasks (median). */
  delta_total: number
  /** Whether the Epic reversal condition is triggered. */
  reversal_triggered: boolean
  /** Explanation if reversal is triggered. */
  reversal_reason?: string
  /** Timestamp of calibration. */
  timestamp: string
}

/**
 * Options for calibration.
 */
export interface CalibrationOptions {
  /** Path to benchmark suite JSON. */
  suitePath: string
  /** Path to SurfaceSpec JSON (unchanged incumbent). */
  specPath: string
  /** Number of calibration runs per task (default 3). */
  runsPerTask?: number
  /** Threshold for reversal: if delta_total > threshold * |S_0_total|, narrow Plane 1. */
  reversalThreshold?: number
  /** Checkpoint path used to save each run and resume. */
  checkpointPath?: string
  /** Whether to resume from an existing checkpoint (default true). */
  resume?: boolean
}

/**
 * Run calibration against all tasks in the suite, N times each.
 *
 * @param options - Calibration options.
 * @returns Calibration report.
 */
export async function calibrate(options: CalibrationOptions): Promise<CalibrationReport> {
  const {
    suitePath,
    specPath,
    runsPerTask = 3,
    reversalThreshold = 0.5,
    resume = true,
  } = options

  const checkpointPath = options.checkpointPath

  const rawSuiteText = readFileSync(suitePath, 'utf-8')
  const validated = parseBenchmarkSuite(rawSuiteText)
  if (!validated.valid || !validated.value) {
    throw new Error(`Invalid BenchmarkSuite: ${(validated.errors ?? []).join(', ')}`)
  }
  const suite = validated.value
  // Cover both dev and held-out tasks.
  const allTasks = [...(suite.tasks ?? []), ...(suite.heldOut ?? [])]

  const specText = readFileSync(specPath, 'utf-8')
  const suiteHash = createHash('sha256').update(rawSuiteText).digest('hex')
  const specHash = createHash('sha256').update(specText).digest('hex')
  const fingerprint = JSON.stringify({ suiteHash, specHash, runsPerTask })

  // Load checkpoint if resuming.
  let savedRuns: Record<string, CalibrationRun[]> = {}
  if (resume && checkpointPath) {
    try {
      const raw = readFileSync(checkpointPath, 'utf-8')
      const parsed = JSON.parse(raw) as { fingerprint?: string; tasks?: Record<string, CalibrationRun[]> }
      if (parsed && typeof parsed === 'object' && parsed.fingerprint === fingerprint) {
        if (parsed.tasks && typeof parsed.tasks === 'object') {
          savedRuns = parsed.tasks
        }
      }
    } catch {
      savedRuns = {}
    }
  }

  const taskCalibrations: TaskCalibration[] = []

  const persist = () => {
    if (!checkpointPath) return
    const payload = {
      fingerprint,
      tasks: savedRuns,
      runsPerTask,
      timestamp: new Date().toISOString(),
    }
    writeFileSync(checkpointPath, JSON.stringify(payload, null, 2), 'utf-8')
  }

  for (const task of allTasks) {
    const runs: CalibrationRun[] = [...(savedRuns[task.id] ?? [])]

    // Run remaining repeats.
    while (runs.length < runsPerTask) {
      const result = await runTask(suitePath, task.id, specPath, {})
      const run: CalibrationRun = {
        taskId: task.id,
        passed: result.passed,
        telemetry: result.metrics,
        graderOutput: result.graderOutput,
        error: result.error,
      }
      runs.push(run)
      savedRuns[task.id] = [...runs]
      persist()
    }

    // Trim to runsPerTask in case checkpoint had more.
    const trimmed = runs.slice(0, runsPerTask)

    // Aggregate this task's runs
    const passedCount = trimmed.filter(r => r.passed).length
    const passRate = trimmed.length > 0 ? passedCount / trimmed.length : 0
    const totalTokens = trimmed.map(r => r.telemetry.totalTokens)
    const s0 = median(trimmed.map(r => (r.passed ? 1 : 0)))
    const c0 = median(totalTokens)
    const delta = std(totalTokens)
    // Pass-rate variance across runs.
    const passValues: number[] = trimmed.map(r => (r.passed ? 1 : 0))
    const passMean = passValues.length > 0 ? passValues.reduce((a: number, b: number) => a + b, 0) / passValues.length : 0
    const passRateVariance = passValues.length > 0
      ? passValues.reduce((sum, v) => sum + Math.pow(v - passMean, 2), 0) / passValues.length
      : 0

    taskCalibrations.push({
      taskId: task.id,
      runs: trimmed.length,
      passRate,
      passRateVariance,
      s0,
      c0,
      delta,
      runs_detail: trimmed,
    })
  }

  // Aggregate across tasks
  const s0_total = median(taskCalibrations.map(t => t.s0))
  const c0_total = median(taskCalibrations.map(t => t.c0))
  const delta_total = median(taskCalibrations.map(t => t.delta))

  // Reversal condition: noise floor (tokens) swamps baseline token cost.
  const reversal_triggered = c0_total > 0 && delta_total > reversalThreshold * Math.abs(c0_total)

  const report: CalibrationReport = {
    runsPerTask,
    tasks: taskCalibrations,
    s0_total,
    c0_total,
    delta_total,
    reversal_triggered,
    timestamp: new Date().toISOString(),
  }

  if (reversal_triggered) {
    report.reversal_reason = `Noise floor delta (${delta_total}) exceeds ${reversalThreshold * 100}% of baseline score S_0 (${s0_total}). Epic M-855 reversal condition triggered: narrow Plane 1 to deterministic replay + task-level PPC on hard tasks.`
  }

  return report
}

/**
 * Write calibration report to JSON file.
 *
 * @param report - Calibration report.
 * @param outputPath - Path to write report.
 */
export function writeReport(report: CalibrationReport, outputPath: string): void {
  writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8')
}

/**
 * Compute median of an array of numbers.
 *
 * @param values - Array of numbers.
 * @returns Median value.
 */
function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? 0)
}

/**
 * Compute standard deviation of an array of numbers.
 *
 * @param values - Array of numbers.
 * @returns Standard deviation.
 */
function std(values: number[]): number {
  if (values.length === 0) return 0
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const variance = values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / values.length
  return Math.sqrt(variance)
}
