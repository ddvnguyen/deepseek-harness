/**
 * Held-out gate tests for Stage 2B.
 */

import { describe, it, expect } from 'vitest'
import { validateHeldout } from '../src/heldout-gate.js'
import type { RRSICandidate } from '../src/rrsi-selection.js'

describe('validateHeldout', () => {
  it('returns failure when suite path is invalid', async () => {
    const candidate: RRSICandidate = {
      component: 'dsh_guard',
      layer: 'L1',
      hypothesis: 'Test',
      delta_S: 0.05,
      delta_C: 50,
      critic_passed: true,
      dev_passed: true,
      dev_score: 0.85,
      dev_tokens: 150,
      heldout_passed: false,
      heldout_score: 0,
      heldout_tokens: 0,
      selected: false,
    }

    const result = await validateHeldout({
      heldoutSuitePath: '/nonexistent/path.json',
      specPath: '/nonexistent/spec.json',
      candidate,
      candidateId: 'test-candidate',
    })

    expect(result.passed).toBe(false)
    expect(result.error).toBeDefined()
  })
})
