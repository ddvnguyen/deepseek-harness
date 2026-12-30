/**
 * Telemetry extraction from NDJSON and session logs.
 *
 * Extracts step telemetry from headless `--json` NDJSON output
 * (`packages/bundle/headless/src/json-stream.ts`: billed tokens live on
 * `status`/`step_end` `usage` as `{ inputTokens, outputTokens }`) and
 * compaction/`repeat-tool-reminder` telemetry from persisted
 * `session.vN.jsonl[.zstd]` logs (the `--json` projection omits both).
 */

import { readFileSync, existsSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import type { StepDetail, CompactionDetail, TelemetrySummary } from './types.js'

/**
 * Extract step telemetry from an NDJSON telemetry file.
 *
 * @param telemetryPath - Path to the NDJSON telemetry file.
 * @returns Array of step details with token counts.
 */
export function extractStepsFromTelemetry(telemetryPath: string): StepDetail[] {
  if (!existsSync(telemetryPath)) {
    return []
  }

  const content = readFileSync(telemetryPath, 'utf-8')
  const lines = content.trim().split('\n').filter(line => line.trim())
  const steps: StepDetail[] = []

  for (const line of lines) {
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch (_malformedLine) {
      // Non-JSON telemetry lines carry no step_end usage; skip them.
      continue
    }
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
  }

  return steps
}

/**
 * Read a session log, transparently decompressing `.zstd` artifacts.
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed).
 * @returns File content, or `undefined` when the file does not exist.
 */
function readSessionLog(sessionPath: string): string | undefined {
  if (!existsSync(sessionPath)) {
    return undefined
  }

  if (sessionPath.endsWith('.zstd')) {
    const compressed = readFileSync(sessionPath)
    const decompressed = zstdDecompressSync(compressed)
    return decompressed.toString('utf-8')
  }
  return readFileSync(sessionPath, 'utf-8')
}

/**
 * Parse one session log line into an event record.
 *
 * @param line - Raw JSONL line.
 * @returns Parsed event, or `undefined` for malformed lines.
 */
function parseSessionEvent(line: string): Record<string, unknown> | undefined {
  let event: unknown
  try {
    event = JSON.parse(line)
  } catch {
    return undefined
  }
  if (typeof event !== 'object' || event === null || Array.isArray(event) || !('type' in event)) {
    return undefined
  }
  return event
}

/**
 * compaction/summary payload shape (see `packages/compaction/compaction/src/types.ts`
 * via `commitCompactionBody` in `packages/compaction/compaction-basic/src/region.ts`).
 */
interface CompactionSummaryData {
  summary?: unknown
  shadowedTokenCount?: unknown
}

/**
 * Extract compaction telemetry from a session log file.
 *
 * Scans for `compaction/start`, `compaction/end`, `compaction/summary`, and
 * `compaction/prune` events. A `compaction/summary` contributes its
 * `data.shadowedTokenCount` to `tokensFreed`; a `compaction/end` carrying
 * `data.error` records the failure on the compaction; a standalone
 * `compaction/prune` (the tool-result pruner's shadow-price event, emitted
 * without an enclosing compaction) becomes its own entry.
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed).
 * @returns Array of compaction details.
 */
export function extractCompactionsFromSession(sessionPath: string): CompactionDetail[] {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return []
  }

  const lines = content.trim().split('\n').filter(line => line.trim())
  const compactions: CompactionDetail[] = []
  let currentCompaction: CompactionDetail | null = null

  const closeCurrent = (): void => {
    if (currentCompaction !== null) {
      compactions.push(currentCompaction)
      currentCompaction = null
    }
  }

  for (const line of lines) {
    const event = parseSessionEvent(line)
    if (event === undefined) continue

    const eventType = event.type as string
    const data = ('data' in event && typeof event.data === 'object' && event.data !== null)
      ? event.data as Record<string, unknown>
      : undefined

    if (eventType === 'compaction/start') {
      closeCurrent()
      currentCompaction = {
        compactionIndex: compactions.length,
        tokensBefore: 0,
        tokensAfter: 0,
        tokensFreed: 0,
        timestamp: Date.now(),
      }
    } else if (eventType === 'compaction/end') {
      if (currentCompaction === null) continue
      // tokensFreed accumulates shadow prices from summary/prune events; the
      // end event only records whether the attempt closed cleanly.
      if (data !== undefined && typeof data.error === 'string' && data.error !== '') {
        currentCompaction.error = data.error
      } else if (data !== undefined && data.error !== undefined && data.error !== null) {
        currentCompaction.error = JSON.stringify(data.error)
      }
    } else if (eventType === 'compaction/summary') {
      if (currentCompaction === null) continue
      const summary = data as CompactionSummaryData | undefined
      if (summary !== undefined && typeof summary.summary === 'string') {
        currentCompaction.summary = summary.summary
      }
      if (summary !== undefined && typeof summary.shadowedTokenCount === 'number') {
        currentCompaction.tokensFreed += summary.shadowedTokenCount
      }
    } else if (eventType === 'compaction/prune') {
      const shadowed = data !== undefined && typeof data.shadowedTokenCount === 'number'
        ? data.shadowedTokenCount
        : 0
      if (currentCompaction !== null) {
        currentCompaction.tokensFreed += shadowed
      } else {
        // Standalone prune: the tool-result pruner's shadow-price event with no
        // enclosing compaction lifecycle.
        compactions.push({
          compactionIndex: compactions.length,
          tokensBefore: 0,
          tokensAfter: 0,
          tokensFreed: shadowed,
          timestamp: Date.now(),
        })
      }
    }
  }

  closeCurrent()
  return compactions
}

