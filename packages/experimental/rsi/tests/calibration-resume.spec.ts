import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('../src/replay.js', () => ({
  runTask: vi.fn(),
}))

describe('calibration resume', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('covers dev+held-out, checkpoints per run, resumes, fingerprint mismatch resets, variance', async () => {
    const { runTask } = await import('../src/replay.js')
    const mocked = vi.mocked(runTask)

    const dir = mkdtempSync(join(tmpdir(), 'cal-'))
    const suitePath = join(dir, 'suite.json')
    const specPath = join(dir, 'spec.json')
    const checkpointPath = join(dir, 'ckpt.json')

    const task = { id: 't1', name: 'T1', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }
    const held = { id: 'h1', name: 'H1', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }
    writeFileSync(suitePath, JSON.stringify({ name: 's', tasks: [task], held_out: [held] }))
    writeFileSync(specPath, JSON.stringify({ name: 'inc', version: '1', surfaces: { dsh_guard: {} }, limits: { maxDurationMs: 1000 } }))

    const makeResult = (id: string, passed: boolean, tokens: number) => ({
      taskId: id,
      passed,
      metrics: { promptTokens: 0, completionTokens: 0, totalTokens: tokens, steps: 0, compactions: 0, tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 0, stepDetails: [], compactionDetails: [] },
      telemetryPath: '',
      sessionPath: '',
    })

    // First run: 4 calls (2 tasks x 2 runs)
    mocked
      .mockResolvedValueOnce(makeResult('t1', true, 10))
      .mockResolvedValueOnce(makeResult('t1', false, 12))
      .mockResolvedValueOnce(makeResult('h1', true, 8))
      .mockResolvedValueOnce(makeResult('h1', true, 9))

    const { calibrate } = await import('../src/calibration.js')
    const report = await calibrate({ suitePath, specPath, runsPerTask: 2, checkpointPath })

    expect(report.tasks).toHaveLength(2)
    expect(report.tasks.map(t => t.taskId)).toEqual(['t1', 'h1'])
    expect(mocked).toHaveBeenCalledTimes(4)
    expect(existsSync(checkpointPath)).toBe(true)

    const t1 = report.tasks.find(t => t.taskId === 't1')!
    expect(t1.passRateVariance).toBeGreaterThan(0)

    // Checkpoint after each run: file exists with 2 tasks
    const ckpt = JSON.parse(readFileSync(checkpointPath, 'utf-8'))
    expect(Object.keys(ckpt.tasks)).toHaveLength(2)

    // Second calibrate: resume -> 0 runs
    const callsBefore = mocked.mock.calls.length
    const report2 = await calibrate({ suitePath, specPath, runsPerTask: 2, checkpointPath })
    expect(mocked.mock.calls.length).toBe(callsBefore)
    expect(report2.tasks).toHaveLength(2)

    // Fingerprint mismatch: modify spec content -> resets -> 4 more runs
    mocked
      .mockResolvedValueOnce(makeResult('t1', true, 10))
      .mockResolvedValueOnce(makeResult('t1', true, 10))
      .mockResolvedValueOnce(makeResult('h1', true, 8))
      .mockResolvedValueOnce(makeResult('h1', true, 8))
    writeFileSync(specPath, JSON.stringify({ name: 'inc2', version: '1', surfaces: { dsh_guard: {} }, limits: { maxDurationMs: 1000 } }))
    const callsBefore2 = mocked.mock.calls.length
    await calibrate({ suitePath, specPath, runsPerTask: 2, checkpointPath })
    expect(mocked.mock.calls.length).toBe(callsBefore2 + 4)

    rmSync(dir, { recursive: true, force: true })
  }, 60000)
})
