import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runTask } from '../src/replay.js'
import { buildRunScoreRecord } from '../src/run-score-record.js'
import type { ReplayTask, TelemetrySummary } from '../src/types.js'

// Scratch root per RULE #1: never /tmp, never the repo checkout.
const TEST_ROOT = join(process.env.RSI_TEST_TMP_ROOT ?? '/mnt/workspace/tmp/rsi-tests', 'run-score-record')
const SUITE = resolve(import.meta.dirname, '../../../../benchmarks/mmx-replay/benchmark-suite.json')

const task = { id: 't', complexity_tier: 'C2' } as ReplayTask
const telemetry = { durationMs: 60_000 } as TelemetrySummary
const sessionPath = join(TEST_ROOT, 'session.jsonl')

describe('run score record', () => {
  beforeAll(() => {
    mkdirSync(TEST_ROOT, { recursive: true })
    const events = [
      { type: 'step/end', data: { turn: 0, step: 0 } },
      { type: 'tool/call', data: { name: 'skill', arguments: '{"name":"mmx"}' } },
      { type: 'tool/call', data: { name: 'skill', arguments: '{"query":"x"}' } },
      { type: 'tool/call', data: { name: 'read', arguments: '{}' } },
      { type: 'step/end', data: { turn: 0, step: 1 } },
      { type: 'turn/end', data: { turn: 0 } },
    ]
    writeFileSync(sessionPath, events.map((e, seq) => JSON.stringify({ seq, time: seq, ...e })).join('\n'))
  })

  afterAll(() => {
    rmSync(TEST_ROOT, { recursive: true, force: true })
  })

  it('fills turns, tools and skills from the session log and scores a pass', () => {
    const record = buildRunScoreRecord({ task, telemetry, sessionPath, passed: true, infraFailure: false })

    expect(record).toMatchObject({
      complexity_tier: 'C2',
      model_quality: null,
      active_worktime_sec: 60,
      cost_usd_est: null,
      turns_count: 2,
      tools_used_json: '{"skill":2,"read":1}',
      skills_loaded: '["mmx"]',
      identity_score: null,
      infra_failure: false,
    })
    expect(record.raw_score).not.toBeNull()
    expect(Object.keys(record)).toHaveLength(14)
  })

  it('scores a failing run below a passing one', () => {
    const run = (passed: boolean) => buildRunScoreRecord({ task, telemetry, sessionPath, passed, infraFailure: false })

    expect(run(false).raw_score).toBeLessThan(run(true).raw_score!)
  })

  it('leaves log-derived fields and scores null for an infra failure without a log', () => {
    const record = buildRunScoreRecord({
      task,
      telemetry: { durationMs: 0 } as TelemetrySummary,
      sessionPath: '',
      passed: false,
      infraFailure: true,
    })

    expect(record).toMatchObject({
      active_worktime_sec: null,
      turns_count: null,
      tools_used_json: null,
      skills_loaded: null,
      raw_score: null,
      expected_score: null,
      harness_lift: null,
      infra_failure: true,
    })
  })

  it('emits an infra-failure record when evaluate throws', async () => {
    const result = await runTask(SUITE, 'dev-001-review-author-credit-cap', join(TEST_ROOT, 'missing-spec.json'), { tmpRoot: TEST_ROOT })

    expect(result.error).toBeDefined()
    expect(result.runScore).toMatchObject({ complexity_tier: 'C2', infra_failure: true, raw_score: null })
  })
})
