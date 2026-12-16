/**
 * Regularized RRSI selection for Stage 2B.
 *
 * Implements the selection rules:
 * - Score floor: S' >= S* - delta
 * - Token cost rule: delta_C <= beta_0 + beta_1 * delta_S (on billed step_end.usage tokens)
 * - K novelty tie-break: prefer untried components
 */

import type { TelemetrySummary } from './types.js'

/**
 * Candidate harness configuration under evaluation.
 */
export interface RRSICandidate {
  /** Component from K that this candidate modifies. */
  component: string
  /** Layer being modified (L0-L6). */
  layer: string
  /** Hypothesis text. */
  hypothesis: string
  /** Delta score (improvement over baseline). */
  delta_S: number
  /** Delta token cost (change in C). */
  delta_C: number
  /** Whether this candidate passed critic screening. */
  critic_passed: boolean
  /** Whether this candidate passed dev evaluation. */
  dev_passed: boolean
  /** Dev evaluation score. */
  dev_score: number
  /** Dev evaluation token cost. */
  dev_tokens: number
  /** Whether this candidate passed held-out validation. */
  heldout_passed: boolean
  /** Held-out validation score. */
  heldout_score: number
  /** Held-out validation token cost. */
  heldout_tokens: number
  /** Whether this candidate was selected (accepted). */
  selected: boolean
  /** Selection reason. */
  selection_reason?: string
}

/**
 * Selection configuration.
 */
export interface SelectionConfig {
  /** Baseline score S*. */
  s_star: number
  /** Noise floor delta. */
  delta: number
  /** Token cost rule: beta_0 (intercept). */
  beta_0: number
  /** Token cost rule: beta_1 (slope). */
  beta_1: number
  /** K components that have been tried (for novelty tie-break). */
  tried_components: Set<string>
}

/**
 * Result of selection screening.
 */
export interface SelectionResult {
  /** Candidates that passed all gates. */
  accepted: RRSICandidate[]
  /** Candidates rejected and why. */
  rejected: Array<{ candidate: RRSICandidate; reason: string }>
  /** Best candidate by score (if any accepted). */
  best?: RRSICandidate | undefined
}

/**
 * Screen candidates through the RRSI selection pipeline.
 *
 * @param candidates - List of candidates to screen.
 * @param config - Selection configuration.
 * @returns Selection result.
 */
export function selectRRSI(candidates: RRSICandidate[], config: SelectionConfig): SelectionResult {
  const { s_star, delta, beta_0, beta_1, tried_components } = config

  const accepted: RRSICandidate[] = []
  const rejected: Array<{ candidate: RRSICandidate; reason: string }> = []

  for (const candidate of candidates) {
    // Gate 1: Must pass critic
    if (!candidate.critic_passed) {
      rejected.push({ candidate, reason: 'critic_rejected' })
      continue
    }

    // Gate 2: Must pass dev evaluation
    if (!candidate.dev_passed) {
      rejected.push({ candidate, reason: 'dev_failed' })
      continue
    }

    // Gate 3: Score floor: S' >= S* - delta
    if (candidate.dev_score < s_star - delta) {
      rejected.push({
        candidate,
        reason: `score_floor: dev_score ${candidate.dev_score} < s_star ${s_star} - delta ${delta}`,
      })
      continue
    }

    // Gate 4: Token cost rule: delta_C <= beta_0 + beta_1 * delta_S
    const cost_threshold = beta_0 + beta_1 * candidate.delta_S
    if (candidate.delta_C > cost_threshold) {
      rejected.push({
        candidate,
        reason: `token_cost: delta_C ${candidate.delta_C} > threshold ${cost_threshold} (beta_0 ${beta_0} + beta_1 ${beta_1} * delta_S ${candidate.delta_S})`,
      })
      continue
    }

    // Gate 5: Held-out validation (must pass if we have held-out data)
    if (candidate.heldout_score > 0 && !candidate.heldout_passed) {
      rejected.push({ candidate, reason: 'heldout_failed' })
      continue
    }

    // All gates passed
    accepted.push(candidate)
  }

  // K novelty tie-break: prefer untried components
  const untried = accepted.filter(c => !tried_components.has(c.component))
  const tried = accepted.filter(c => tried_components.has(c.component))

  // Sort by score descending, then by novelty (untried first)
  const sorted = [
    ...untried.sort((a, b) => b.dev_score - a.dev_score),
    ...tried.sort((a, b) => b.dev_score - a.dev_score),
  ]

  // Mark selected candidates
  for (const candidate of sorted) {
    candidate.selected = true
    if (!tried_components.has(candidate.component)) {
      candidate.selection_reason = `accepted (novel component: ${candidate.component})`
    } else {
      candidate.selection_reason = `accepted (tried component: ${candidate.component})`
    }
  }

  const best = sorted.length > 0 ? sorted[0] : undefined

  return { accepted: sorted, rejected, best }
}

/**
 * Compute delta_C from telemetry (billed step_end.usage tokens).
 *
 * @param baseline - Baseline telemetry.
 * @param candidate - Candidate telemetry.
 * @returns Delta token cost.
 */
export function computeDeltaC(baseline: TelemetrySummary, candidate: TelemetrySummary): number {
  // Billed tokens = completion tokens (what the model actually generates)
  return candidate.completionTokens - baseline.completionTokens
}

/**
 * Compute delta_S from evaluation results.
 *
 * @param baseline_score - Baseline score (S*).
 * @param candidate_score - Candidate score.
 * @returns Delta score.
 */
export function computeDeltaS(baseline_score: number, candidate_score: number): number {
  return candidate_score - baseline_score
}
