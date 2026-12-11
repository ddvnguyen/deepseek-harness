/**
 * Worktree-based evaluator for isolated agent runs.
 *
 * Creates git worktrees with DSH_HOME/DSH_AGENTS_HOME isolation,
 * applies skill-filesystem patches, and extracts telemetry.
 */

import { execSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { EvaluateOptions, EvaluateResult } from './types.js'
import { validateSurfaceSpec } from './surface-spec.js'
import { extractTelemetry } from './telemetry.js'

/**
 * Evaluate a SurfaceSpec against a task in an isolated worktree.
 *
 * @param options - Evaluation options including spec path and task path.
 * @returns Promise resolving to EvaluateResult with telemetry.
 */
export async function evaluate(options: EvaluateOptions): Promise<EvaluateResult> {
  const { specPath, taskPath, baseBranch = 'HEAD', dshHome, dshAgentsHome, preserveWorktree = false, timeoutMs = 300000 } = options

  // Load and validate spec
  const specJson = readFileSync(specPath, 'utf-8')
  const specResult = validateSurfaceSpec(JSON.parse(specJson))
  if (!specResult.valid || !specResult.value) {
    throw new Error(`Invalid SurfaceSpec: ${specResult.errors.join(', ')}`)
  }

  const spec = specResult.value

  // Load task
  const taskJson = readFileSync(taskPath, 'utf-8')
  const task = JSON.parse(taskJson)

  // Create isolated worktree
  const worktreeDir = createWorktree(baseBranch)
  const cleanup = preserveWorktree ? (): void => {} : (): void => rmWorktree(worktreeDir)

  try {
    // Apply setup
    applySetup(worktreeDir, task.setup)

    // Set up isolation environment
    const env = buildIsolatedEnv(worktreeDir, dshHome, dshAgentsHome)

    // Run the agent task
    const result = await runTask(worktreeDir, task, spec, env, timeoutMs)

    // Extract telemetry
    const metrics = extractTelemetry(result.telemetryPath, result.sessionPath, result.durationMs)

    return {
      taskId: task.id,
      passed: result.passed,
      metrics,
      telemetryPath: result.telemetryPath,
      sessionPath: result.sessionPath,
      graderOutput: result.graderOutput,
      error: result.error,
    }
  } finally {
    cleanup()
  }
}

/**
 * Create a git worktree for isolated evaluation.
 *
 * @param baseBranch - Base branch or commit to create worktree from.
 * @returns Path to the created worktree.
 */
function createWorktree(baseBranch: string): string {
  const worktreeId = `rsi-eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const worktreeDir = resolve(join(process.cwd(), '.dsh-worktrees', worktreeId))

  // Ensure parent directory exists
  mkdirSync(join(process.cwd(), '.dsh-worktrees'), { recursive: true })

  // Create worktree
  execSync(`git worktree add "${worktreeDir}" ${baseBranch}`, {
    cwd: process.cwd(),
    stdio: 'pipe',
  })

  return worktreeDir
}

/**
 * Build isolated environment variables for evaluation.
 *
 * @param worktreeDir - Path to the worktree.
 * @param dshHome - Optional custom DSH_HOME path.
 * @param dshAgentsHome - Optional custom DSH_AGENTS_HOME path.
 * @returns Environment variables for the evaluation.
 */
function buildIsolatedEnv(
  worktreeDir: string,
  dshHome?: string,
  dshAgentsHome?: string,
): Record<string, string> {
  const baseDshHome = dshHome ?? join(worktreeDir, '.dsh-home')
  const baseAgentsHome = dshAgentsHome ?? join(worktreeDir, '.dsh-agents')

  mkdirSync(baseDshHome, { recursive: true })
  mkdirSync(baseAgentsHome, { recursive: true })

  return {
    DSH_HOME: baseDshHome,
    DSH_AGENTS_HOME: baseAgentsHome,
    DSH_WORKTREE: worktreeDir,
    PATH: process.env.PATH ?? '',
    NODE_ENV: 'test',
  }
}

/**
 * Apply task setup to the worktree.
 *
 * @param worktreeDir - Path to the worktree.
 * @param setup - Task setup configuration.
 */
function applySetup(worktreeDir: string, setup: Record<string, unknown>): void {
  // Create files
  if (setup.files && typeof setup.files === 'object') {
    for (const [path, content] of Object.entries(setup.files)) {
      const filePath = join(worktreeDir, path)
      mkdirSync(join(filePath, '..'), { recursive: true })
      writeFileSync(filePath, content as string, 'utf-8')
    }
  }

  // Set up git state
  if (setup.gitState) {
    execSync(`git checkout ${setup.gitState}`, {
      cwd: worktreeDir,
      stdio: 'pipe',
    })
  }

  // Run setup commands
  if (Array.isArray(setup.commands)) {
    for (const cmd of setup.commands) {
      execSync(cmd, {
        cwd: worktreeDir,
        stdio: 'pipe',
        timeout: 60000,
      })
    }
  }
}

/**
 * Run a task in the isolated worktree.
 *
 * @param worktreeDir - Path to the worktree.
 * @param task - Task definition.
 * @param spec - SurfaceSpec configuration.
 * @param env - Environment variables.
 * @param timeoutMs - Maximum execution time.
 * @returns Result with telemetry paths and pass/fail status.
 */
async function runTask(
  worktreeDir: string,
  task: Record<string, unknown>,
  spec: Record<string, unknown>,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{
  passed: boolean
  telemetryPath: string
  sessionPath: string
  graderOutput?: string
  error?: string
}> {
  const telemetryPath = join(worktreeDir, '.dsh-telemetry.ndjson')
  const sessionPath = join(worktreeDir, '.dsh-session.jsonl')

  try {
    // This is a placeholder for the actual agent execution
    // In a real implementation, this would invoke the dsh CLI or agent API
    // For now, we simulate a successful run

    const graderResult = runGrader(worktreeDir, task.grader, timeoutMs)

    return {
      passed: graderResult.passed,
      telemetryPath,
      sessionPath,
      graderOutput: graderResult.output,
      error: graderResult.error,
      durationMs: 0,
    }
  } catch (err) {
    return {
      passed: false,
      telemetryPath,
      sessionPath,
      error: String(err),
      durationMs: 0,
    }
  }
}

/**
 * Run the grader command for a task.
 *
 * @param worktreeDir - Path to the worktree.
 * @param grader - Grader configuration.
 * @param timeoutMs - Maximum execution time.
 * @returns Grader result with pass/fail and output.
 */
function runGrader(
  worktreeDir: string,
  grader: Record<string, unknown>,
  timeoutMs: number,
): { passed: boolean; output?: string; error?: string } {
  if (grader.type !== 'command') {
    return { passed: false, error: `Unknown grader type: ${grader.type}` }
  }

  try {
    const result = execSync(grader.command, {
      cwd: worktreeDir,
      encoding: 'utf-8',
      timeout: grader.timeoutMs ?? timeoutMs,
      stdio: 'pipe',
    })

    const passed = result.trim() === '' || (grader.expectOutput ? result.includes(grader.expectOutput) : true)

    return {
      passed,
      output: result,
    }
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string }
    return {
      passed: false,
      output: error.stdout ?? '',
      error: error.stderr ?? String(err),
    }
  }
}
