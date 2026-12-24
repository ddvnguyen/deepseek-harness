/**
 * Append-only edit ledger for RRSI (history.jsonl).
 *
 * Records every evaluated/screened candidate (winners, losers, Critic rejects)
 * as one JSONL line. Supports read, append, and stall-check (untried components).
 */

import { readFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export interface HistoryEntry {
  id: string
  ts: string
  plane: 'dsh' | 'office'
  round: number
  component: string
  layer: string
  problem_id?: string
  hypothesis: string
  diff_stat: string
  harness_commit: string
  critic_verdict: string
  delta_S: number
  delta_C: number
  accepted: boolean
  outcome: 'kept' | 'rejected' | 'inconclusive' | 'pending' | 'critic_rejected' | 'pruned'
  stall_flag: boolean
}

export const K_COMPONENTS = [
  'dsh_instructions',
  'dsh_system_prompt',
  'dsh_guard',
  'dsh_compaction',
  'dsh_tools_mode',
  'skill',
  'dsh_hooks_team',
] as const

export interface HistoryOptions {
  /** Path to the history.jsonl file. */
  historyPath: string
}

function ensureDir(filePath: string): void {
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

export function appendHistory(entry: HistoryEntry, historyPath: string): void {
  ensureDir(historyPath)
  appendFileSync(historyPath, JSON.stringify(entry) + '\n', 'utf-8')
}

export function readHistory(historyPath: string): HistoryEntry[] {
  if (!existsSync(historyPath)) return []
  const content = readFileSync(historyPath, 'utf-8')
  return content
    .trim()
    .split('\n')
    .filter(l => l.trim())
    .map(l => JSON.parse(l) as HistoryEntry)
}

export function stallCheck(historyPath: string, triedComponents: Set<string> = new Set()): {
  stall_flag: boolean
  untried: string[]
} {
  const entries = readHistory(historyPath)
  // stall if last 2 rounds had zero accepted edits
  const rounds = new Set(entries.map(e => e.round))
  const lastTwo = [...rounds].sort((a, b) => b - a).slice(0, 2)
  let acceptedInLastTwo = 0
  for (const r of lastTwo) {
    acceptedInLastTwo += entries.filter(e => e.round === r && e.accepted).length
  }
  const stall_flag = lastTwo.length >= 2 && acceptedInLastTwo === 0
  const untried = K_COMPONENTS.filter(c => !triedComponents.has(c))
  return { stall_flag, untried }
}
