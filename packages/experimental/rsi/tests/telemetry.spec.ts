import { describe, it, expect } from 'vitest'
import { extractStepsFromTelemetry, extractCompactionsFromSession, calculateTelemetrySummary, extractTelemetry } from '../src/telemetry.js'
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

describe('telemetry', () => {
  const testDir = join(process.cwd(), '.dsh-test-telemetry')

  it('extracts steps from telemetry', () => {
    mkdirSync(testDir, { recursive: true })
    const telemetryFile = join(testDir, 'test.ndjson')

    writeFileSync(telemetryFile, [
      JSON.stringify({ type: 'step_end', stepIndex: 0, usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } }),
      JSON.stringify({ type: 'step_end', stepIndex: 1, usage: { promptTokens: 200, completionTokens: 100, totalTokens: 300 } }),
    ].join('\n'))

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(2)
    expect(steps[0]!.promptTokens).toBe(100)
    expect(steps[1]!.completionTokens).toBe(100)

    unlinkSync(telemetryFile)
  })

  it('handles empty telemetry', () => {
    mkdirSync(testDir, { recursive: true })
    const telemetryFile = join(testDir, 'empty.ndjson')
    writeFileSync(telemetryFile, '')

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(0)

    unlinkSync(telemetryFile)
  })

  it('handles malformed telemetry lines', () => {
    mkdirSync(testDir, { recursive: true })
    const telemetryFile = join(testDir, 'malformed.ndjson')

    writeFileSync(telemetryFile, [
      'not json',
      JSON.stringify({ type: 'step_end', stepIndex: 0, usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } }),
    ].join('\n'))

    const steps = extractStepsFromTelemetry(telemetryFile)
    expect(steps).toHaveLength(1)

    unlinkSync(telemetryFile)
  })

  it('handles non-existent file', () => {
    const steps = extractStepsFromTelemetry('/nonexistent/file.ndjson')
    expect(steps).toHaveLength(0)
  })

  it('calculates telemetry summary', () => {
    const steps = [
      { stepIndex: 0, promptTokens: 100, completionTokens: 50, totalTokens: 150, timestamp: Date.now() },
      { stepIndex: 1, promptTokens: 200, completionTokens: 100, totalTokens: 300, timestamp: Date.now() },
    ]

    const summary = calculateTelemetrySummary(steps, [], 1000)
    expect(summary.steps).toBe(2)
    expect(summary.promptTokens).toBe(300)
    expect(summary.completionTokens).toBe(150)
    expect(summary.totalTokens).toBe(450)
    expect(summary.durationMs).toBe(1000)
  })

  it('extracts compactions from session', () => {
    mkdirSync(testDir, { recursive: true })
    const sessionFile = join(testDir, 'test.jsonl')

    writeFileSync(sessionFile, [
      JSON.stringify({ type: 'context_compaction', compactionIndex: 0, tokensBefore: 1000, tokensAfter: 500, tokensFreed: 500 }),
      JSON.stringify({ type: 'compaction', compactionIndex: 1, tokensBefore: 800, tokensAfter: 600, tokensFreed: 200 }),
    ].join('\n'))

    const compactions = extractCompactionsFromSession(sessionFile)
    expect(compactions).toHaveLength(2)
    expect(compactions[0]!.tokensFreed).toBe(500)
    expect(compactions[1]!.tokensFreed).toBe(200)

    unlinkSync(sessionFile)
  })

  it('handles non-existent session file', () => {
    const compactions = extractCompactionsFromSession('/nonexistent/file.jsonl')
    expect(compactions).toHaveLength(0)
  })

  it('extracts telemetry from files', () => {
    mkdirSync(testDir, { recursive: true })
    const telemetryFile = join(testDir, 'telemetry.ndjson')
    const sessionFile = join(testDir, 'session.jsonl')

    writeFileSync(telemetryFile, JSON.stringify({ type: 'step_end', stepIndex: 0, usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } }))
    writeFileSync(sessionFile, JSON.stringify({ type: 'context_compaction', compactionIndex: 0, tokensBefore: 1000, tokensAfter: 500, tokensFreed: 500 }))

    const summary = extractTelemetry(telemetryFile, sessionFile, 2000)
    expect(summary.steps).toBe(1)
    expect(summary.compactions).toBe(1)
    expect(summary.promptTokens).toBe(100)
    expect(summary.tokensFreedByCompaction).toBe(500)
    expect(summary.durationMs).toBe(2000)

    unlinkSync(telemetryFile)
    unlinkSync(sessionFile)
  })
})
