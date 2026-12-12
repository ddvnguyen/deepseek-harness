/**
 * Config dump-diff guard for detecting configuration drift.
 *
 * Captures and compares agent configuration snapshots to detect
 * unintended changes between evaluation runs.
 */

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
 * Capture a configuration snapshot from a SurfaceSpec.
 *
 * @param spec - The SurfaceSpec to capture.
 * @param label - Optional label for the snapshot.
 * @returns ConfigSnapshot with hash and data.
 */
export function captureSpec(spec: SurfaceSpec, label?: string): ConfigSnapshot {
  const data = spec as unknown as Record<string, unknown>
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
