/**
 * Isolated worktree evaluator for RSI SurfaceSpec evaluation.
 *
 * Creates git worktrees under /mnt/workspace/tmp/, spawns dsh CLI with
 * headless profile, captures NDJSON telemetry, resolves session logs,
 * runs graders, and extracts metrics.
 */

import type { SurfaceSpec, EvaluateOptions, EvaluateResult, ReplayTask, TelemetrySummary } from './types.js'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execSync, spawn } from 'node:child_process'
import { validateSurfaceSpec, validateReplayTask } from './surface-spec.js'
import { extractTelemetry } from './telemetry.js'

/**
 * Evaluation outcome with result and telemetry.
 */
interface EvaluationOutcome {
  result: EvaluateResult
  telemetry: TelemetrySummary
}

/**
 * Create an isolated git worktree for evaluation.
 *
 * @param repoRoot - Root of the git repository
 * @param branchName - Name for the new branch
 * @param baseBranch - Base branch to create from
 * @param worktreeParent - Parent directory for worktrees
 * @returns Path to the created worktree
 */
function createWorktree(
  repoRoot: string,
  branchName: string,
  baseBranch: string,
  worktreeParent: string,
): string {
  const worktreePath = join(worktreeParent, `rsi-eval-${branchName}`)

  // Ensure parent directory exists
  if (!existsSync(worktreeParent)) {
    mkdirSync(worktreeParent, { recursive: true })
  }

  // Create worktree
  execSync(`git worktree add -b ${branchName} "${worktreePath}" ${baseBranch}`, {
    cwd: repoRoot,
    stdio: 'pipe',
  })

  return worktreePath
}

/**
 * Remove a git worktree and its branch.
 *
 * @param repoRoot - Root of the git repository
 * @param worktreePath - Path to the worktree to remove
 * @param branchName - Name of the branch to delete
 */
function removeWorktree(repoRoot: string, worktreePath: string, branchName: string): void {
  try {
    execSync(`git worktree remove --force "${worktreePath}"`, {
      cwd: repoRoot,
      stdio: 'pipe',
    })
    execSync(`git branch -D ${branchName}`, {
      cwd: repoRoot,
      stdio: 'pipe',
    })
  } catch {
    // Best-effort cleanup
  }
}

/**
 * Apply task setup to a worktree.
 *
 * @param worktreePath - Path to the worktree
 * @param task - Task definition with setup configuration
 */
function applySetup(worktreePath: string, task: ReplayTask): void {
  // Create files
  if (task.setup.files) {
    for (const [filePath, content] of Object.entries(task.setup.files)) {
      const fullPath = join(worktreePath, filePath)
      const dir = fullPath.split('/').slice(0, -1).join('/')
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(fullPath, content, 'utf-8')
    }
  }

  // Run setup commands
  if (task.setup.commands) {
    for (const command of task.setup.commands) {
      execSync(command, {
        cwd: worktreePath,
        stdio: 'pipe',
      })
    }
  }
}

/**
 * Build isolated environment variables for DSH.
 *
 * @param dshHome - Root directory for DSH_HOME isolation
 * @param dshAgentsHome - Root directory for DSH_AGENTS_HOME isolation
 * @param worktreePath - Path to the worktree
 * @returns Environment variables object
 */
function buildIsolatedEnv(
  dshHome: string,
  dshAgentsHome: string,
  worktreePath: string,
): Record<string, string> {
  return {
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: dshAgentsHome,
    DSH_WORKTREE: worktreePath,
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    NODE_ENV: 'test',
  }
}

/**
 * Generate a Cordis overlay patch from a SurfaceSpec.
 *
 * Creates a YAML patch file that can be passed to dsh --patch.
 *
 * @param spec - SurfaceSpec to convert
 * @param outputPath - Path to write the overlay file
 */
