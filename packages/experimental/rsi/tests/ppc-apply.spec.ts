import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('../src/evaluator.js', () => ({
  evaluate: vi.fn(),
  resolveTmpRoot: () => join(tmpdir(), 'rsi-eval-test'),
}))

describe('ppc apply patch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('applies per-probe patch and derives taskId from task file', async () => {
    const { evaluate } = await import('../src/evaluator.js')
    const mocked = vi.mocked(evaluate)
    const captured: Array<Record<string, unknown>> = []
    mocked.mockImplementation(async (specPath: string) => {
      const { readFileSync } = await import('node:fs')
      captured.push(JSON.parse(readFileSync(specPath, 'utf-8')))
      return {
        taskId: 'real-task',
        passed: true,
        metrics: { promptTokens: 0, completionTokens: 0, totalTokens: 0, steps: 0, compactions: 0, tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 0, stepDetails: [], compactionDetails: [] },
        telemetryPath: '',
        sessionPath: '',
      }
    })

    const dir = mkdtempSync(join(tmpdir(), 'ppc-'))
    const baseSpecPath = join(dir, 'base.json')
    const taskPath = join(dir, 'task.json')
    writeFileSync(baseSpecPath, JSON.stringify({ name: 'base', version: '1', surfaces: { dsh_guard: { defaultToolTimeoutMs: 1000 } }, limits: {} }))
    writeFileSync(taskPath, JSON.stringify({ id: 'real-task', name: 'T', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }))

    const { runPPC } = await import('../src/ppc.js')
    const result = await runPPC({
      k: 2,
      taskPath,
      baseSpecPath,
      probes: [
        { component: 'a', patch: JSON.stringify({ surfaces: { dsh_guard: { defaultToolTimeoutMs: 2000 } } }) },
        { component: 'b', patch: JSON.stringify({ surfaces: { dsh_guard: { defaultToolTimeoutMs: 3000 } } }) },
      ],
    })

    expect(mocked).toHaveBeenCalledTimes(2)
    // base keys preserved and patch applied
    expect((captured[0] as { surfaces: { dsh_guard: { defaultToolTimeoutMs: number } } }).surfaces.dsh_guard.defaultToolTimeoutMs).toBe(2000)
    expect((captured[1] as { surfaces: { dsh_guard: { defaultToolTimeoutMs: number } } }).surfaces.dsh_guard.defaultToolTimeoutMs).toBe(3000)
    // base name preserved (deep merge, not replace)
    expect((captured[0] as { name: string }).name).toBe('base')
    expect(result.taskId).toBe('real-task')

    rmSync(dir, { recursive: true, force: true })
  })

  it('rejects non-JSON patches', async () => {
    const { evaluate } = await import('../src/evaluator.js')
    const mocked = vi.mocked(evaluate)
    mocked.mockResolvedValue({
      taskId: 't',
      passed: true,
      metrics: { promptTokens: 0, completionTokens: 0, totalTokens: 0, steps: 0, compactions: 0, tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 0, stepDetails: [], compactionDetails: [] },
      telemetryPath: '',
      sessionPath: '',
    })

    const dir = mkdtempSync(join(tmpdir(), 'ppc-'))
    const baseSpecPath = join(dir, 'base.json')
    const taskPath = join(dir, 'task.json')
    writeFileSync(baseSpecPath, JSON.stringify({ name: 'base', version: '1', surfaces: {}, limits: {} }))
    writeFileSync(taskPath, JSON.stringify({ id: 't', name: 'T', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }))

    const { runPPC } = await import('../src/ppc.js')
    const result = await runPPC({
      k: 1,
      taskPath,
      baseSpecPath,
      probes: [{ component: 'a', patch: 'diff --git a/x b/x' }],
    })

    expect(mocked).not.toHaveBeenCalled()
    expect(result.probes[0]!.anonymized_score).toBe(0)
    expect(result.winner).toBeUndefined()
    expect(result.composed_patch).toBeUndefined()

    rmSync(dir, { recursive: true, force: true })
  })
})
