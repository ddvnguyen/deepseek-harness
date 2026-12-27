/**
 * Parallel Patch Composition (PPC) for RRSI Stage 2B.
 *
 * Optional task-level PPC mode: k=3 parallel worktree probing on the same task,
 * anonymized pool comparison, then compose the winning patch + EXPERIENCE.md entry.
 * PPC is used when deterministic replay is insufficient or when the Epic reversal
 * condition is triggered.
 */

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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
 * Apply a probe patch to the base SurfaceSpec, writing a per-probe spec file.
 *
 * @param baseSpecPath - Path to the base SurfaceSpec JSON.
 * @param patch - Patch content (JSON partial spec or raw overlay).
 * @param index - Probe index for unique temp file naming.
 * @returns Path to the spec file to evaluate.
 */
function applyProbePatch(baseSpecPath: string, patch: string, index: number): string {
  const scratch = join(tmpdir(), 'rsi-ppc')
  try { mkdirSync(scratch, { recursive: true }) } catch { /* ignore */ }

  let base: Record<string, unknown> = {}
  try {
    const raw = readFileSync(baseSpecPath, 'utf-8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      base = parsed as Record<string, unknown>
    }
  } catch {
    // Base spec unavailable; start from empty.
  }

  let merged: Record<string, unknown> = { ...base }
  let parsedPatch: unknown = null
  try { parsedPatch = JSON.parse(patch) } catch { parsedPatch = null }
  if (parsedPatch && typeof parsedPatch === 'object' && !Array.isArray(parsedPatch)) {
    const p = parsedPatch as Record<string, unknown>
    for (const [key, value] of Object.entries(p)) {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)
          && merged[key] !== null && typeof merged[key] === 'object' && !Array.isArray(merged[key])) {
        merged[key] = { ...(merged[key] as Record<string, unknown>), ...(value as Record<string, unknown>) }
      } else {
        merged[key] = value
      }
    }
  } else if (typeof patch === 'string' && patch.trim() !== '') {
    merged = { ...base, metadata: { ...(base.metadata as Record<string, unknown> | undefined), patch } }
  }

  const outPath = join(scratch, `ppc-probe-${index}-${Date.now()}.json`)
  try {
    writeFileSync(outPath, JSON.stringify(merged, null, 2), 'utf-8')
    return outPath
  } catch {
    return baseSpecPath
  }
}

/**
 * Run PPC on one task with k parallel probes.
 *
 * @param config - PPC configuration.
 * @returns PPC result.
 */
export async function runPPC(config: PPCConfig): Promise<PPCResult> {
  const { k = 3, taskPath, baseSpecPath, probes, worktreeRoot: _worktreeRoot } = config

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

  for (let i = 0; i < activeProbes.length; i++) {
    const probe = activeProbes[i]!
    const probeId = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    // Apply this probe's patch to the base spec so evaluation reflects it.
    const specPath = applyProbePatch(baseSpecPath, probe.patch, i)

    try {
      const { evaluate } = await import('./evaluator.js')
      const result = await evaluate(specPath, taskPath, { patch: probe.patch } as unknown as Partial<import('./types.js').EvaluateOptions>)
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

  const taskId = winner?.result?.taskId
    ?? probeResults.find(p => p.result?.taskId)?.result?.taskId
    ?? 'unknown'

  return {
    taskId,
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
