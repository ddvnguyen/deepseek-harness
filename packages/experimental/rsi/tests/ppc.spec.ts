/**
 * PPC tests for Stage 2B.
 */

import { describe, it, expect } from 'vitest'
import { runPPC, type PPCConfig } from '../src/ppc.js'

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
    const config: PPCConfig = {
      k: 3,
      taskPath: '/nonexistent/task.json',
      baseSpecPath: '/nonexistent/spec.json',
      probes: [
        { component: 'dsh_guard', patch: 'diff --git a/test b/test\n+test' },
        { component: 'dsh_compaction', patch: 'diff --git a/test2 b/test2\n+test2' },
        { component: 'skill', patch: 'diff --git a/test3 b/test3\n+test3' },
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
        { component: 'dsh_guard', patch: 'diff1' },
        { component: 'dsh_compaction', patch: 'diff2' },
        { component: 'skill', patch: 'diff3' },
      ],
    }

    const result = await runPPC(config)

    expect(result.probes).toHaveLength(2)
  })
})
