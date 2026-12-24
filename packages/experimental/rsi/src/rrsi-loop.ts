/**
 * RRSI search loop for Stage 2B.
 *
 * Orchestrates candidate generation + critic screen + dev evaluation +
 * selection (S' >= S* - delta, delta_C <= beta_0 + beta_1*delta_S) +
 * held-out validation gate + prune_set, and writes every evaluated candidate
 * to history.jsonl and winning snapshots to experiences/.
 */

import type { EvaluateResult } from './types.js'
import { runBenchmark } from './replay.js'
import { selectRRSI, computeDeltaC, computeDeltaS, type RRSICandidate, type SelectionConfig } from './rrsi-selection.js'
import { validateHeldout } from './heldout-gate.js'
import { shouldTestPruning, testPruneSet } from './prune-set.js'
import { appendHistory, stallCheck, type HistoryEntry } from './history.js'
import { writeExperience, hasExperience, type ExperienceEntry } from './experience.js'
import { calibrate, type CalibrationReport } from './calibration.js'

export interface RRSICandidatePatch {
  component: string
  layer: string
  hypothesis: string
  specPath: string
  critic_passed?: boolean
}

export interface RRSIRoundConfig {
  /** Path to incumbent SurfaceSpec JSON. */
  incumbentSpecPath: string
  /** Path to dev benchmark suite JSON. */
  devSuitePath: string
  /** Path to held-out benchmark suite JSON. */
  heldoutSuitePath: string
  /** Path to history.jsonl. */
  historyPath: string
  /** Base directory for experiences/. */
  experiencesBaseDir: string
  /** Candidate patches to evaluate. */
  candidates: RRSICandidatePatch[]
  /** Selection config. */
  selection: Omit<SelectionConfig, 'tried_components'> & { tried_components?: Set<string> }
  /** Round number. */
  round: number
  /** Plane. */
  plane?: 'dsh' | 'office'
  /** Harness commit SHA. */
  harnessCommit?: string
}

export interface RRSIRoundResult {
  round: number
  calibration: CalibrationReport
  s_star: number
  delta: number
  accepted: RRSICandidate[]
  rejected: Array<{ candidate: RRSICandidate; reason: string }>
  best?: RRSICandidate | undefined
  heldout: Array<{ candidateId: string; passed: boolean; score: number }>
  pruned: string[]
  historyEntries: number
  experiencesWritten: number
  stall_flag: boolean
}

