import { describe, it, expect } from 'vitest'
import { appendHistory, readHistory, stallCheck, K_COMPONENTS, type HistoryEntry } from '../src/history.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('history', () => {
  it('appends and reads entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsi-'))
    const path = join(dir, 'history.jsonl')
    const entry: HistoryEntry = {
      id: '1-dsh_guard', ts: new Date().toISOString(), plane: 'dsh', round: 1,
      component: 'dsh_guard', layer: 'L1', hypothesis: 'h', diff_stat: '', harness_commit: 'abc',
      critic_verdict: 'pass', delta_S: 0.1, delta_C: 5, accepted: true, outcome: 'kept', stall_flag: false,
    }
    appendHistory(entry, path)
    const read = readHistory(path)
    expect(read).toHaveLength(1)
    expect(read[0]!.component).toBe('dsh_guard')
    rmSync(dir, { recursive: true, force: true })
  })

  it('stallCheck reports untried components', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsi-'))
    const path = join(dir, 'history.jsonl')
    const { untried } = stallCheck(path, new Set(['dsh_guard']))
    expect(untried).toContain('dsh_compaction')
    expect(untried).not.toContain('dsh_guard')
    rmSync(dir, { recursive: true, force: true })
  })

  it('K_COMPONENTS includes core components', () => {
    expect(K_COMPONENTS).toContain('dsh_guard')
  })
})
