/**
 * Calibration tests for Stage 2B.
 */

import { describe, it, expect } from 'vitest'

describe('calibration', () => {
  it('module exports calibrate, CalibrationReport, writeReport', async () => {
    const mod = await import('../src/calibration.js')
    expect(typeof mod.calibrate).toBe('function')
    expect(typeof mod.writeReport).toBe('function')
  })
})
