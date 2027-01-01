/**
 * Builds the per-run MMX score record attached to an RSI evaluation result.
 *
 * Sources only fields the harness can observe offline: task tier, model pin,
 * telemetry duration, and session-log turns, tools and skills. Fields that need
 * external systems (cost billing, identity behavior) stay null.
 */

import { countTurnsFromSession, extractSkillNamesFromSession, extractToolCountsFromSession } from './telemetry.js'
import { MMX_SCORING_VERSION, mmxTierBudgetFor, scoreRun } from './scoring.js'
import type { MmxRunScoreRecord, ModelPin, ReplayTask, TelemetrySummary } from './types.js'

/**
 * Offline inputs for one run's score record.
 */
export interface RunScoreRecordInput {
  /** Task definition carrying the complexity tier. */
  task: ReplayTask
  /** Model pin under evaluation, if pinned. */
  model?: ModelPin | undefined
  /** Telemetry summary extracted from the run. */
  telemetry: TelemetrySummary
  /** Persisted session log path for turn/tool counts. */
  sessionPath: string
  /** Grader verdict. */
  passed: boolean
  /** True when the run itself failed (non-zero exit or spawn error). */
  infraFailure: boolean
}

/**
 * Maps the offline run verdict to the MMX outcome vocabulary.
 *
 * @param infraFailure - True when the run itself failed.
 * @param passed - Grader verdict.
 * @returns `clean_pass` on a passing run, `agent_failure` on a failing run,
 * or undefined when the run failed at infrastructure level (no outcome).
 */
function outcomeForRun(infraFailure: boolean, passed: boolean): string | undefined {
  if (infraFailure) return undefined
  return passed ? 'clean_pass' : 'agent_failure'
}

/**
 * Builds the MMX score record for one replay run.
 *
 * @param input - Task, model pin, telemetry, session path, and run verdict.
 * @returns A record with sourced fields filled; unobservable fields (cost,
 * identity) and null-scored fields stay null.
 */
export function buildRunScoreRecord(input: RunScoreRecordInput): MmxRunScoreRecord {
  const budget = input.task.complexity_tier !== undefined
    ? mmxTierBudgetFor(input.task.complexity_tier)
    : undefined
  const turnsCount = countTurnsFromSession(input.sessionPath)
  const toolCounts = extractToolCountsFromSession(input.sessionPath)
  const skills = extractSkillNamesFromSession(input.sessionPath)
  const activeWorktimeSec = input.telemetry.durationMs > 0
    ? Math.round(input.telemetry.durationMs / 1000)
    : undefined
  const score = scoreRun({
    tier: input.task.complexity_tier,
    outcome: outcomeForRun(input.infraFailure, input.passed),
    infraFailure: input.infraFailure,
    expectedWorktimeMin: budget?.worktimeMin,
    activeWorktimeSec,
    expectedTurns: budget?.turns,
    turnsCount,
    modelQuality: input.model?.model_quality,
  })
  return {
    complexity_tier: input.task.complexity_tier ?? null,
    model_quality: input.model?.model_quality ?? null,
    active_worktime_sec: activeWorktimeSec ?? null,
    cost_usd_est: null,
    turns_count: turnsCount ?? null,
    tools_used_json: toolCounts !== undefined ? JSON.stringify(toolCounts) : null,
    skills_loaded: skills !== undefined ? JSON.stringify(skills) : null,
    identity_behavior_json: null,
    identity_score: null,
    raw_score: score.rawScore,
    expected_score: score.expectedScore,
    harness_lift: score.lift,
    scoring_version: MMX_SCORING_VERSION,
    infra_failure: input.infraFailure,
  }
}
