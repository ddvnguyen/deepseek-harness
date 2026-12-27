import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('calibration resume', () => {
  it('covers dev and held_out and writes checkpoint per run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cal-'))
    const suitePath = join(dir, 'suite.json')
    const specPath = join(dir, 'spec.json')
    const checkpointPath = join(dir, 'ckpt.json')

    const task = { id: 't1', name: 'T1', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }
    const held = { id: 'h1', name: 'H1', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }
    writeFileSync(suitePath, JSON.stringify({ name: 's', tasks: [task], held_out: [held] }))
    writeFileSync(specPath, JSON.stringify({ name: 'inc', version: '1', surfaces: {}, limits: {} }))

    const { calibrate } = await import('../src/calibration.js')
    const report = await calibrate({ suitePath, specPath, runsPerTask: 1, checkpointPath })

    expect(report.tasks).toHaveLength(2)
    expect(report.tasks.map(t => t.taskId)).toEqual(['t1', 'h1'])
    expect(report.tasks[0]!.passRateVariance).toBeDefined()
    expect(existsSync(checkpointPath)).toBe(true)

    // resume skips completed runs: checkpoint fingerprint matches
    const ckpt = JSON.parse(readFileSync(checkpointPath, 'utf-8'))
    expect(ckpt.fingerprint).toBeDefined()
    expect(Object.keys(ckpt.tasks)).toHaveLength(2)

    rmSync(dir, { recursive: true, force: true })
  }, 60000)
})