function generateOverlay(spec: SurfaceSpec, outputPath: string): void {
  // The --patch loader requires a top-level array of PatchOptions entries
  // (each either { id, config } to patch a row, or { insert: [...] }).
  const overlay: Array<Record<string, unknown>> = []

  // System prompt patch (targets the agent-instructions row if present)
  if (spec.prompt.system) {
    overlay.push({
      id: 'system-prompt',
      config: {
        personaPrefix: spec.prompt.system,
      },
    })
  }

  // Skill inserts
  const skillInserts: Array<Record<string, unknown>> = []
  for (const skill of spec.skills) {
    if (skill.enabled !== false) {
      skillInserts.push({
        id: `skill-${skill.name}`,
        name: '@deepseek-ai/dsh-skill-filesystem',
        config: {
          customSkillDirs: [skill.path],
          includeDefaultRoots: false,
        },
      })
    }
  }
  if (skillInserts.length > 0) {
    overlay.push({ insert: skillInserts })
  }

  writeFileSync(outputPath, JSON.stringify(overlay, null, 2), 'utf-8')
}

/**
 * Resolve the session log path for a completed run.
 *
 * @param dshHome - DSH_HOME directory
 * @param worktreePath - Worktree path (used as cwd for project key)
 * @param sessionId - Session identifier
 * @returns Path to the session log file
 */
function resolveSessionPath(dshHome: string, worktreePath: string, sessionId: string): string {
  // Project key format: '--<slug>--' where slug is derived from cwd
  const slug = worktreePath
    .replace(/[^a-zA-Z0-9]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 251)

  const projectKey = slug ? `--${slug}--` : '_no-cwd'
  const sessionDir = join(dshHome, 'sessions', projectKey, sessionId)

  // Look for session.vN.jsonl.zstd (highest version)
  const versions = [4, 3, 2, 1, 0]
  for (const version of versions) {
    const filename = version === 0
      ? 'session.jsonl.zstd'
      : `session.v${version}.jsonl.zstd`
    const path = join(sessionDir, filename)
    if (existsSync(path)) {
      return path
    }
  }

  // Fallback to uncompressed
  const fallbackPath = join(sessionDir, 'session.jsonl')
  if (existsSync(fallbackPath)) {
    return fallbackPath
  }

  return join(sessionDir, 'session.v4.jsonl.zstd')
}

/**
 * Run a single task in an isolated worktree.
 *
 * Spawns the dsh CLI with the headless profile, captures telemetry,
 * runs the grader, and extracts metrics.
 *
 * @param task - Task definition
 * @param spec - SurfaceSpec to apply
 * @param options - Evaluation options
 * @returns Evaluation outcome with result and telemetry
 */
