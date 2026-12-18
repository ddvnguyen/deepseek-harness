/** Web profile bili wiring (M-1019 S2 slice 5): only `bili-native` + `bili-session` mount. */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'

const patchPath = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const patches = loadOverlayPatches('bili-wiring', patchPath)
const inserts = patches.flatMap(patch => patch.insert ?? [])

describe('web bundle bili wiring', () => {
  it('mounts bili-session ahead of bili-native, with no compaction gate', () => {
    const ids = inserts.map(row => row.id)
    expect(ids).toContain('bili-session')
    expect(ids).toContain('bili-native')
    expect(inserts.find(row => row.id === 'bili-session')?.name).toBe('@deepseek-ai/dsh-bili-session')
    expect(inserts.find(row => row.id === 'bili-native')?.name).toBe('billion-context')
    expect(ids.indexOf('bili-session')).toBeLessThan(ids.indexOf('bili-native'))
    expect(ids).not.toContain('bili-compaction-gate')
  })

  it('keeps native compaction enabled process-wide', () => {
    // The stock billion-context bundle layer turns compaction-basic auto off
    // process-wide; this profile must not restate it. (The host-plane
    // `compaction-basic`/`command-compact` rows below are disabled because the
    // running instances live inside the agent presets — unrelated to bili.)
    const text = readFileSync(patchPath, 'utf8')
    expect(text).not.toMatch(/auto:\s*false/)
    expect(patches.find(patch => patch.id === 'compaction-basic')?.config).toBeUndefined()
  })

  it('restates the MALFORMED_RESPONSE retry policy on both llm-deepseek rows', () => {
    for (const id of ['llm-deepseek', 'llm-deepseek-account']) {
      const row = patches.find(patch => patch.id === id)
      expect(row?.config).toEqual({
        retryPolicy: {
          mode: 'normal',
          retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'MALFORMED_RESPONSE'],
        },
      })
    }
  })

  it('pins billion-context to the shared daemon version', () => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(manifest.dependencies['billion-context']).toBe('0.1.219')
    expect(manifest.dependencies['@deepseek-ai/dsh-bili-session']).toBeDefined()
  })
})