/**
 * Count repeat-tool-reminder injections from a session log.
 *
 * Scans for `user/message` events with `source.kind === 'repeat-tool-reminder'`
 * (the `{kind:'repeat-tool-reminder'}` producer source stamped by
 * `packages/guard/repeat-tool-reminder/src/index.ts`).
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed).
 * @returns Count of repeat-tool-reminder injections.
 */
export function countRepeatReminders(sessionPath: string): number {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return 0
  }

  const lines = content.trim().split('\n').filter(line => line.trim())
  let count = 0

  for (const line of lines) {
    const event = parseSessionEvent(line)
    if (event === undefined) continue
    if (event.type !== 'user/message') continue
    const data = event.data
    if (typeof data !== 'object' || data === null) continue
    const source = (data as Record<string, unknown>).source
    if (typeof source !== 'object' || source === null) continue
    if ((source as Record<string, unknown>).kind === 'repeat-tool-reminder') {
      count++
    }
  }

  return count
}

/**
 * Calculate telemetry summary from steps and compactions.
 *
 * @param steps - Array of step details.
 * @param compactions - Array of compaction details.
 * @param durationMs - Total duration in milliseconds.
 * @param repeatReminders - Count of repeat-tool-reminder injections.
 * @returns Telemetry summary with aggregated metrics.
 */
export function calculateTelemetrySummary(
  steps: StepDetail[],
  compactions: CompactionDetail[],
  durationMs: number,
  repeatReminders = 0,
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
    repeatReminders,
    durationMs,
    stepDetails: steps,
    compactionDetails: compactions,
  }
}

/**
 * Extract telemetry from NDJSON and session log files.
 *
 * @param telemetryPath - Path to the NDJSON telemetry file.
 * @param sessionPath - Path to the session log file (may be zstd-compressed).
 * @param durationMs - Total duration in milliseconds.
 * @returns Complete telemetry summary.
 */
export function extractTelemetry(
  telemetryPath: string,
  sessionPath: string,
  durationMs: number,
): TelemetrySummary {
  const steps = extractStepsFromTelemetry(telemetryPath)
  const compactions = extractCompactionsFromSession(sessionPath)
  const repeatReminders = countRepeatReminders(sessionPath)
  return calculateTelemetrySummary(steps, compactions, durationMs, repeatReminders)
}
