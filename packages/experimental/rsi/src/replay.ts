/**
 * Replay runner for benchmark suites.
 *
 * Orchestrates evaluation of multiple tasks and aggregates results.
 */

import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import type { EvaluateOptions, EvaluateResult } from './types.js'
import { validateBenchmarkSuite } from './surface-spec.js'
import { evaluate } from './evaluator.js'

/**
 * Run a benchmark suite.
 *
 * @param suitePath - Path to the benchmark suite JSON file.
 * @param specPath - Path to the SurfaceSpec JSON file.
 * @param options - Additional evaluation options.
 * @returns Array of evaluation results.
 */
export async function runBenchmark(
  suitePath: string,
  specPath: string,
  options: Omit<EvaluateOptions, 'specPath' | 'taskPath'> = {},
): Promise<EvaluateResult[]> {
  // Load and validate suite
  const suiteJson = readFileSync(suitePath, 'utf-8')
  const suiteResult = validateBenchmarkSuite(JSON.parse(suiteJson))
  if (!suiteResult.valid || !suiteResult.value) {
    throw new Error(`Invalid BenchmarkSuite: ${suiteResult.errors.join(', ')}`)
  }

  const suite = suiteResult.value
  const results: EvaluateResult[] = []

  // Run each task
  for (const task of suite.tasks) {
    // Write task to temporary file
    const { writeFileSync, unlinkSync } = await import('node:fs')
    const taskFile = resolve(join(process.cwd(), '.dsh-tasks', `${task.id}.json`))
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(process.cwd(), '.dsh-tasks'), { recursive: true })
    writeFileSync(taskFile, JSON.stringify(task, null, 2))

    try {
      const result = await evaluate({
        specPath,
        taskPath: taskFile,
        ...options,
      })
      results.push(result)
    } catch (err) {
      results.push({
        taskId: task.id,
        passed: false,
        metrics: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          steps: 0,
          compactions: 0,
          tokensFreedByCompaction: 0,
          durationMs: 0,
          stepDetails: [],
          compactionDetails: [],
        },
        telemetryPath: '',
        sessionPath: '',
        error: String(err),
      })
    } finally {
      // Clean up task file
      try {
        unlinkSync(taskFile)
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  return results
}

/**
 * Run a single task from a benchmark suite.
 *
 * @param suitePath - Path to the benchmark suite JSON file.
 * @param taskId - ID of the task to run.
 * @param specPath - Path to the SurfaceSpec JSON file.
 * @param options - Additional evaluation options.
 * @returns Evaluation result.
 */
export async function runTask(
  suitePath: string,
  taskId: string,
  specPath: string,
  options: Omit<EvaluateOptions, 'specPath' | 'taskPath'> = {},
): Promise<EvaluateResult> {
  // Load suite
  const suiteJson = readFileSync(suitePath, 'utf-8')
  const suiteResult = validateBenchmarkSuite(JSON.parse(suiteJson))
  if (!suiteResult.valid || !suiteResult.value) {
    throw new Error(`Invalid BenchmarkSuite: ${suiteResult.errors.join(', ')}`)
  }

  const suite = suiteResult.value
  const task = suite.tasks.find(t => t.id === taskId)

  if (!task) {
    throw new Error(`Task not found: ${taskId}`)
  }

  // Write task to temporary file
  const { writeFileSync, unlinkSync, mkdirSync } = await import('node:fs')
  const taskFile = resolve(join(process.cwd(), '.dsh-tasks', `${task.id}.json`))
  mkdirSync(join(process.cwd(), '.dsh-tasks'), { recursive: true })
  writeFileSync(taskFile, JSON.stringify(task, null, 2))

  try {
    return await evaluate({
      specPath,
      taskPath: taskFile,
      ...options,
    })
  } finally {
    // Clean up task file
    try {
      unlinkSync(taskFile)
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Aggregate results from multiple evaluations.
 *
 * @param results - Array of evaluation results.
 * @returns Aggregated metrics and pass rate.
 */
export function aggregateResults(results: EvaluateResult[]): {
  totalTasks: number
  passedTasks: number
  failedTasks: number
  passRate: number
  totalPromptTokens: number
  totalCompletionTokens: number
  totalTokens: number
  totalSteps: number
  totalCompactions: number
  totalDurationMs: number
  byTask: Map<string, EvaluateResult>
} {
  const byTask = new Map<string, EvaluateResult>()
  let passedTasks = 0
  let failedTasks = 0
  let totalPromptTokens = 0
  let totalCompletionTokens = 0
  let totalTokens = 0
  let totalSteps = 0
  let totalCompactions = 0
  let totalDurationMs = 0

  for (const result of results) {
    byTask.set(result.taskId, result)

    if (result.passed) {
      passedTasks++
    } else {
      failedTasks++
    }

    totalPromptTokens += result.metrics.promptTokens
    totalCompletionTokens += result.metrics.completionTokens
    totalTokens += result.metrics.totalTokens
    totalSteps += result.metrics.steps
    totalCompactions += result.metrics.compactions
    totalDurationMs += result.metrics.durationMs
  }

  return {
    totalTasks: results.length,
    passedTasks,
    failedTasks,
    passRate: results.length > 0 ? passedTasks / results.length : 0,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    totalSteps,
    totalCompactions,
    totalDurationMs,
    byTask,
  }
}
