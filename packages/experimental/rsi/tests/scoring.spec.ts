// Golden vectors come from multica-x (branch multica-moct) @ 9ccc004ce90d217fefea184ac978b138ab6bccce,
// server/internal/service/testdata/mmx_run_score_golden.json.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MMX_SCORING_VERSION,
  effectiveTokens,
  mmxTierBudgetFor,
  retroAdjust,
  retroApply,
  scoreRun,
} from '../src/scoring.js'
import type { MmxScoreInput } from '../src/types.js'

/** Raw snake_case fields of one golden vector input. */
interface GoldenInput {
  tier?: string
  outcome?: string
  infra?: boolean
  expected_worktime_min?: number
  active_worktime_sec?: number
  expected_turns?: number
  turns_count?: number
  tool_error_rate?: number
  repeat_tool_loops?: number
  ac_evidence?: number
  ci_first_pass?: boolean
  tests_executed?: number
  identity?: number
  model_quality?: number
}

/** Expected outputs of one golden vector. */
interface GoldenWant {
  raw_score: number | null
  expected_score: number | null
  harness_lift: number | null
  model_adj_score: number | null
  model_fit: string
}

/** One golden scoring vector. */
interface GoldenVector {
  name: string
  input: GoldenInput
  want: GoldenWant
}

/**
 * Converts one golden vector's snake_case fields into scoring input;
 * absent fixture fields stay unset so unsourced components drop out.
 *
 * @param i - Raw fixture input.
 * @returns The camelCase scoring input.
 */
function toScoreInput(i: GoldenInput): MmxScoreInput {
  const input: MmxScoreInput = { infraFailure: !!i.infra }
  if (i.tier !== undefined) input.tier = i.tier
  if (i.outcome !== undefined) input.outcome = i.outcome
  if (i.expected_worktime_min !== undefined) input.expectedWorktimeMin = i.expected_worktime_min
  if (i.active_worktime_sec !== undefined) input.activeWorktimeSec = i.active_worktime_sec
  if (i.expected_turns !== undefined) input.expectedTurns = i.expected_turns
  if (i.turns_count !== undefined) input.turnsCount = i.turns_count
  if (i.tool_error_rate !== undefined) input.toolErrorRate = i.tool_error_rate
  if (i.repeat_tool_loops !== undefined) input.repeatToolLoops = i.repeat_tool_loops
  if (i.ac_evidence !== undefined) input.acEvidence = i.ac_evidence
  if (i.ci_first_pass !== undefined) input.ciFirstPass = i.ci_first_pass
  if (i.tests_executed !== undefined) input.testsExecuted = i.tests_executed
  if (i.identity !== undefined) input.identity = i.identity
  if (i.model_quality !== undefined) input.modelQuality = i.model_quality
  return input
}

const goldenText = readFileSync(new URL('./fixtures/golden-vectors-mmx.json', import.meta.url), 'utf-8')
const goldenVectors = JSON.parse(goldenText) as GoldenVector[]

describe('MMX run scoring golden vectors', () => {
  for (const vector of goldenVectors) {
    it(`matches the golden vector ${vector.name}`, () => {
      const output = scoreRun(toScoreInput(vector.input))
      expect(output.rawScore).toBe(vector.want.raw_score)
      expect(output.expectedScore).toBe(vector.want.expected_score)
      expect(output.lift).toBe(vector.want.harness_lift)
      expect(output.modelAdjScore).toBe(vector.want.model_adj_score)
      expect(output.modelFit).toBe(vector.want.model_fit)
    })
  }
})

describe('MMX scoring helpers', () => {
  it('stamps scoring version 1', () => {
    expect(MMX_SCORING_VERSION).toBe(1)
  })

  it('weights tokens per the scoring design', () => {
    expect(effectiveTokens(100, 10, 200, 20)).toBe(185)
  })

  it('clamps retro adjustments to [-30, +10]', () => {
    expect(retroAdjust(0, 15)).toBe(10)
    expect(retroAdjust(0, -40)).toBe(-30)
    expect(retroAdjust(5, 2)).toBe(7)
  })

  it('clamps retro applications to [0, 100]', () => {
    expect(retroApply(95, 10)).toBe(100)
    expect(retroApply(5, -20)).toBe(0)
    expect(retroApply(50, 3)).toBe(53)
  })

  it('returns tier budgets and null for unknown tiers', () => {
    expect(mmxTierBudgetFor('C3')?.number).toBe(3)
    expect(mmxTierBudgetFor('C3')?.weight).toBe(2.5)
    expect(mmxTierBudgetFor('C3')?.worktimeMin).toBe(45)
    expect(mmxTierBudgetFor('C3')?.turns).toBe(30)
    expect(mmxTierBudgetFor('C3')?.handoffsMax).toBe(1)
    expect(mmxTierBudgetFor('C9')).toBeNull()
  })

  it('scores the token efficiency branch at full budget', () => {
    const output = scoreRun({ outcome: 'clean_pass', expectedEffTokens: 1000, effectiveTokens: 500 })
    expect(output.rawScore).toBe(100)
  })

  it('scales the token efficiency component below budget', () => {
    const output = scoreRun({ outcome: 'clean_pass', expectedEffTokens: 500, effectiveTokens: 1000 })
    expect(output.rawScore).toBe(83)
  })
})
