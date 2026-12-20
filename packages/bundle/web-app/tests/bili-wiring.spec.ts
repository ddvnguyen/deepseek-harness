/** Web profile bili wiring (M-1019 S2): bili-session mount; bili-native + retry owned by kept billion-context bundle. */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'

const patchPath = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const patches = loadOverlayPatches('bili-wiring', patchPath)
const inserts = patches.flatMap(patch => patch.insert ?? [])

describe('web bundle bili wiring', () => {
  it('mounts bili-session (bili-native provided by the kept billion-context bundle), no compaction gate', () => {
    const ids = inserts.map(row => row.id)
    expect(ids).toContain('bili-session')
    expect(inserts.find(row => row.id === 'bili-session')?.name).toBe('@deepseek-ai/dsh-bili-session')
    // bili-native + MALFORMED_RESPONSE retry are owned by the kept billion-context
    // bundle layer (profiles/web keeps billion-context in dsh.profile.bundles and
    // points BILLION_CONTEXT_ATTACH at the shared server bili); not restated here.
    expect(ids).not.toContain('bili-native')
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

  it('pins billion-context to the shared daemon version', () => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(manifest.dependencies['billion-context']).toBe('0.1.219')
    expect(manifest.dependencies['@deepseek-ai/dsh-bili-session']).toBeDefined()
  })
})
