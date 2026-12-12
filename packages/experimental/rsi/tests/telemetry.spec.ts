import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { extractStepsFromTelemetry, extractCompactionsFromSession, calculateTelemetrySummary, extractTelemetry } from '../src/telemetry.js'
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { TelemetrySummary } from '../src/types.js'

describe('telemetry', () => {
  const testDir = join(process.cwd(), '.test-telemetry')

  beforeAll(() => {
    if (!require('node:fs').existsSync(testDir)) {
      mkdirSync(testDir, { recursive: true })
    }
  })

  afterAll(() => {
    try {
      const files = require('node:fs').readdirSync(testDir)
      for (const file of files) {
        unlinkSync(join(testDir, file))
      }
      require('node:fs').rmdirSync(testDir)
    } catch {
      // Best-effort cleanup
    }
  })

  it('extracts steps from telemetry', () => {
    const telemetryFile = join(testDir, 'test-telemetry.ndjson')
    const lines = [
      JSON.stringify({ type: 'status', phase: 'step_end', turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 50 } }),
      JSON.stringify({ type: 'status', phase: 'step_end', turn: 0, step: 1, usage: { inputTokens: 150, outputTokens: 75 } }),
    ]
    writeFileSync(telemetryFile, lines.join('\n'), 'utf-8')

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(2)
    expect(steps[0]!.promptTokens).toBe(100)
    expect(steps[0]!.completionTokens).toBe(50)
    expect(steps[1]!.promptTokens).toBe(150)
    expect(steps[1]!.completionTokens).toBe(75)

    unlinkSync(telemetryFile)
  })

  it('handles empty telemetry', () => {
    const telemetryFile = join(testDir, 'empty-telemetry.ndjson')
    writeFileSync(telemetryFile, '', 'utf-8')

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(0)

    unlinkSync(telemetryFile)
  })

  it('handles malformed telemetry lines', () => {
    const telemetryFile = join(testDir, 'malformed-telemetry.ndjson')
    const lines = [
      JSON.stringify({ type: 'status', phase: 'step_end', turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 50 } }),
      'invalid json',
      JSON.stringify({ type: 'status', phase: 'step_end', turn: 0, step: 1, usage: { inputTokens: 150, outputTokens: 75 } }),
    ]
    writeFileSync(telemetryFile, lines.join('\n'), 'utf-8')

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(2)

    unlinkSync(telemetryFile)
  })

  it('handles non-existent file', () => {
    const steps = extractStepsFromTelemetry('/nonexistent/file.ndjson')
    expect(steps).toHaveLength(0)
  })

  it('calculates telemetry summary', () => {
    const steps = [
      { stepIndex: 0, promptTokens: 100, completionTokens: 50, totalTokens: 150, timestamp: 1000 },
      { stepIndex: 1, promptTokens: 150, completionTokens: 75, totalTokens: 225, timestamp: 2000 },
      { stepIndex: 2, promptTokens: 200, completionTokens: 100, totalTokens: 300, timestamp: 3000 },
    ]

    const summary = calculateTelemetrySummary(steps, [], 5000)
    expect(summary.promptTokens).toBe(450)
    expect(summary.completionTokens).toBe(225)
    expect(summary.totalTokens).toBe(675)
    expect(summary.steps).toBe(3)
    expect(summary.durationMs).toBe(5000)
  })

  it('extracts compactions from session', () => {
    const sessionFile = join(testDir, 'test-session.jsonl')
    const lines = [
      JSON.stringify({ type: 'compaction/start', seq: 1, time: 1000, data: { compactionId: 'c1', turn: 0 } }),
      JSON.stringify({ type: 'compaction/end', seq: 2, time: 2000, data: { compactionId: 'c1', error: null } }),
      JSON.stringify({ type: 'compaction/start', seq: 3, time: 3000, data: { compactionId: 'c2', turn: 1 } }),
      JSON.stringify({ type: 'compaction/end', seq: 4, time: 4000, data: { compactionId: 'c2', error: null } }),
    ]
    writeFileSync(sessionFile, lines.join('\n'), 'utf-8')

    const compactions = extractCompactionsFromSession(sessionFile)
    expect(compactions).toHaveLength(2)
    expect(compactions[0]!.compactionIndex).toBe(0)
    expect(compactions[1]!.compactionIndex).toBe(1)

    unlinkSync(sessionFile)
  })

  it('handles non-existent session file', () => {
    const compactions = extractCompactionsFromSession('/nonexistent/session.jsonl')
    expect(compactions).toHaveLength(0)
  })

  it('extracts telemetry from files', () => {
    const telemetryFile = join(testDir, 'combined-telemetry.ndjson')
    const sessionFile = join(testDir, 'combined-session.jsonl')

    const telemetryLines = [
      JSON.stringify({ type: 'status', phase: 'step_end', turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 50 } }),
    ]
    writeFileSync(telemetryFile, telemetryLines.join('\n'), 'utf-8')

    const sessionLines = [
      JSON.stringify({ type: 'compaction/start', seq: 1, time: 1000, data: { compactionId: 'c1', turn: 0 } }),
      JSON.stringify({ type: 'compaction/end', seq: 2, time: 2000, data: { compactionId: 'c1', error: null } }),
    ]
    writeFileSync(sessionFile, sessionLines.join('\n'), 'utf-8')

    const summary = extractTelemetry(telemetryFile, sessionFile, 2000)
    expect(summary.steps).toBe(1)
    expect(summary.compactions).toBe(1)
    expect(summary.promptTokens).toBe(100)
    expect(summary.completionTokens).toBe(50)
    expect(summary.durationMs).toBe(2000)

    unlinkSync(telemetryFile)
    unlinkSync(sessionFile)
  })
})
