/**
 * PPC tests for Stage 2B.
 */

import { describe, it, expect, vi } from 'vitest'
import { runPPC, type PPCConfig } from '../src/ppc.js'

vi.mock('../src/evaluator.js', () => ({
  evaluate: vi.fn().mockResolvedValue({
    taskId: 'task-1',
    passed: true,
    metrics: { promptTokens: 0, completionTokens: 0, totalTokens: 0, steps: 0, compactions: 0, tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 0, stepDetails: [], compactionDetails: [] },
    telemetryPath: '',
    sessionPath: '',
  }),
  resolveTmpRoot: () => '/mnt/workspace/tmp/rsi-eval-test',
}))

describe('runPPC', () => {
  it('returns error when no probes provided', async () => {
    const config: PPCConfig = {
      k: 3,
      taskPath: '/nonexistent/task.json',
      baseSpecPath: '/nonexistent/spec.json',
      probes: [],
    }

    const result = await runPPC(config)

    expect(result.error).toBe('no probes provided')
    expect(result.probes).toHaveLength(0)
  })

  it('evaluates probes and selects winner', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(join(tmpdir(), 'ppc-'))
    const baseSpecPath = join(dir, 'base.json')
    const taskPath = join(dir, 'task.json')
    writeFileSync(baseSpecPath, JSON.stringify({ name: 'base', version: '1', surfaces: {}, limits: {} }))
    writeFileSync(taskPath, JSON.stringify({ id: 'task-1', name: 'T', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }))

    const config: PPCConfig = {
      k: 3,
      taskPath,
      baseSpecPath,
      probes: [
        { component: 'dsh_guard', patch: '{"surfaces":{"dsh_guard":{"defaultToolTimeoutMs":2000}}}' },
        { component: 'dsh_compaction', patch: '{"surfaces":{"dsh_compaction":{"toolResultPruner":{"thresholdChars":1000}}}}' },
        { component: 'skill', patch: '{"surfaces":{"skill":[{"name":"s","path":"/p"}]}}' },
      ],
    }

    const result = await runPPC(config)

    expect(result.probes).toHaveLength(3)
    expect(result.winner).toBeDefined()
    expect(result.composed_patch).toBeDefined()
    expect(result.experience_entry).toBeDefined()
  })

  it('limits probes to k', async () => {
    const config: PPCConfig = {
      k: 2,
      taskPath: '/nonexistent/task.json',
      baseSpecPath: '/nonexistent/spec.json',
      probes: [
        { component: 'dsh_guard', patch: '{"surfaces":{"dsh_guard":{"defaultToolTimeoutMs":2000}}}' },
        { component: 'dsh_compaction', patch: '{"surfaces":{"dsh_compaction":{"toolResultPruner":{"thresholdChars":1000}}}}' },
        { component: 'skill', patch: '{"surfaces":{"skill":[{"name":"s","path":"/p"}]}}' },
      ],
    }

    const result = await runPPC(config)

    expect(result.probes).toHaveLength(2)
  })
})