async function runTask(
  task: ReplayTask,
  spec: SurfaceSpec,
  options: EvaluateOptions,
): Promise<EvaluationOutcome> {
  const repoRoot = process.cwd()
  const worktreeParent = options.worktreeParent ?? '/mnt/workspace/tmp'
  const branchName = `rsi-eval-${task.id}-${Date.now()}`
  // Isolate DSH_HOME / DSH_AGENTS_HOME per run by default so candidates do not
  // share state (review issue 5).
  const runSuffix = `${task.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const dshHome = options.dshHome ?? join(repoRoot, `.dsh-eval-home-${runSuffix}`)
  const dshAgentsHome = options.dshAgentsHome ?? join(repoRoot, `.dsh-eval-agents-${runSuffix}`)

  let worktreePath: string | null = null

  try {
    // Create isolated worktree
    worktreePath = createWorktree(repoRoot, branchName, options.baseBranch ?? 'HEAD', worktreeParent)

    // Apply task setup
    applySetup(worktreePath, task)

    // Generate overlay patch
    const overlayPath = join(worktreePath, '.rsi-overlay.json')
    generateOverlay(spec, overlayPath)

    // Build isolated environment
    const env = buildIsolatedEnv(dshHome, dshAgentsHome, worktreePath)

    // Spawn dsh CLI
    const startTime = Date.now()
    const dshArgs = [
      '--profile', 'headless',
      '--json',
      '--patch', overlayPath,
      task.prompt,
    ]

    const dshProcess = spawn('dsh', dshArgs, {
      cwd: worktreePath,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''

    dshProcess.stdout?.on('data', (data) => {
      stdout += data.toString()
    })

    dshProcess.stderr?.on('data', (data) => {
      stderr += data.toString()
    })

    const exitCode = await new Promise<number>((resolve) => {
      dshProcess.on('close', resolve)
    })

    const durationMs = Date.now() - startTime

    // Write telemetry to file
    const telemetryPath = join(worktreePath, '.rsi-telemetry.ndjson')
    writeFileSync(telemetryPath, stdout, 'utf-8')

    // Resolve session path
    // Extract session ID from NDJSON (first session event)
    let sessionId = 'unknown'
    const lines = stdout.trim().split('\n').filter(line => line.trim())
    for (const line of lines) {
      try {
        const event = JSON.parse(line)
        if (event.type === 'session' && event.sessionId) {
          sessionId = event.sessionId
          break
        }
      } catch {
        // Skip malformed lines
      }
    }

    const sessionPath = resolveSessionPath(dshHome, worktreePath, sessionId)

    // Extract telemetry
    const telemetry = extractTelemetry(stdout, sessionPath, durationMs)

    // Run grader
    let graderOutput = ''
    let passed = false

    try {
      const graderResult = execSync(task.grader.command, {
        cwd: worktreePath,
        encoding: 'utf-8',
        timeout: task.grader.timeoutMs ?? 30000,
        stdio: 'pipe',
      })
      graderOutput = graderResult
      passed = exitCode === 0 && (
        task.grader.expectExitCode === undefined ||
        exitCode === task.grader.expectExitCode
      ) && (
        task.grader.expectOutput === undefined ||
        graderOutput.includes(task.grader.expectOutput)
      )
    } catch (error) {
      graderOutput = error instanceof Error ? error.message : String(error)
      passed = false
    }

    const result: EvaluateResult = {
      taskId: task.id,
      passed,
      metrics: telemetry,
      telemetryPath,
      sessionPath,
      graderOutput,
      error: stderr || undefined,
    }

    return { result, telemetry }
  } finally {
    // Clean up worktree
    if (worktreePath && !options.preserveWorktree) {
      removeWorktree(repoRoot, worktreePath, branchName)
    }
  }
}

/**
 * Evaluate a SurfaceSpec against a task in an isolated worktree.
 *
 * @param specPath - Path to the SurfaceSpec JSON file
 * @param taskPath - Path to the task definition JSON file
 * @param options - Additional evaluation options
 * @returns Evaluation result with telemetry
 */
export async function evaluate(
  specPath: string,
  taskPath: string,
  options: Partial<EvaluateOptions> = {},
): Promise<EvaluateResult> {
  // Load and validate spec
  const specContent = readFileSync(specPath, 'utf-8')
  const parsedSpec = JSON.parse(specContent)
  const specResult = validateSurfaceSpec(parsedSpec)
  if (!specResult.valid || !specResult.value) {
    throw new Error(`Invalid SurfaceSpec: ${specResult.errors.join(', ')}`)
  }
  const spec = specResult.value

  // Load and validate task
  const taskContent = readFileSync(taskPath, 'utf-8')
  const parsedTask = JSON.parse(taskContent)
  const taskResult = validateReplayTask(parsedTask)
  if (!taskResult.valid || !taskResult.value) {
    throw new Error(`Invalid ReplayTask: ${taskResult.errors.join(', ')}`)
  }
  const task = taskResult.value

  // Merge options
  const fullOptions: EvaluateOptions = {
    specPath,
    taskPath,
    ...options,
  }

  // Run task
  const { result } = await runTask(task, spec, fullOptions)

  return result
}
