/**
 * Deterministic MMX run scoring, ported from the Go run scorer in
 * multica-x `server/internal/service/run_score_mmx.go`.
 *
 * Components are weighted and renormalized over sourced fields only;
 * unsourced components drop out. Golden vectors in
 * `tests/fixtures/golden-vectors-mmx.json` pin the formula.
 */

import type { MmxScoreInput, MmxScoreOutput, MmxTierBudget } from './types.js'

/**
 * Scoring revision stamped on scored MMX runs; bump when the formula changes.
 */
export const MMX_SCORING_VERSION = 1

/**
 * Resource budget per complexity tier, mirroring the Go tier table.
 */
const MMX_TIER_BUDGETS: ReadonlyMap<string, MmxTierBudget> = new Map([
  ['C1', { tier: 'C1', number: 1, weight: 1, worktimeMin: 8, turns: 6, handoffsMax: 0 }],
  ['C2', { tier: 'C2', number: 2, weight: 1.5, worktimeMin: 20, turns: 15, handoffsMax: 1 }],
  ['C3', { tier: 'C3', number: 3, weight: 2.5, worktimeMin: 45, turns: 30, handoffsMax: 1 }],
  ['C4', { tier: 'C4', number: 4, weight: 4, worktimeMin: 90, turns: 50, handoffsMax: 2 }],
  ['C5', { tier: 'C5', number: 5, weight: 6, worktimeMin: 150, turns: 75, handoffsMax: 2 }],
])

/**
 * Base score per run outcome, mirroring the Go outcome table.
 */
const MMX_OUTCOME_SCORE: ReadonlyMap<string, number> = new Map([
  ['clean_pass', 100],
  ['partial_progress', 75],
  ['valid_block', 70],
  ['no_op', 25],
  ['lease_expired', 25],
  ['agent_failure', 0],
])

function clampInt(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value
}

function clampFloat(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}

function roundHalfAway(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value)
}

/**
 * Weighted verification score over sourced AC evidence, CI, and test fields
 * on a 0-100 scale; false when no verification field is sourced.
 */
function verifyComponent(input: MmxScoreInput): [number, boolean] {
  let weightSum = 0
  let scoreSum = 0
  if (input.acEvidence !== undefined) {
    weightSum += 50
    scoreSum += 50 * clampFloat(input.acEvidence * 100, 0, 100)
  }
  if (input.ciFirstPass !== undefined) {
    weightSum += 25
    if (input.ciFirstPass) scoreSum += 25 * 100
  }
  if (input.testsExecuted !== undefined) {
    weightSum += 25
    scoreSum += 25 * clampFloat(input.testsExecuted * 100, 0, 100)
  }
  if (weightSum === 0) return [0, false]
  return [scoreSum / weightSum, true]
}

/**
 * Weighted efficiency score over sourced worktime, token, and turn fields
 * on a 0-100 scale; false when no efficiency field is sourced.
 */
function effComponent(input: MmxScoreInput): [number, boolean] {
  let weightSum = 0
  let scoreSum = 0
  const expectedWorktimeMin = input.expectedWorktimeMin ?? 0
  const activeWorktimeSec = input.activeWorktimeSec ?? 0
  if (expectedWorktimeMin > 0 && activeWorktimeSec > 0) {
    const activeMinutes = activeWorktimeSec / 60
    weightSum += 40
    scoreSum += 40 * 100 * Math.min(1, expectedWorktimeMin / activeMinutes)
  }
  if (input.expectedEffTokens !== undefined && input.effectiveTokens !== undefined && input.effectiveTokens > 0) {
    weightSum += 40
    scoreSum += 40 * 100 * Math.min(1, input.expectedEffTokens / input.effectiveTokens)
  }
  const expectedTurns = input.expectedTurns ?? 0
  if (expectedTurns > 0 && input.turnsCount !== undefined && input.turnsCount > 0) {
    let turnsScore = 100 * Math.min(1, expectedTurns / input.turnsCount)
    if (input.toolErrorRate !== undefined) {
      turnsScore -= Math.min(30, 100 * clampFloat(input.toolErrorRate, 0, 1))
    }
    if (input.repeatToolLoops !== undefined) {
      turnsScore -= 5 * input.repeatToolLoops
    }
    weightSum += 20
    scoreSum += 20 * clampFloat(turnsScore, 0, 100)
  }
  if (weightSum === 0) return [0, false]
  return [scoreSum / weightSum, true]
}

/**
 * Weighted raw score over sourced outcome, verification, efficiency, and
 * identity parts; false when no part is sourced.
 */
