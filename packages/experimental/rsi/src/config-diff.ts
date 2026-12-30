/**
 * Config dump-diff guard for detecting configuration drift.
 *
 * Captures and compares agent configuration snapshots, and diffs composed
 * `dsh --profile <name> --dump-config` trees so a whole-row `--patch`
 * replacement never silently drops keys. The dump runners shell out to the
 * `dsh` CLI; unit tests inject a stub runner instead.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { SurfaceSpec } from './types.js'

/**
 * A captured configuration snapshot.
 */
export interface ConfigSnapshot {
  /** Hash of the full configuration. */
  hash: string
  /** The configuration data. */
  data: Record<string, unknown>
  /** Timestamp of capture. */
  capturedAt: string
  /** Optional label for the snapshot. */
  label?: string
}

/**
 * Result of comparing two configuration snapshots.
 */
export interface ConfigDiffResult {
  /** Whether the configurations are identical. */
  identical: boolean
  /** Paths of keys that were added. */
  added: string[]
  /** Paths of keys that were removed. */
  removed: string[]
  /** Paths of keys whose values changed. */
  changed: string[]
  /** Human-readable diff summary. */
  summary: string
}

/**
 * One composed config row keyed by loader id.
 */
export interface DumpedRow {
  /** Loader row id. */
  id: string
  /** Row config value (`undefined` when the row carries no config). */
  config?: unknown
}

/**
 * Result of diffing two composed config dumps.
 */
export interface DumpDiffResult {
  /** Whether both dumps compose to the same rows. */
  identical: boolean
  /** Row ids present only in the candidate dump. */
  addedRows: string[]
  /** Row ids present only in the incumbent dump. */
  removedRows: string[]
  /** Config keys dropped by a whole-row replacement, by row id. */
  droppedKeys: Array<{ row: string; keys: string[] }>
  /** Rows whose config value changed without dropping keys, by row id. */
  changedRows: string[]
  /** Human-readable diff summary. */
  summary: string
}

/**
 * Runs a `dsh` CLI invocation and returns stdout.
 * Injectable so unit tests can stub the CLI.
 *
 * @param args - Argv for the `dsh` binary.
 * @param options - Working directory for the invocation.
 * @returns Stdout text.
 */
export type DumpRunner = (args: string[], options?: { cwd?: string }) => string

/**
 * Default runner: executes the `dsh` binary from `PATH` (or `DSH_BIN`).
 *
 * @param args - Argv for the `dsh` binary.
 * @param options - Working directory for the invocation.
 * @returns Stdout text.
 */
export function defaultDumpRunner(args: string[], options?: { cwd?: string }): string {
  const bin = process.env.DSH_BIN ?? 'dsh'
  return execFileSync(bin, args, {
    cwd: options?.cwd,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  })
}

/**
 * Capture the JSON Schema for profile entries and patches without mounting
 * (`dsh --profile <name> --dump-config-schema`).
 *
 * @param profile - Profile name.
 * @param runner - CLI runner (defaults to the real `dsh` binary).
 * @param cwd - Working directory for the invocation.
 * @returns Parsed schema document.
 */
export function dumpConfigSchema(profile: string, runner: DumpRunner = defaultDumpRunner, cwd?: string): unknown {
  const stdout = runner(['--profile', profile, '--dump-config-schema'], cwd === undefined ? undefined : { cwd })
  const parsed: unknown = JSON.parse(stdout)
  return parsed
}

/**
 * Compose the profile tree with overlays applied
 * (`dsh --profile <name> --dump-config [--patch ...]`).
 *
 * @param profile - Profile name.
 * @param patches - Overlay paths in argv order.
 * @param runner - CLI runner (defaults to the real `dsh` binary).
 * @param cwd - Working directory for the invocation.
 * @returns Composed tree text (loadable YAML).
 */
export function dumpConfig(
  profile: string,
  patches: string[] = [],
  runner: DumpRunner = defaultDumpRunner,
  cwd?: string,
): string {
  const args = ['--profile', profile, '--dump-config']
  for (const patch of patches) {
    args.push('--patch', patch)
  }
  return runner(args, cwd === undefined ? undefined : { cwd })
}