export async function runRRSIRound(config: RRSIRoundConfig): Promise<RRSIRoundResult> {
  const {
    incumbentSpecPath,
    devSuitePath,
    heldoutSuitePath,
    historyPath,
    experiencesBaseDir,
    candidates: candidatePatches,
    selection,
    round,
    plane = 'dsh',
    harnessCommit = 'unknown',
  } = config

  // 1. Baseline calibration (3x) on incumbent
  const calibration = await calibrate({
    suitePath: devSuitePath,
    specPath: incumbentSpecPath,
    runsPerTask: 3,
  })
  const s_star = calibration.s0_total
  const delta = calibration.delta_total

  const tried = selection.tried_components ?? new Set<string>()

  // 2. Build RRSICandidate list with dev eval
  const rrsiCandidates: RRSICandidate[] = []
  for (const cp of candidatePatches) {
    let devResults: EvaluateResult[] = []
    let devScore = 0
    let devTokens = 0
    let devPassed = false
    try {
      devResults = await runBenchmark(devSuitePath, cp.specPath, {})
      const passedCount = devResults.filter(r => r.passed).length
      devScore = devResults.length > 0 ? passedCount / devResults.length : 0
      devTokens = devResults.reduce((s, r) => s + r.metrics.totalTokens, 0)
      devPassed = devScore >= s_star - delta
    } catch {
      devPassed = false
    }

    const baselineResults = await runBenchmark(devSuitePath, incumbentSpecPath, {})
    const baselineTokens = baselineResults.reduce((s, r) => s + r.metrics.totalTokens, 0)
    const baselineScore = baselineResults.length > 0
      ? baselineResults.filter(r => r.passed).length / baselineResults.length
      : 0

    const baselineSummary = {
      promptTokens: 0, completionTokens: 0, totalTokens: baselineTokens, steps: 0, compactions: 0,
      tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 0, stepDetails: [], compactionDetails: [],
    }
    const devSummary = {
      promptTokens: 0, completionTokens: 0, totalTokens: devTokens, steps: 0, compactions: 0,
      tokensFreedByCompaction: 0, repeatReminders: 0, durationMs: 0, stepDetails: [], compactionDetails: [],
    }
    const dc = computeDeltaC(baselineSummary, devSummary)
    const ds = computeDeltaS(baselineScore, devScore)

    rrsiCandidates.push({
      component: cp.component,
      layer: cp.layer,
      hypothesis: cp.hypothesis,
      delta_S: ds,
      delta_C: dc,
      critic_passed: cp.critic_passed ?? true,
      dev_passed: devPassed,
      dev_score: devScore,
      dev_tokens: devTokens,
      heldout_passed: false,
      heldout_score: 0,
      heldout_tokens: 0,
      selected: false,
    })
  }

  // 3. Selection
  const selConfig: SelectionConfig = {
    s_star,
    delta,
    beta_0: selection.beta_0,
    beta_1: selection.beta_1,
    tried_components: tried,
  }
  const selectionResult = selectRRSI(rrsiCandidates, selConfig)

  // 4. Held-out validation for accepted
  const heldout: Array<{ candidateId: string; passed: boolean; score: number }> = []
  for (const cand of selectionResult.accepted) {
    const cp = candidatePatches.find(c => c.component === cand.component)
    if (!cp) continue
    const hv = await validateHeldout({
      heldoutSuitePath,
      specPath: cp.specPath,
      candidate: cand,
      candidateId: cand.component,
    })
    cand.heldout_passed = hv.passed
    cand.heldout_score = hv.score
    cand.heldout_tokens = hv.tokens
    heldout.push({ candidateId: cand.component, passed: hv.passed, score: hv.score })
  }

  // 5. Prune set (only if a prune set with items is provided; scaffold)
  const pruneSet: import('./prune-set.js').PruneSet = { items: [], last_prune_round: 0, prune_interval: 2 }
  const prunable = shouldTestPruning(pruneSet, round)
  let pruned: string[] = []
  if (prunable && pruneSet.items.length > 0) {
    const results = await testPruneSet({
      prune_set: pruneSet,
      s_star,
      delta,
      current_round: round,
      evaluate: () => Promise.resolve({ score: s_star, tokens: 0 }),
    })
    pruned = results.filter(r => r.success).map(r => r.item.id)
  }

  // 6. Write history.jsonl
  let historyCount = 0
  for (const cand of rrsiCandidates) {
    const accepted = selectionResult.accepted.includes(cand)
    const rejectedEntry = selectionResult.rejected.find(r => r.candidate === cand)
    const outcome: HistoryEntry['outcome'] = accepted
      ? (cand.heldout_passed ? 'kept' : 'rejected')
      : (rejectedEntry ? 'rejected' : 'inconclusive')
    const entry: HistoryEntry = {
      id: `${round}-${cand.component}`,
      ts: new Date().toISOString(),
      plane,
      round,
      component: cand.component,
      layer: cand.layer,
      hypothesis: cand.hypothesis,
      diff_stat: '',
      harness_commit: harnessCommit,
      critic_verdict: cand.critic_passed ? 'pass' : 'reject:critic',
      delta_S: cand.delta_S,
      delta_C: cand.delta_C,
      accepted,
      outcome,
      stall_flag: false,
    }
    appendHistory(entry, historyPath)
    historyCount++
  }

  // 7. Write experiences for winners
  let expCount = 0
  for (const cand of selectionResult.accepted) {
    if (!cand.heldout_passed) continue
    const cp = candidatePatches.find(c => c.component === cand.component)
    const entry: ExperienceEntry = {
      id: `rsi-${round}-${cand.component}`,
      domain: plane === 'dsh' ? 'dsh-body' : 'mmx-office',
      type: 'win',
      source_ref: `M-870 round ${round}`,
      cue: `Component ${cand.component} improved dev score to ${cand.dev_score}`,
      lesson: cand.hypothesis,
      evidence: `dev_score=${cand.dev_score}, heldout_score=${cand.heldout_score}, delta_C=${cand.delta_C}`,
      outcome_metrics: { delta_S: cand.delta_S, delta_C: cand.delta_C },
    }
    if (hasExperience(entry)) {
      writeExperience(experiencesBaseDir, entry, { 'overlay.json': JSON.stringify(cp?.specPath ?? '', null, 2) })
      expCount++
    }
  }

  // 8. stall check
  const triedSet = new Set([...tried, ...rrsiCandidates.map(c => c.component)])
  const sc = stallCheck(historyPath, triedSet)

  return {
    round,
    calibration,
    s_star,
    delta,
    accepted: selectionResult.accepted,
    rejected: selectionResult.rejected,
    best: selectionResult.best,
    heldout,
    pruned,
    historyEntries: historyCount,
    experiencesWritten: expCount,
    stall_flag: sc.stall_flag,
  }
}