function rawScore(input: MmxScoreInput): [number, boolean] {
  const parts: Array<{ weight: number; score: number }> = []
  const outcome = MMX_OUTCOME_SCORE.get(input.outcome ?? '')
  if (outcome !== undefined) parts.push({ weight: 0.4, score: outcome })
  const [verify, verifyOk] = verifyComponent(input)
  if (verifyOk) parts.push({ weight: 0.2, score: verify })
  const [eff, effOk] = effComponent(input)
  if (effOk) parts.push({ weight: 0.2, score: eff })
  if (input.identity !== undefined) parts.push({ weight: 0.2, score: clampFloat(input.identity, 0, 100) })
  let weightSum = 0
  let scoreSum = 0
  for (const part of parts) {
    weightSum += part.weight
    scoreSum += part.weight * part.score
  }
  if (weightSum === 0) return [0, false]
  return [scoreSum / weightSum, true]
}

/**
 * Expected score for a model quality rating on one tier number.
 */
function expectedScore(quality: number, tierNumber: number): number {
  return clampInt(roundHalfAway(72 + 0.65 * (quality - 65) - 6 * (tierNumber - 2)), 35, 92)
}

/**
 * Model-fit label for one run given its raw score and quality rating.
 */
function modelFit(input: MmxScoreInput, raw: number | null, quality: number, isC1: boolean): string {
  const failing = input.outcome === 'agent_failure' || input.outcome === 'no_op' || input.outcome === 'lease_expired'
  if (isC1 && quality >= 72) return 'over_provisioned'
  if ((input.tier === 'C4' || input.tier === 'C5') && quality <= 56 && (failing || (raw !== null && raw < 50))) {
    return 'under_provisioned'
  }
  return 'good_fit'
}

/**
 * Scores one MMX run against the ported Go formula. Runs with an
 * infrastructure failure or no outcome score as null fields; sourced
 * components renormalize over their available weights.
 *
 * @param input - Sourced measurements for the run.
 * @returns Raw, expected, lift, adjusted score, and model-fit label.
 */
export function scoreRun(input: MmxScoreInput): MmxScoreOutput {
  const output: MmxScoreOutput = {
    rawScore: null,
    expectedScore: null,
    lift: null,
    modelAdjScore: null,
    modelFit: '',
  }
  if (input.infraFailure || !input.outcome) return output
  const [raw, rawOk] = rawScore(input)
  if (rawOk) output.rawScore = clampInt(roundHalfAway(raw), 0, 100)
  const budget = input.tier !== undefined ? MMX_TIER_BUDGETS.get(input.tier) : undefined
  if (input.modelQuality !== undefined && budget !== undefined) {
    const expected = expectedScore(input.modelQuality, budget.number)
    output.expectedScore = expected
    if (output.rawScore !== null) {
      const lift = output.rawScore - expected
      output.lift = lift
      output.modelAdjScore = clampInt(70 + lift, 0, 100)
    }
  }
  if (input.modelQuality !== undefined) {
    output.modelFit = modelFit(input, output.rawScore, input.modelQuality, budget !== undefined && input.tier === 'C1')
  }
  return output
}

/**
 * Returns the resource budget for one MMX complexity tier.
 *
 * @param tier - Tier label such as `C3`.
 * @returns The tier budget, or null when the tier is unknown.
 */
export function mmxTierBudgetFor(tier: string): MmxTierBudget | null {
  return MMX_TIER_BUDGETS.get(tier) ?? null
}

/**
 * Weights token usage as `input + 4*output + 1.25*cacheWrite + 0.10*cacheRead`,
 * rounded half away from zero like the Go scorer's math.Round.
 *
 * @param inputTokens - Non-cached input tokens.
 * @param outputTokens - Output tokens.
 * @param cacheRead - Tokens served from prompt cache reads.
 * @param cacheWrite - Tokens written to prompt cache.
 * @returns The weighted effective token count.
 */
export function effectiveTokens(
  inputTokens: number,
  outputTokens: number,
  cacheRead: number,
  cacheWrite: number,
): number {
  return roundHalfAway(inputTokens + 4 * outputTokens + 1.25 * cacheWrite + 0.1 * cacheRead)
}

/**
 * Accumulates one retro adjustment onto a running total.
 *
 * @param current - Running total before the adjustment.
 * @param delta - Adjustment to apply.
 * @returns The total clamped to [-30, +10].
 */
export function retroAdjust(current: number, delta: number): number {
  return clampInt(current + delta, -30, 10)
}

/**
 * Applies one retro adjustment to a base score.
 *
 * @param baseScore - Score before the adjustment.
 * @param adjustment - Adjustment to apply.
 * @returns The result clamped to [0, 100].
 */
export function retroApply(baseScore: number, adjustment: number): number {
  return clampInt(baseScore + adjustment, 0, 100)
}
