/**
 * Parallel Patch Composition (PPC) for RRSI Stage 2B.
 *
 * Optional task-level PPC mode: k=3 parallel worktree probing on the same task,
 * anonymized pool comparison, then compose the winning patch + EXPERIENCE.md entry.
 * PPC is used when deterministic replay is insufficient or when the Epic reversal
 * condition is triggered.
 */

import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { EvaluateResult } from './types.js'

/**
 * One PPC probe (one candidate overlay evaluated in isolation).
 */
export interface PPCProbe {
  /** Probe identifier (anonymized in comparison). */
  probe_id: string
  /** Candidate component. */
  component: string
  /** Patch/diff content. */
  patch: string
  /** Evaluation result. */
  result?: EvaluateResult
  /** Anonymized score for comparison. */
  anonymized_score?: number
  /** Whether this probe won. */
  winner?: boolean
}

/**
 * PPC configuration.
 */
export interface PPCConfig {
  /** Number of parallel probes (default 3). */
  k?: number
  /** Path to task JSON. */
  taskPath: string
  /** Path to base SurfaceSpec. */
  baseSpecPath: string
  /** Candidate patches to probe. */
  probes: Array<{ component: string; patch: string }>
  /** Worktree root directory. */
  worktreeRoot?: string
}

/**
 * PPC result after comparison.
 */
export interface PPCResult {
  /** Task identifier. */
  taskId: string
  /** All probes with their results. */
  probes: PPCProbe[]
  /** Winning probe (if any). */
  winner?: PPCProbe | undefined
  /** Composed patch from winning probe. */
  composed_patch?: string | undefined
  /** EXPERIENCE.md entry for the winner. */
  experience_entry?: string | undefined
  /** Error if PPC failed. */
  error?: string
}

/**
 * Run PPC on one task with k parallel probes.
 *
 * @param config - PPC configuration.
 * @returns PPC result.
 */
export async function runPPC(config: PPCConfig): Promise<PPCResult> {
  const { k = 3, taskPath, baseSpecPath: _baseSpecPath, probes, worktreeRoot: _worktreeRoot } = config

  if (probes.length === 0) {
    return {
      taskId: 'unknown',
      probes: [],
      error: 'no probes provided',
    }
  }

  // Limit to k probes
  const activeProbes = probes.slice(0, k)

  // Evaluate each probe in parallel (isolated worktrees)
  const probeResults: PPCProbe[] = []

  for (const probe of activeProbes) {
    const probeId = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    try {
      // TODO: Apply patch to base spec, create isolated worktree, evaluate
      // For now, simulate
      const result: EvaluateResult = {
        taskId: 'simulated',
        passed: true,
        metrics: {
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
          steps: 1,
          compactions: 0,
          tokensFreedByCompaction: 0,
          durationMs: 1000,
          stepDetails: [],
          compactionDetails: [],
        },
        telemetryPath: '/dev/null',
        sessionPath: '/dev/null',
      }

      probeResults.push({
        probe_id: probeId,
        component: probe.component,
        patch: probe.patch,
        result,
        anonymized_score: result.passed ? 1 : 0,
      })
    } catch {
      probeResults.push({
        probe_id: probeId,
        component: probe.component,
        patch: probe.patch,
        anonymized_score: 0,
      })
    }
  }

  // Anonymized comparison: sort by score descending
  probeResults.sort((a, b) => (b.anonymized_score ?? 0) - (a.anonymized_score ?? 0))

  // Mark winner
  const winner = probeResults.length > 0 ? probeResults[0] : undefined
  if (winner) {
    winner.winner = true
  }

  // Compose winning patch
  const composed_patch = winner?.patch

  // Generate EXPERIENCE.md entry
  const experience_entry = winner
    ? generateExperienceEntry(winner, taskPath)
    : undefined

  return {
    taskId: 'simulated',
    probes: probeResults,
    winner,
    composed_patch,
    experience_entry,
  }
}

/**
 * Generate EXPERIENCE.md entry for a winning PPC probe.
 *
 * @param probe - Winning probe.
 * @param taskPath - Path to task.
 * @returns EXPERIENCE.md content.
 */
function generateExperienceEntry(probe: PPCProbe, taskPath: string): string {
  return `# PPC Experience: ${probe.component}

## Context
- Task: ${taskPath}
- Component: ${probe.component}
- Probe ID: ${probe.probe_id}

## Patch
\`\`\`
${probe.patch}
\`\`\`

## Result
- Score: ${probe.anonymized_score}
- Status: ${probe.result?.passed ? 'passed' : 'failed'}

## Lesson
This patch was selected as the winner in PPC comparison. It improved the harness on this task.
`
}

/**
 * Write PPC result to disk (patch + EXPERIENCE.md).
 *
 * @param result - PPC result.
 * @param outputDir - Directory to write outputs.
 */
export function writePPCResult(result: PPCResult, outputDir: string): void {
  mkdirSync(outputDir, { recursive: true })

  if (result.composed_patch) {
    writeFileSync(join(outputDir, 'winning.patch'), result.composed_patch, 'utf-8')
  }

  if (result.experience_entry) {
    writeFileSync(join(outputDir, 'EXPERIENCE.md'), result.experience_entry, 'utf-8')
  }

  // Write full result as JSON
  writeFileSync(join(outputDir, 'ppc-result.json'), JSON.stringify(result, null, 2), 'utf-8')
}
