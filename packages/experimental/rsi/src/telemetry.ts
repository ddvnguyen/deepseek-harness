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
 * @returns Array of step details with token counts, or `undefined` when the
 * file does not exist.
 */
export function extractStepsFromTelemetry(telemetryPath: string): StepDetail[] | undefined {
  if (!existsSync(telemetryPath)) {
    return undefined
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
 * @returns Array of compaction details, or `undefined` when the file does
 * not exist.
 */
export function extractCompactionsFromSession(sessionPath: string): CompactionDetail[] | undefined {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return undefined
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
 * @returns Count of repeat-tool-reminder injections, or `undefined` when the
 * file does not exist.
 */
export function countRepeatReminders(sessionPath: string): number | undefined {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return undefined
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
 * Aggregate tool-call counts from a session log.
 *
 * Scans `tool/call` events and counts them by the tool name in `data.name`
 * (the agent-loop event shape `{ type: 'tool/call', data: { turn, step,
 * callId, name, arguments } }`).
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed).
 * @returns Map of tool name to call count, or `undefined` when the file does
 * not exist.
 */
export function extractToolCountsFromSession(sessionPath: string): Record<string, number> | undefined {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return undefined
  }

  const lines = content.trim().split('\n').filter(line => line.trim())
  const counts: Record<string, number> = {}

  for (const line of lines) {
    const event = parseSessionEvent(line)
    if (event === undefined || event.type !== 'tool/call') continue
    const data = event.data
    if (typeof data !== 'object' || data === null || !('name' in data)) continue
    const name = data.name
    if (typeof name !== 'string') continue
    counts[name] = (counts[name] ?? 0) + 1
  }

  return counts
}

/**
 * Lists the skills a run loaded, from `skill` tool calls in the session log.
 *
 * @param sessionPath - Persisted session log path.
 * @returns Unique skill names in first-use order, or undefined when the log is
 * missing.
 */
export function extractSkillNamesFromSession(sessionPath: string): string[] | undefined {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return undefined
  }

  const names = new Set<string>()
  for (const line of content.split('\n')) {
    const event = parseSessionEvent(line)
    if (event === undefined || event.type !== 'tool/call') continue
    const data = event.data
    if (typeof data !== 'object' || data === null || !('name' in data) || data.name !== 'skill') continue
    if (!('arguments' in data) || typeof data.arguments !== 'string') continue
    let args: unknown
    try {
      args = JSON.parse(data.arguments)
    } catch (_unparsedArguments) {
      // The model sent malformed arguments, so the call loaded no skill.
      continue
    }
    if (typeof args === 'object' && args !== null && 'name' in args && typeof args.name === 'string') {
      names.add(args.name)
    }
  }

  return [...names]
}

/**
 * Count completed turns from a session log.
 *
 * Every `turn/end` event (`{ type: 'turn/end', data: { turn, reason } }`)
 * closes one turn, so the event count is the turn count.
 *
 * @param sessionPath - Path to the session log file (may be zstd-compressed).
 * @returns Number of `turn/end` events, or `undefined` when the file does
 * not exist.
 */
export function countTurnsFromSession(sessionPath: string): number | undefined {
  const content = readSessionLog(sessionPath)
  if (content === undefined) {
    return undefined
  }

  const lines = content.trim().split('\n').filter(line => line.trim())
  let turns = 0

  for (const line of lines) {
    const event = parseSessionEvent(line)
    if (event !== undefined && event.type === 'step/end') {
      turns++
    }
  }

  return turns
}

/**
 * Calculate telemetry summary from steps and compactions.
 *
 * A missing source (`undefined`) aggregates as empty, so the summary always
 * reports complete numbers.
 *
 * @param steps - Array of step details, or `undefined` when unavailable.
 * @param compactions - Array of compaction details, or `undefined` when
 * unavailable.
 * @param durationMs - Total duration in milliseconds.
 * @param repeatReminders - Count of repeat-tool-reminder injections, or
 * `undefined` when unavailable.
 * @returns Telemetry summary with aggregated metrics.
 */
export function calculateTelemetrySummary(
  steps: StepDetail[] | undefined,
  compactions: CompactionDetail[] | undefined,
  durationMs: number,
  repeatReminders?: number,
): TelemetrySummary {
  const stepDetails = steps ?? []
  const compactionDetails = compactions ?? []
  const promptTokens = stepDetails.reduce((sum, step) => sum + step.promptTokens, 0)
  const completionTokens = stepDetails.reduce((sum, step) => sum + step.completionTokens, 0)
  const totalTokens = promptTokens + completionTokens
  const tokensFreedByCompaction = compactionDetails.reduce((sum, compaction) => sum + compaction.tokensFreed, 0)

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    steps: stepDetails.length,
    compactions: compactionDetails.length,
    tokensFreedByCompaction,
    repeatReminders: repeatReminders ?? 0,
    durationMs,
    stepDetails,
    compactionDetails,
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
