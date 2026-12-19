import { describe, it, expect } from 'vitest'
import { runRRSIRound } from '../src/rrsi-loop.js'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('rrsi-loop', () => {
  it('exports runRRSIRound', async () => {
    const mod = await import('../src/rrsi-loop.js')
    expect(typeof mod.runRRSIRound).toBe('function')
  })

  it('runs a round and writes history', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsi-'))
    const suitePath = join(dir, 'suite.json')
    const specPath = join(dir, 'spec.json')
    const heldoutPath = join(dir, 'heldout.json')
    const historyPath = join(dir, 'history.jsonl')
    const expBase = join(dir, 'experiences')
    mkdirSync(expBase, { recursive: true })

    const task = { id: 't1', name: 'T1', prompt: 'p', setup: { files: {}, commands: [] }, grader: { type: 'command', command: 'true' }, metrics: [] }
    writeFileSync(suitePath, JSON.stringify({ name: 's', tasks: [task] }))
    writeFileSync(heldoutPath, JSON.stringify({ name: 'h', tasks: [task] }))
    const spec = { name: 'inc', version: '1', prompt: { system: 'sys' }, skills: [], tools: {}, limits: {} }
    writeFileSync(specPath, JSON.stringify(spec))

    const candSpecPath = join(dir, 'cand.json')
    writeFileSync(candSpecPath, JSON.stringify(spec))

    const result = await runRRSIRound({
      incumbentSpecPath: specPath,
      devSuitePath: suitePath,
      heldoutSuitePath: heldoutPath,
      historyPath,
      experiencesBaseDir: expBase,
      candidates: [{ component: 'dsh_guard', layer: 'L1', hypothesis: 'h', specPath: candSpecPath, critic_passed: true }],
      selection: { s_star: 0, delta: 1, beta_0: 100, beta_1: 50 },
      round: 1,
      harnessCommit: 'abc',
    })

    expect(result.round).toBe(1)
    expect(result.historyEntries).toBe(1)
    rmSync(dir, { recursive: true, force: true })
  }, 60000)
})
