/**
 * Replay runner for benchmark suites.
 *
 * Orchestrates evaluation of multiple tasks and aggregates results.
 * Temporary task files and default homes live under the scratch root
 * (`/mnt/workspace/tmp/rsi-eval`), never the repo checkout or `cwd`.
 */

import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import type { EvaluateOptions, EvaluateResult, ReplayTask, TelemetrySummary } from './types.js'
import { validateBenchmarkSuite } from './surface-spec.js'
import { evaluate, resolveTmpRoot } from './evaluator.js'
import { buildRunScoreRecord } from './run-score-record.js'

/**
 * Options for replay runs.
 */
export interface ReplayOptions extends Omit<EvaluateOptions, 'specPath' | 'taskPath'> {
  /** Include `held_out` tasks after the dev set. */
  includeHeldOut?: boolean
}

/**
 * Write a task to a temporary file under the scratch root.
 *
 * @param taskId - Task identifier.
 * @param payload - Serialized task JSON.
 * @param tmpRoot - Scratch root.
 * @returns Temporary file path.
 */
function writeTaskFile(taskId: string, payload: string, tmpRoot: string): string {
  const taskDir = join(tmpRoot, '.dsh-tasks')
  mkdirSync(taskDir, { recursive: true })
  const taskFile = resolve(join(taskDir, `${taskId}.json`))
  writeFileSync(taskFile, payload)
  return taskFile
}

/**
 * Evaluate one task object with cleanup of its temporary file.
 *
 * @param task - Task definition.
 * @param specPath - Path to the SurfaceSpec JSON file.
 * @param options - Additional evaluation options.
 * @returns Evaluation result.
 */
async function evaluateTaskObject(
  task: ReplayTask,
  specPath: string,
  options: ReplayOptions,
  tmpRoot: string,
): Promise<EvaluateResult> {
  const taskFile = writeTaskFile(task.id, JSON.stringify(task, null, 2), tmpRoot)
  try {
    return await evaluate(specPath, taskFile, options)
  } catch (err) {
    const emptyMetrics: TelemetrySummary = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      steps: 0,
      compactions: 0,
      tokensFreedByCompaction: 0,
      repeatReminders: 0,
      durationMs: 0,
      stepDetails: [],
      compactionDetails: [],
    }
    return {
      taskId: task.id,
      passed: false,
      metrics: emptyMetrics,
      telemetryPath: '',
      sessionPath: '',
      error: String(err),
      runScore: buildRunScoreRecord({
        task,
        model: options.model,
        telemetry: emptyMetrics,
        sessionPath: '',
        passed: false,
        infraFailure: true,
      }),
    }
  } finally {
    try {
      unlinkSync(taskFile)
    } catch (_cleanupFailed) {
      // A leftover temporary task file is harmless and removed with the scratch root.
    }
  }
}

/**
 * Run a benchmark suite.
 *
 * Runs the dev `tasks` set, plus the `held_out` set when `includeHeldOut`
 * is set. Held-out tasks stay out of the default loop so iteration cannot
 * overfit them.
 *
 * @param suitePath - Path to the benchmark suite JSON file.
 * @param specPath - Path to the SurfaceSpec JSON file.
 * @param options - Additional evaluation options.
 * @returns Array of evaluation results.
 */
export async function runBenchmark(
  suitePath: string,
  specPath: string,
  options: ReplayOptions = {},
): Promise<EvaluateResult[]> {
  // Load and validate suite
  const suiteJson = readFileSync(suitePath, 'utf-8')
  const suiteResult = validateBenchmarkSuite(JSON.parse(suiteJson))
  if (!suiteResult.valid || !suiteResult.value) {
    throw /* plain-error: offline evaluation input validation. */ new Error(`Invalid BenchmarkSuite: ${suiteResult.errors.join(', ')}`)
  }

  const suite = suiteResult.value
  const tmpRoot = resolveTmpRoot(options)
  const results: EvaluateResult[] = []

  const tasks = options.includeHeldOut === true
    ? [...suite.tasks, ...suite.heldOut]
    : suite.tasks

  // Run each task
  for (const task of tasks) {
    results.push(await evaluateTaskObject(task, specPath, options, tmpRoot))
  }

  return results
}

/**
 * Run a single task from a benchmark suite (dev or held-out).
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
  options: ReplayOptions = {},
): Promise<EvaluateResult> {
  // Load suite
  const suiteJson = readFileSync(suitePath, 'utf-8')
  const suiteResult = validateBenchmarkSuite(JSON.parse(suiteJson))
  if (!suiteResult.valid || !suiteResult.value) {
    throw /* plain-error: offline evaluation input validation. */ new Error(`Invalid BenchmarkSuite: ${suiteResult.errors.join(', ')}`)
  }

  const suite = suiteResult.value
  const task = [...suite.tasks, ...suite.heldOut].find(t => t.id === taskId)

  if (!task) {
    throw /* plain-error: offline evaluation input validation. */ new Error(`Task not found: ${taskId}`)
  }

  const tmpRoot = resolveTmpRoot(options)
  return evaluateTaskObject(task, specPath, options, tmpRoot)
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
  totalRepeatReminders: number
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
  let totalRepeatReminders = 0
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
    totalRepeatReminders += result.metrics.repeatReminders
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
    totalRepeatReminders,
    totalDurationMs,
    byTask,
  }
}
