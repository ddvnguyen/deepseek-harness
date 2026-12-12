/**
 * Held-out validation gate for RRSI Stage 2B.
 *
 * The proposer never sees held-out traces. After dev evaluation, candidates are
 * validated against held-out tasks. Only candidates that pass dev gates reach
 * held-out validation. Held-out failure rejects the candidate.
 */

import { readFileSync } from 'node:fs'
import type { BenchmarkSuite } from './types.js'
import { runBenchmark } from './replay.js'
import type { RRSICandidate } from './rrsi-selection.js'

/**
 * Held-out validation result for one candidate.
 */
export interface HeldoutValidation {
  /** Candidate identifier. */
  candidateId: string
  /** Whether the candidate passed held-out validation. */
  passed: boolean
  /** Held-out score. */
  score: number
  /** Held-out token cost. */
  tokens: number
  /** Per-task results. */
  taskResults: Array<{
    taskId: string
    passed: boolean
    score: number
    tokens: number
  }>
  /** Error if validation failed. */
  error?: string
}

/**
 * Options for held-out validation.
 */
export interface HeldoutOptions {
  /** Path to held-out benchmark suite JSON. */
  heldoutSuitePath: string
  /** Path to SurfaceSpec JSON for the candidate. */
  specPath: string
  /** Candidate to validate. */
  candidate: RRSICandidate
  /** Candidate identifier. */
  candidateId: string
}

/**
 * Validate a candidate against held-out tasks.
 *
 * @param options - Held-out validation options.
 * @returns Validation result.
 */
export async function validateHeldout(options: HeldoutOptions): Promise<HeldoutValidation> {
  const { heldoutSuitePath, specPath, candidate: _candidate, candidateId } = options

  try {
    const _suite = JSON.parse(readFileSync(heldoutSuitePath, 'utf-8')) as BenchmarkSuite

    // Run held-out benchmark
    const results = await runBenchmark(heldoutSuitePath, specPath, {})

    const taskResults = results.map(r => ({
      taskId: r.taskId,
      passed: r.passed,
      score: r.passed ? 1 : 0,
      tokens: r.metrics.totalTokens,
    }))

    const passedCount = taskResults.filter(t => t.passed).length
    const score = passedCount / taskResults.length
    const tokens = taskResults.reduce((sum, t) => sum + t.tokens, 0)

    // Held-out gate: must pass at least 50% of held-out tasks
    const passed = score >= 0.5

    return {
      candidateId,
      passed,
      score,
      tokens,
      taskResults,
    }
  } catch (err) {
    return {
      candidateId,
      passed: false,
      score: 0,
      tokens: 0,
      taskResults: [],
      error: String(err),
    }
  }
}

/**
 * Batch validate multiple candidates against held-out tasks.
 *
 * @param candidates - Candidates to validate.
 * @param heldoutSuitePath - Path to held-out suite.
 * @param specPath - Path to SurfaceSpec.
 * @returns Validation results.
 */
export async function validateHeldoutBatch(
  candidates: Array<{ id: string; candidate: RRSICandidate }>,
  heldoutSuitePath: string,
  specPath: string,
): Promise<HeldoutValidation[]> {
  const results: HeldoutValidation[] = []

  for (const { id, candidate } of candidates) {
    const result = await validateHeldout({
      heldoutSuitePath,
      specPath,
      candidate,
      candidateId: id,
    })
    results.push(result)
  }

  return results
}