/**
 * Parse a `--dump-config` tree into rows keyed by loader id.
 *
 * The dump renders one YAML document whose top-level entries carry `id` and
 * optional `config`; this parser handles that row list without a YAML
 * dependency by scanning top-level `- id:` entries and capturing their raw
 * `config:` blocks for key comparison.
 *
 * @param dump - `--dump-config` output text.
 * @returns Rows keyed by loader id.
 */
export function parseDumpedRows(dump: string): DumpedRow[] {
  const rows: DumpedRow[] = []
  const lines = dump.split('\n')
  let current: { id: string; configLines: string[] } | null = null
  let inConfig = false
  let configIndent = 0

  const flush = (): void => {
    if (current !== null) {
      const row: DumpedRow = { id: current.id }
      if (current.configLines.length > 0) {
        row.config = current.configLines.join('\n')
      }
      rows.push(row)
    }
    current = null
    inConfig = false
  }

  for (const line of lines) {
    // Skip dump source comments.
    if (line.startsWith('#')) continue
    const idMatch = /^- id:\s*(\S+)\s*$/.exec(line)
    if (idMatch?.[1] !== undefined) {
      flush()
      current = { id: idMatch[1], configLines: [] }
      continue
    }
    if (current === null) continue
    const configMatch = /^(\s*)config:\s*(.*)$/.exec(line)
    if (configMatch !== null && !inConfig) {
      inConfig = true
      configIndent = configMatch[1]?.length ?? 0
      const rest = configMatch[2] ?? ''
      if (rest !== '') {
        current.configLines.push(' '.repeat(Math.max(0, (configMatch[1]?.length ?? 0) + 2)) + rest)
      }
      continue
    }
    if (inConfig) {
      if (line.trim() === '') continue
      const indent = line.length - line.trimStart().length
      if (indent <= configIndent && line.trim() !== '') {
        // Next row-level key: config block ended.
        inConfig = false
        continue
      }
      current.configLines.push(line)
    }
  }
  flush()
  return rows
}

/**
 * Collect dot-delimited leaf key paths from a raw config block.
 *
 * @param block - Raw config block text (or scalar).
 * @returns Leaf key paths.
 */
