/**
 * RRSI selection tests for Stage 2B.
 */

import { describe, it, expect } from 'vitest'
import { selectRRSI, computeDeltaC, computeDeltaS, type RRSICandidate, type SelectionConfig } from '../src/rrsi-selection.js'

describe('selectRRSI', () => {
  const baseConfig: SelectionConfig = {
    s_star: 0.8,
    delta: 0.1,
    beta_0: 100,
    beta_1: 50,
    tried_components: new Set(['dsh_guard']),
  }

  it('accepts candidate that passes all gates', () => {
    const candidates: RRSICandidate[] = [
      {
        component: 'dsh_compaction',
        layer: 'L2',
        hypothesis: 'Reduce compaction overhead',
        delta_S: 0.05,
        delta_C: 50, // <= 100 + 50*0.05 = 102.5
        critic_passed: true,
        dev_passed: true,
        dev_score: 0.85, // >= 0.8 - 0.1 = 0.7
        dev_tokens: 150,
        heldout_passed: true,
        heldout_score: 0.8,
        heldout_tokens: 160,
        selected: false,
      },
    ]

    const result = selectRRSI(candidates, baseConfig)

    expect(result.accepted).toHaveLength(1)
    expect(result.rejected).toHaveLength(0)
    expect(result.best?.component).toBe('dsh_compaction')
    expect(result.best?.selected).toBe(true)
  })

  it('rejects candidate that fails score floor', () => {
    const candidates: RRSICandidate[] = [
      {
        component: 'dsh_instructions',
        layer: 'L1',
        hypothesis: 'Improve instructions',
        delta_S: 0.0,
        delta_C: 10,
        critic_passed: true,
        dev_passed: true,
        dev_score: 0.6, // < 0.8 - 0.1 = 0.7
        dev_tokens: 150,
        heldout_passed: true,
        heldout_score: 0.8,
        heldout_tokens: 160,
        selected: false,
      },
    ]

    const result = selectRRSI(candidates, baseConfig)

    expect(result.accepted).toHaveLength(0)
    expect(result.rejected).toHaveLength(1)
    expect(result.rejected[0]?.reason).toContain('score_floor')
  })

  it('rejects candidate that fails token cost rule', () => {
    const candidates: RRSICandidate[] = [
      {
        component: 'dsh_tools_mode',
        layer: 'L3',
        hypothesis: 'Change tools mode',
        delta_S: 0.05,
        delta_C: 200, // > 100 + 50*0.05 = 102.5
        critic_passed: true,
        dev_passed: true,
        dev_score: 0.85,
        dev_tokens: 300,
        heldout_passed: true,
        heldout_score: 0.8,
        heldout_tokens: 310,
        selected: false,
      },
    ]

    const result = selectRRSI(candidates, baseConfig)

    expect(result.accepted).toHaveLength(0)
    expect(result.rejected).toHaveLength(1)
    expect(result.rejected[0]?.reason).toContain('token_cost')
  })

  it('prefers untried components in tie-break', () => {
    const candidates: RRSICandidate[] = [
      {
        component: 'dsh_guard', // tried
        layer: 'L1',
        hypothesis: 'Tweak guard',
        delta_S: 0.05,
        delta_C: 50,
        critic_passed: true,
        dev_passed: true,
        dev_score: 0.85,
        dev_tokens: 150,
        heldout_passed: true,
        heldout_score: 0.8,
        heldout_tokens: 160,
        selected: false,
      },
      {
        component: 'dsh_compaction', // untried
        layer: 'L2',
        hypothesis: 'Improve compaction',
        delta_S: 0.05,
        delta_C: 50,
        critic_passed: true,
        dev_passed: true,
        dev_score: 0.85,
        dev_tokens: 150,
        heldout_passed: true,
        heldout_score: 0.8,
        heldout_tokens: 160,
        selected: false,
      },
    ]

    const result = selectRRSI(candidates, baseConfig)

    expect(result.accepted).toHaveLength(2)
    expect(result.best?.component).toBe('dsh_compaction') // untried preferred
  })

  it('rejects candidate that fails critic', () => {
    const candidates: RRSICandidate[] = [
      {
        component: 'skill',
        layer: 'L1',
        hypothesis: 'Bad hypothesis',
        delta_S: 0.05,
        delta_C: 50,
        critic_passed: false,
        dev_passed: true,
        dev_score: 0.85,
        dev_tokens: 150,
        heldout_passed: true,
        heldout_score: 0.8,
        heldout_tokens: 160,
        selected: false,
      },
    ]

    const result = selectRRSI(candidates, baseConfig)

    expect(result.accepted).toHaveLength(0)
    expect(result.rejected).toHaveLength(1)
    expect(result.rejected[0]?.reason).toBe('critic_rejected')
  })
})

describe('computeDeltaC', () => {
  it('computes token cost difference', () => {
    const baseline = { promptTokens: 100, completionTokens: 50, totalTokens: 150,
      steps: 1, compactions: 0, tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 1000,
      stepDetails: [], compactionDetails: [] }
    const candidate = { promptTokens: 110, completionTokens: 60, totalTokens: 170,
      steps: 1, compactions: 0, tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 1100,
      stepDetails: [], compactionDetails: [] }

    const delta = computeDeltaC(baseline, candidate)
    expect(delta).toBe(20) // 170 - 150 (billed step_end.usage total)
  })
})

describe('computeDeltaS', () => {
  it('computes score difference', () => {
    const delta = computeDeltaS(0.8, 0.85)
    expect(delta).toBeCloseTo(0.05)
  })
})
