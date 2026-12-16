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
import type { BenchmarkSuite, TelemetrySummary } from './types.js'
import { runBenchmark } from './replay.js'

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
  } = options

  const suite = JSON.parse(readFileSync(suitePath, 'utf-8')) as BenchmarkSuite
  const taskCalibrations: TaskCalibration[] = []

  for (const task of suite.tasks) {
    const runs: CalibrationRun[] = []

    for (let i = 0; i < runsPerTask; i++) {
      // Run the full benchmark suite once; we only use this task's result
      const results = await runBenchmark(suitePath, specPath, {})

      const result = results.find(r => r.taskId === task.id)
      if (!result) {
        throw new Error(`Calibration run ${i + 1} for task ${task.id} returned no result`)
      }

      runs.push({
        taskId: task.id,
        passed: result.passed,
        telemetry: result.metrics,
        graderOutput: result.graderOutput,
        error: result.error,
      })
    }

    // Aggregate this task's runs
    const passedCount = runs.filter(r => r.passed).length
    const passRate = passedCount / runs.length
    const totalTokens = runs.map(r => r.telemetry.totalTokens)
    const s0 = median(runs.map(r => (r.passed ? 1 : 0)))
    const c0 = median(totalTokens)
    const delta = std(totalTokens)

    taskCalibrations.push({
      taskId: task.id,
      runs: runs.length,
      passRate,
      s0,
      c0,
      delta,
      runs_detail: runs,
    })
  }

  // Aggregate across tasks
  const s0_total = median(taskCalibrations.map(t => t.s0))
  const c0_total = median(taskCalibrations.map(t => t.c0))
  const delta_total = median(taskCalibrations.map(t => t.delta))

  // Check reversal condition: if delta swamps meaningful differences
  // Meaningful difference threshold: if delta > reversalThreshold * |S_0|, noise dominates
  const reversal_triggered = s0_total > 0 && delta_total > reversalThreshold * Math.abs(s0_total)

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