function configBlockKeys(block: unknown): string[] {
  if (typeof block !== 'string' || block.trim() === '') return []
  const keys: string[] = []
  for (const line of block.split('\n')) {
    const match = /^(\s*)([^:#\s][^:]*):/.exec(line)
    if (match?.[2] !== undefined) {
      keys.push(match[2].trim())
    }
  }
  return [...new Set(keys)]
}

/**
 * Diff an incumbent composed tree against a candidate tree produced with a
 * candidate overlay applied. A whole-row `--patch` replacement drops every
 * key the overlay does not restate, so dropped keys are reported per row.
 *
 * @param before - Incumbent `--dump-config` output (no candidate overlay).
 * @param after - Candidate `--dump-config` output (candidate overlay applied).
 * @returns Row-keyed diff result.
 */
export function diffDumpedConfigs(before: string, after: string): DumpDiffResult {
  const beforeRows = new Map(parseDumpedRows(before).map(row => [row.id, row]))
  const afterRows = new Map(parseDumpedRows(after).map(row => [row.id, row]))

  const addedRows = [...afterRows.keys()].filter(id => !beforeRows.has(id))
  const removedRows = [...beforeRows.keys()].filter(id => !afterRows.has(id))
  const droppedKeys: Array<{ row: string; keys: string[] }> = []
  const changedRows: string[] = []

  for (const [id, beforeRow] of beforeRows) {
    const afterRow = afterRows.get(id)
    if (afterRow === undefined) continue
    const beforeText = typeof beforeRow.config === 'string' ? beforeRow.config : ''
    const afterText = typeof afterRow.config === 'string' ? afterRow.config : ''
    if (beforeText === afterText) continue
    const beforeKeys = new Set(configBlockKeys(beforeText))
    const afterKeys = new Set(configBlockKeys(afterText))
    const dropped = [...beforeKeys].filter(key => !afterKeys.has(key))
    if (dropped.length > 0) {
      droppedKeys.push({ row: id, keys: dropped.sort() })
    } else {
      changedRows.push(id)
    }
  }

  const identical = addedRows.length === 0 && removedRows.length === 0
    && droppedKeys.length === 0 && changedRows.length === 0

  const parts: string[] = []
  if (addedRows.length > 0) parts.push(`+${addedRows.length} rows (${addedRows.join(', ')})`)
  if (removedRows.length > 0) parts.push(`-${removedRows.length} rows (${removedRows.join(', ')})`)
  for (const dropped of droppedKeys) {
    parts.push(`row ${dropped.row} drops keys: ${dropped.keys.join(', ')}`)
  }
  if (changedRows.length > 0) parts.push(`~${changedRows.length} rows changed (${changedRows.join(', ')})`)

  return {
    identical,
    addedRows,
    removedRows,
    droppedKeys,
    changedRows,
    summary: identical ? 'identical' : parts.join('; '),
  }
}

/**
 * Guard a candidate overlay: compose the profile with and without it and
 * reject whole-row replacements that silently drop incumbent keys.
 *
 * @param profile - Profile name.
 * @param overlayPath - Candidate overlay path.
 * @param runner - CLI runner (defaults to the real `dsh` binary).
 * @param cwd - Working directory for the invocation.
 * @returns Diff result; `identical` is false when the overlay changes composition.
 */
export function guardOverlayWholeRowReplacement(
  profile: string,
  overlayPath: string,
  runner: DumpRunner = defaultDumpRunner,
  cwd?: string,
): DumpDiffResult {
  const before = dumpConfig(profile, [], runner, cwd)
  const after = dumpConfig(profile, [overlayPath], runner, cwd)
  return diffDumpedConfigs(before, after)
}

/**
 * Capture a configuration snapshot from a SurfaceSpec.
 *
 * @param spec - The SurfaceSpec to capture.
 * @param label - Optional label for the snapshot.
 * @returns ConfigSnapshot with hash and data.
 */
export function captureSpec(spec: SurfaceSpec, label?: string): ConfigSnapshot {
  const data: Record<string, unknown> = Object.fromEntries(Object.entries(spec))
  const hash = computeHash(data)
  const snapshot: ConfigSnapshot = {
    hash,
    data,
    capturedAt: new Date().toISOString(),
  }
  if (label !== undefined) {
    snapshot.label = label
  }
  return snapshot
}

/**
 * Compare two configuration snapshots.
 *
 * @param before - The earlier snapshot.
 * @param after - The later snapshot.
 * @returns ConfigDiffResult describing the differences.
 */
export function compareSnapshots(before: ConfigSnapshot, after: ConfigSnapshot): ConfigDiffResult {
  const beforeKeys = new Set(flattenKeys(before.data))
  const afterKeys = new Set(flattenKeys(after.data))

  const added = [...afterKeys].filter(k => !beforeKeys.has(k))
  const removed = [...beforeKeys].filter(k => !afterKeys.has(k))

  const changed: string[] = []
  for (const key of beforeKeys) {
    if (afterKeys.has(key)) {
      const beforeVal = getNestedValue(before.data, key)
      const afterVal = getNestedValue(after.data, key)
      if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
        changed.push(key)
      }
    }
  }

  const identical = added.length === 0 && removed.length === 0 && changed.length === 0

  const parts: string[] = []
  if (added.length > 0) parts.push(`+${added.length} added`)
  if (removed.length > 0) parts.push(`-${removed.length} removed`)
  if (changed.length > 0) parts.push(`~${changed.length} changed`)

  return {
    identical,
    added,
    removed,
    changed,
    summary: identical ? 'identical' : parts.join(', '),
  }
}

/**
 * Compute a stable hash of an object.
 *
 * @param obj - Object to hash.
 * @returns SHA-256 hash string.
 */
function computeHash(obj: unknown): string {
  const json = JSON.stringify(obj, Object.keys(obj as Record<string, unknown>).sort())
  return createHash('sha256').update(json).digest('hex')
}

/**
 * Flatten an object into dot-delimited key paths.
 *
 * @param obj - Object to flatten.
 * @returns Array of dot-delimited key paths.
 */
function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = []
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key
    keys.push(path)
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...flattenKeys(value as Record<string, unknown>, path))
    }
  }
  return keys
}

/**
 * Get a nested value by dot-delimited path.
 *
 * @param obj - Object to search.
 * @param path - Dot-delimited key path.
 * @returns The value at the path, or undefined.
 */
function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.')
  let current: unknown = obj
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }
  return current
}
