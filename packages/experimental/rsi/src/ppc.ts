/**
 * Parallel Patch Composition (PPC) for RRSI Stage 2B.
 */

import { writeFileSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { EvaluateResult } from './types.js'
import { evaluate, resolveTmpRoot } from './evaluator.js'

/** One PPC probe (one candidate overlay evaluated in isolation). */
export interface PPCProbe {
  probe_id: string
  component: string
  patch: string
  result?: EvaluateResult
  anonymized_score?: number
  winner?: boolean
}

/** PPC configuration. */
export interface PPCConfig {
  k?: number
  taskPath: string
  baseSpecPath: string
  probes: Array<{ component: string; patch: string }>
  worktreeRoot?: string
}

/** PPC result after comparison. */
export interface PPCResult {
  taskId: string
  probes: PPCProbe[]
  winner?: PPCProbe | undefined
  composed_patch?: string | undefined
  experience_entry?: string | undefined
  error?: string
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)
        && result[key] !== null && typeof result[key] === 'object' && !Array.isArray(result[key])) {
      result[key] = deepMerge(result[key] as Record<string, unknown>, value as Record<string, unknown>)
    } else {
      result[key] = value
    }
  }
  return result
}

function applyProbePatch(baseSpecPath: string, patch: string, index: number): string {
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

  let parsedPatch: unknown
  try { parsedPatch = JSON.parse(patch) } catch {
    throw new Error('probe patch must be a JSON-encoded partial SurfaceSpec')
  }
  if (!parsedPatch || typeof parsedPatch !== 'object' || Array.isArray(parsedPatch)) {
    throw new Error('probe patch must be a JSON object')
  }

  const merged = deepMerge(base, parsedPatch as Record<string, unknown>)

  const scratch = resolveTmpRoot({})
  const outDir = join(scratch, 'ppc')
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, `ppc-probe-${index}-${Date.now()}.json`)
  writeFileSync(outPath, JSON.stringify(merged, null, 2), 'utf-8')
  return outPath
}

function readTaskId(taskPath: string): string {
  try {
    const raw = readFileSync(taskPath, 'utf-8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).id === 'string') {
      return (parsed as Record<string, unknown>).id as string
    }
  } catch {
    // ignore
  }
  const base = taskPath.split('/').pop() ?? taskPath
  return base.replace(/\.json$/, '') || 'unknown'
}

/** Run PPC on one task with k parallel probes. */
export async function runPPC(config: PPCConfig): Promise<PPCResult> {
  const { k = 3, taskPath, baseSpecPath, probes, worktreeRoot: _worktreeRoot } = config

  if (probes.length === 0) {
    return {
      taskId: readTaskId(taskPath),
      probes: [],
      error: 'no probes provided',
    }
  }

  const activeProbes = probes.slice(0, k)
  const probeResults: PPCProbe[] = []

  for (let i = 0; i < activeProbes.length; i++) {
    const probe = activeProbes[i]!
    const probeId = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    let specPath: string
    try {
      specPath = applyProbePatch(baseSpecPath, probe.patch, i)
    } catch (err) {
      probeResults.push({
        probe_id: probeId,
        component: probe.component,
        patch: probe.patch,
        anonymized_score: 0,
      })
      continue
    }

    try {
      const result = await evaluate(specPath, taskPath, {})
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
    } finally {
      try { unlinkSync(specPath) } catch { /* ignore */ }
    }
  }

  probeResults.sort((a, b) => (b.anonymized_score ?? 0) - (a.anonymized_score ?? 0))

  // Only a probe that actually ran and passed may win.
  const winner = probeResults.find(p => p.result !== undefined && p.result.passed)
  if (winner) {
    winner.winner = true
  }

  const composed_patch = winner ? winner.patch : undefined
  const experience_entry = winner
    ? generateExperienceEntry(winner, taskPath)
    : undefined

  const taskId = winner?.result?.taskId ?? readTaskId(taskPath)

  return {
    taskId,
    probes: probeResults,
    winner,
    composed_patch,
    experience_entry,
  }
}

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

/** Write PPC result to disk (patch + EXPERIENCE.md). */
export function writePPCResult(result: PPCResult, outputDir: string): void {
  mkdirSync(outputDir, { recursive: true })

  if (result.composed_patch) {
    writeFileSync(join(outputDir, 'winning.patch'), result.composed_patch, 'utf-8')
  }

  if (result.experience_entry) {
    writeFileSync(join(outputDir, 'EXPERIENCE.md'), result.experience_entry, 'utf-8')
  }

  writeFileSync(join(outputDir, 'ppc-result.json'), JSON.stringify(result, null, 2), 'utf-8')
}
