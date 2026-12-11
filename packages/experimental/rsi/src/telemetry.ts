/**
 * Telemetry extraction from agent runs.
 *
 * Parses step_end.usage events from --json NDJSON output and
 * compaction events from session JSONL files.
 */

import { readFileSync } from 'node:fs'
import type { TelemetrySummary, StepDetail, CompactionDetail } from './types.js'

/**
 * Extract telemetry from NDJSON telemetry file.
 *
 * @param telemetryPath - Path to the NDJSON telemetry file.
 * @returns Array of step details.
 */
export function extractStepsFromTelemetry(telemetryPath: string): StepDetail[] {
  try {
    const content = readFileSync(telemetryPath, 'utf-8')
    const lines = content.trim().split('\n').filter(line => line.trim() !== '')

    const steps: StepDetail[] = []

    for (const line of lines) {
      try {
        const event = JSON.parse(line)

        // Look for step_end events with usage data
        if (event.type === 'step_end' && event.usage) {
          steps.push({
            stepIndex: event.stepIndex ?? steps.length,
            promptTokens: event.usage.promptTokens ?? 0,
            completionTokens: event.usage.completionTokens ?? 0,
            totalTokens: event.usage.totalTokens ?? 0,
            timestamp: event.timestamp ?? Date.now(),
          })
        }
      } catch {
        // Skip malformed lines
      }
    }

    return steps
  } catch {
    return []
  }
}

/**
 * Extract compaction events from session JSONL file.
 *
 * @param sessionPath - Path to the session JSONL file.
 * @returns Array of compaction details.
 */
export function extractCompactionsFromSession(sessionPath: string): CompactionDetail[] {
  try {
    const content = readFileSync(sessionPath, 'utf-8')
    const lines = content.trim().split('\n').filter(line => line.trim() !== '')

    const compactions: CompactionDetail[] = []

    for (const line of lines) {
      try {
        const event = JSON.parse(line)

        // Look for compaction events
        if (event.type === 'context_compaction' || event.type === 'compaction') {
          compactions.push({
            compactionIndex: compactions.length,
            tokensBefore: event.tokensBefore ?? 0,
            tokensAfter: event.tokensAfter ?? 0,
            tokensFreed: event.tokensFreed ?? 0,
            timestamp: event.timestamp ?? Date.now(),
            summary: event.summary,
          })
        }
      } catch {
        // Skip malformed lines
      }
    }

    return compactions
  } catch {
    return []
  }
}

/**
 * Calculate telemetry summary from steps and compactions.
 *
 * @param steps - Array of step details.
 * @param compactions - Array of compaction details.
 * @param durationMs - Total duration in milliseconds.
 * @returns Telemetry summary.
 */
export function calculateTelemetrySummary(
  steps: StepDetail[],
  compactions: CompactionDetail[],
  durationMs: number = 0,
): TelemetrySummary {
  let promptTokens = 0
  let completionTokens = 0
  let totalTokens = 0
  let tokensFreedByCompaction = 0

  for (const step of steps) {
    promptTokens += step.promptTokens
    completionTokens += step.completionTokens
    totalTokens += step.totalTokens
  }

  for (const compaction of compactions) {
    tokensFreedByCompaction += compaction.tokensFreed
  }

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    steps: steps.length,
    compactions: compactions.length,
    tokensFreedByCompaction,
    durationMs,
    stepDetails: steps,
    compactionDetails: compactions,
  }
}

/**
 * Extract complete telemetry from telemetry and session files.
 *
 * @param telemetryPath - Path to the NDJSON telemetry file.
 * @param sessionPath - Path to the session JSONL file.
 * @param durationMs - Total duration in milliseconds.
 * @returns Complete telemetry summary.
 */
export function extractTelemetry(
  telemetryPath: string,
  sessionPath: string,
  durationMs: number = 0,
): TelemetrySummary {
  const steps = extractStepsFromTelemetry(telemetryPath)
  const compactions = extractCompactionsFromSession(sessionPath)

  return calculateTelemetrySummary(steps, compactions, durationMs)
}
