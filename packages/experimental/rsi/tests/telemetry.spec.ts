import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  extractStepsFromTelemetry,
  extractCompactionsFromSession,
  countRepeatReminders,
  extractToolCountsFromSession,
  countTurnsFromSession,
  calculateTelemetrySummary,
  extractTelemetry,
} from '../src/telemetry.js'
import { writeFileSync, unlinkSync, mkdirSync, existsSync, readdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'

// Scratch root per RULE #1: never /tmp, never the repo checkout.
const TEST_ROOT = process.env.RSI_TEST_TMP_ROOT ?? '/mnt/workspace/tmp/rsi-tests'
const testDir = join(TEST_ROOT, 'telemetry')

function line(event: unknown): string {
  return JSON.stringify(event)
}

function write(name: string, lines: string[]): string {
  const path = join(testDir, name)
  writeFileSync(path, lines.join('\n'), 'utf-8')
  return path
}

describe('telemetry', () => {
  beforeAll(() => {
    if (!existsSync(testDir)) {
      mkdirSync(testDir, { recursive: true })
    }
  })

  afterAll(() => {
    try {
      for (const file of readdirSync(testDir)) {
        unlinkSync(join(testDir, file))
      }
    } catch (_cleanupFailed) {
      // Leftover telemetry files only occupy this test's scratch directory.
    }
    try {
      rmdirSync(testDir)
    } catch (_removeDirFailed) {
      // The scratch directory may already be absent or still hold files.
    }
  })

  it('extracts steps from telemetry', () => {
    const telemetryFile = write('test-telemetry.ndjson', [
      line({ type: 'status', phase: 'step_end', turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 50 } }),
      line({ type: 'status', phase: 'step_end', turn: 0, step: 1, usage: { inputTokens: 150, outputTokens: 75 } }),
    ])

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(2)
    expect(steps![0]!.promptTokens).toBe(100)
    expect(steps![0]!.completionTokens).toBe(50)
    expect(steps![1]!.promptTokens).toBe(150)
    expect(steps![1]!.completionTokens).toBe(75)

    unlinkSync(telemetryFile)
  })

  it('handles empty telemetry', () => {
    const telemetryFile = write('empty-telemetry.ndjson', [])

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(0)

    unlinkSync(telemetryFile)
  })

  it('handles malformed telemetry lines', () => {
    const telemetryFile = write('malformed-telemetry.ndjson', [
      line({ type: 'status', phase: 'step_end', turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 50 } }),
      'invalid json',
      line({ type: 'status', phase: 'step_end', turn: 0, step: 1, usage: { inputTokens: 150, outputTokens: 75 } }),
    ])

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(2)

    unlinkSync(telemetryFile)
  })

  it('handles non-existent file', () => {
    const steps = extractStepsFromTelemetry(join(testDir, 'nonexistent.ndjson'))
    expect(steps).toBeUndefined()
  })

  it('calculates summary with all inputs undefined', () => {
    const summary = calculateTelemetrySummary(undefined, undefined, 5000, undefined)
    expect(summary.steps).toBe(0)
    expect(summary.compactions).toBe(0)
    expect(summary.totalTokens).toBe(0)
    expect(summary.repeatReminders).toBe(0)
    expect(summary.durationMs).toBe(5000)
    expect(summary.stepDetails).toEqual([])
    expect(summary.compactionDetails).toEqual([])
  })

  it('calculates telemetry summary with repeat reminders', () => {
    const steps = [
      { stepIndex: 0, promptTokens: 100, completionTokens: 50, totalTokens: 150, timestamp: 1000 },
      { stepIndex: 1, promptTokens: 150, completionTokens: 75, totalTokens: 225, timestamp: 2000 },
      { stepIndex: 2, promptTokens: 200, completionTokens: 100, totalTokens: 300, timestamp: 3000 },
    ]

    const summary = calculateTelemetrySummary(steps, [], 5000, 3)
    expect(summary.promptTokens).toBe(450)
    expect(summary.completionTokens).toBe(225)
    expect(summary.totalTokens).toBe(675)
    expect(summary.steps).toBe(3)
    expect(summary.repeatReminders).toBe(3)
    expect(summary.durationMs).toBe(5000)
  })

  it('extracts compactions with shadowed token counts', () => {
    const sessionFile = write('test-session.jsonl', [
      line({ type: 'compaction/start', seq: 1, time: 1000, data: { compactionId: 'c1', turn: 0 } }),
      line({ type: 'compaction/summary', seq: 2, time: 2000, data: { compactionId: 'c1', summary: 'pruned', shadowedTokenCount: 1200 } }),
      line({ type: 'compaction/end', seq: 3, time: 3000, data: { compactionId: 'c1', turn: 0 } }),
      line({ type: 'compaction/start', seq: 4, time: 4000, data: { compactionId: 'c2', turn: 1 } }),
      line({ type: 'compaction/end', seq: 5, time: 5000, data: { compactionId: 'c2', turn: 1 } }),
    ])

    const compactions = extractCompactionsFromSession(sessionFile)
    expect(compactions).toHaveLength(2)
    expect(compactions![0]!.compactionIndex).toBe(0)
    expect(compactions![0]!.tokensFreed).toBe(1200)
    expect(compactions![0]!.summary).toBe('pruned')
    expect(compactions![0]!.error).toBeUndefined()
    expect(compactions![1]!.compactionIndex).toBe(1)

    unlinkSync(sessionFile)
  })

  it('records compaction/end errors', () => {
    const sessionFile = write('failed-session.jsonl', [
      line({ type: 'compaction/start', seq: 1, time: 1000, data: { compactionId: 'c1', turn: 0 } }),
      line({ type: 'compaction/end', seq: 2, time: 2000, data: { compactionId: 'c1', turn: 0, error: 'context too large' } }),
    ])

    const compactions = extractCompactionsFromSession(sessionFile)
    expect(compactions).toHaveLength(1)
    expect(compactions![0]!.error).toBe('context too large')

    unlinkSync(sessionFile)
  })

  it('captures standalone compaction/prune events', () => {
    const sessionFile = write('prune-session.jsonl', [
      line({ type: 'compaction/prune', seq: 1, time: 1000, data: { shadowedRange: { start: 10, end: 20 }, shadowedSeqs: [10], shadowedTokenCount: 300 } }),
    ])

    const compactions = extractCompactionsFromSession(sessionFile)
    expect(compactions).toHaveLength(1)
    expect(compactions![0]!.tokensFreed).toBe(300)
    expect(compactions![0]!.summary).toBeUndefined()

    unlinkSync(sessionFile)
  })

  it('adds prune shadow prices to the enclosing compaction', () => {
    const sessionFile = write('prune-nested-session.jsonl', [
      line({ type: 'compaction/start', seq: 1, time: 1000, data: { compactionId: 'c1', turn: 0 } }),
      line({ type: 'compaction/prune', seq: 2, time: 1500, data: { shadowedRange: { start: 5, end: 6 }, shadowedSeqs: [5], shadowedTokenCount: 150 } }),
      line({ type: 'compaction/summary', seq: 3, time: 2000, data: { compactionId: 'c1', summary: 's', shadowedTokenCount: 100 } }),
      line({ type: 'compaction/end', seq: 4, time: 3000, data: { compactionId: 'c1', turn: 0 } }),
    ])

    const compactions = extractCompactionsFromSession(sessionFile)
    expect(compactions).toHaveLength(1)
    expect(compactions![0]!.tokensFreed).toBe(250)

    unlinkSync(sessionFile)
  })

  it('counts repeat-tool-reminder injections', () => {
    const sessionFile = write('reminder-session.jsonl', [
      line({ type: 'user/message', seq: 1, time: 1000, data: { message: { role: 'user' }, source: { kind: 'repeat-tool-reminder' } } }),
      line({ type: 'user/message', seq: 2, time: 2000, data: { message: { role: 'user' }, source: { kind: 'other' } } }),
      line({ type: 'user/message', seq: 3, time: 3000, data: { message: { role: 'user' }, source: { kind: 'repeat-tool-reminder' } } }),
    ])

    expect(countRepeatReminders(sessionFile)).toBe(2)

    unlinkSync(sessionFile)
  })

  it('returns undefined reminders for a missing session file', () => {
    expect(countRepeatReminders(join(testDir, 'nonexistent.jsonl'))).toBeUndefined()
  })

  it('handles non-existent session file', () => {
    const compactions = extractCompactionsFromSession(join(testDir, 'nonexistent.jsonl'))
    expect(compactions).toBeUndefined()
  })

  it('extracts tool counts from session events', () => {
    const sessionFile = write('tool-counts.jsonl', [
      line({ type: 'tool/call', seq: 1, time: 1000, data: { turn: 0, step: 0, callId: 'a', name: 'read', arguments: {} } }),
      line({ type: 'tool/call', seq: 2, time: 2000, data: { turn: 0, step: 1, callId: 'b', name: 'write', arguments: {} } }),
      line({ type: 'tool/call', seq: 3, time: 3000, data: { turn: 0, step: 2, callId: 'c', name: 'read', arguments: {} } }),
      line({ type: 'user/message', seq: 4, time: 4000, data: { message: {} } }),
    ])

    expect(extractToolCountsFromSession(sessionFile)).toEqual({ read: 2, write: 1 })

    unlinkSync(sessionFile)
  })

  it('returns undefined tool counts for a missing session file', () => {
    expect(extractToolCountsFromSession(join(testDir, 'nonexistent.jsonl'))).toBeUndefined()
  })

  it('counts model round-trips from step/end events, not user turns', () => {
    const sessionFile = write('turn-counts.jsonl', [
      line({ type: 'step/end', seq: 1, time: 1000, data: { turn: 0, step: 0 } }),
      line({ type: 'turn/end', seq: 2, time: 2000, data: { turn: 0, reason: 'stop' } }),
      line({ type: 'step/end', seq: 3, time: 3000, data: { turn: 1, step: 0 } }),
      line({ type: 'step/end', seq: 4, time: 4000, data: { turn: 1, step: 1 } }),
    ])

    expect(countTurnsFromSession(sessionFile)).toBe(3)

    unlinkSync(sessionFile)
  })

  it('returns undefined turn count for a missing session file', () => {
    expect(countTurnsFromSession(join(testDir, 'nonexistent.jsonl'))).toBeUndefined()
  })

  it('extracts telemetry from files including reminders', () => {
    const telemetryFile = write('combined-telemetry.ndjson', [
      line({ type: 'status', phase: 'step_end', turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 50 } }),
    ])
    const sessionFile = write('combined-session.jsonl', [
      line({ type: 'user/message', seq: 1, time: 1000, data: { message: {}, source: { kind: 'repeat-tool-reminder' } } }),
      line({ type: 'compaction/start', seq: 2, time: 2000, data: { compactionId: 'c1', turn: 0 } }),
      line({ type: 'compaction/summary', seq: 3, time: 3000, data: { compactionId: 'c1', summary: 's', shadowedTokenCount: 500 } }),
      line({ type: 'compaction/end', seq: 4, time: 4000, data: { compactionId: 'c1', turn: 0 } }),
    ])

    const summary = extractTelemetry(telemetryFile, sessionFile, 1000)
    expect(summary.promptTokens).toBe(100)
    expect(summary.completionTokens).toBe(50)
    expect(summary.steps).toBe(1)
    expect(summary.compactions).toBe(1)
    expect(summary.tokensFreedByCompaction).toBe(500)
    expect(summary.repeatReminders).toBe(1)

    unlinkSync(telemetryFile)
    unlinkSync(sessionFile)
  })
})
