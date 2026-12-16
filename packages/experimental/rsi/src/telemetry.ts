/**
 * Telemetry extraction from NDJSON and session logs.
 *
 * Extracts step telemetry from headless NDJSON output and compaction
 * telemetry from session.vN.jsonl logs. Handles zstd compression.
 */

import { readFileSync, existsSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import type { StepDetail, CompactionDetail, TelemetrySummary } from './types.js'

/**
 * Extract step telemetry from NDJSON telemetry file.
 *
 * @param telemetryPath - Path to the NDJSON telemetry file
 * @returns Array of step details with token counts
 */
export function extractStepsFromTelemetry(telemetryPath: string): StepDetail[] {
  if (!existsSync(telemetryPath)) {
    return []
  }

  const content = readFileSync(telemetryPath, 'utf-8')
  const lines = content.trim().split('\n').filter(line => line.trim())
  const steps: StepDetail[] = []

  for (const line of lines) {
    try {
      const event: unknown = JSON.parse(line)
      if (
        typeof event === 'object' &&
        event !== null &&
        'type' in event &&
        event.type === 'status' &&
        'phase' in event &&
        event.phase === 'step_end' &&
        'usage' in event &&
        typeof event.usage === 'object' &&
        event.usage !== null
      ) {
        const usage = event.usage as { inputTokens?: number; outputTokens?: number }
        steps.push({
          stepIndex: steps.length,
          promptTokens: usage.inputTokens ?? 0,
          completionTokens: usage.outputTokens ?? 0,
          totalTokens: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
          timestamp: Date.now(),
        })
      }
    } catch {
      // Skip malformed lines
    }
  }

  return steps
}

/**
 * Extract compaction telemetry from session log file.
 *
 * Scans for compaction/start, compaction/end, compaction/summary, and
 * compaction/prune events to extract compaction details.
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed)
 * @returns Array of compaction details
 */
export function extractCompactionsFromSession(sessionPath: string): CompactionDetail[] {
  if (!existsSync(sessionPath)) {
    return []
  }

  let content: string
  if (sessionPath.endsWith('.zstd')) {
    const compressed = readFileSync(sessionPath)
    const decompressed = zstdDecompressSync(compressed)
    content = decompressed.toString('utf-8')
  } else {
    content = readFileSync(sessionPath, 'utf-8')
  }

  const lines = content.trim().split('\n').filter(line => line.trim())
  const compactions: CompactionDetail[] = []
  let currentCompaction: Partial<CompactionDetail> | null = null

  for (const line of lines) {
    try {
      const event: unknown = JSON.parse(line)
      if (typeof event !== 'object' || event === null || !('type' in event)) {
        continue
      }

      const eventType = event.type as string

      if (eventType === 'compaction/start') {
        if (currentCompaction && currentCompaction.compactionIndex !== undefined) {
          compactions.push(currentCompaction as CompactionDetail)
        }
        currentCompaction = {
          compactionIndex: compactions.length,
          tokensBefore: 0,
          tokensAfter: 0,
          tokensFreed: 0,
          timestamp: Date.now(),
        }
      } else if (eventType === 'compaction/end' && currentCompaction) {
        currentCompaction.tokensAfter = 0
        currentCompaction.tokensFreed = (currentCompaction.tokensBefore ?? 0) - (currentCompaction.tokensAfter ?? 0)
      } else if (eventType === 'compaction/summary' && currentCompaction) {
        const data = 'data' in event ? event.data : undefined
        if (typeof data === 'object' && data !== null && 'summary' in data) {
          currentCompaction.summary = String(data.summary)
        }
      } else if (eventType === 'compaction/prune' && currentCompaction) {
        const data = 'data' in event ? event.data : undefined
        if (typeof data === 'object' && data !== null && 'shadowedTokenCount' in data) {
          const pruned = Number(data.shadowedTokenCount) || 0
          currentCompaction.tokensFreed = (currentCompaction.tokensFreed ?? 0) + pruned
        }
      }
    } catch {
      // Skip malformed lines
    }
  }

  if (currentCompaction && currentCompaction.compactionIndex !== undefined) {
    compactions.push(currentCompaction as CompactionDetail)
  }

  return compactions
}

/**
 * Count repeat-tool-reminder injections from session log.
 *
 * Scans for user/message events with source.kind === 'repeat-tool-reminder'.
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed)
 * @returns Count of repeat-tool-reminder injections
 */
export function countRepeatReminders(sessionPath: string): number {
  if (!existsSync(sessionPath)) {
    return 0
  }

  let content: string
  if (sessionPath.endsWith('.zstd')) {
    const compressed = readFileSync(sessionPath)
    const decompressed = zstdDecompressSync(compressed)
    content = decompressed.toString('utf-8')
  } else {
    content = readFileSync(sessionPath, 'utf-8')
  }

  const lines = content.trim().split('\n').filter(line => line.trim())
  let count = 0

  for (const line of lines) {
    try {
      const event: unknown = JSON.parse(line)
      if (
        typeof event === 'object' &&
        event !== null &&
        'type' in event &&
        event.type === 'user/message' &&
        'data' in event &&
        typeof event.data === 'object' &&
        event.data !== null &&
        'source' in event.data &&
        typeof event.data.source === 'object' &&
        event.data.source !== null &&
        'kind' in event.data.source &&
        event.data.source.kind === 'repeat-tool-reminder'
      ) {
        count++
      }
    } catch {
      // Skip malformed lines
    }
  }

  return count
}

/**
 * Calculate telemetry summary from steps and compactions.
 *
 * @param steps - Array of step details
 * @param compactions - Array of compaction details
 * @param durationMs - Total duration in milliseconds
 * @returns Telemetry summary with aggregated metrics
 */
export function calculateTelemetrySummary(
  steps: StepDetail[],
  compactions: CompactionDetail[],
  durationMs: number,
): TelemetrySummary {
  const promptTokens = steps.reduce((sum, step) => sum + step.promptTokens, 0)
  const completionTokens = steps.reduce((sum, step) => sum + step.completionTokens, 0)
  const totalTokens = promptTokens + completionTokens
  const tokensFreedByCompaction = compactions.reduce((sum, compaction) => sum + compaction.tokensFreed, 0)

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
 * Extract telemetry from NDJSON and session log files.
 *
 * @param telemetryPath - Path to the NDJSON telemetry file
 * @param sessionPath - Path to the session log file (may be zstd-compressed)
 * @param durationMs - Total duration in milliseconds
 * @returns Complete telemetry summary
 */
export function extractTelemetry(
  telemetryPath: string,
  sessionPath: string,
  durationMs: number,
): TelemetrySummary {
  const steps = extractStepsFromTelemetry(telemetryPath)
  const compactions = extractCompactionsFromSession(sessionPath)
  return calculateTelemetrySummary(steps, compactions, durationMs)
}
