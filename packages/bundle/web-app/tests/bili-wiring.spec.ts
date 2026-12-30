/** Web profile bili wiring (M-1019 S2, REQUEST_CHANGES fixes): bili-session
 *  mount; bili-native + retry owned by kept billion-context bundle; the bundle's
 *  compaction-off rows overridden so OFF sessions keep native compaction; the
 *  pinned billion-context build carries the fork per-session bypass. */

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { applyEntryPatches } from '@deepseek-ai/cordis-plugin-include'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'

const patchPath = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))
const patches = loadOverlayPatches('bili-wiring', patchPath)
const inserts = patches.flatMap(patch => patch.insert ?? [])

const loadPatches = (relative: string) =>
  loadOverlayPatches('bili-wiring', fileURLToPath(new URL(relative, import.meta.url)))

type PatchRow = { id?: string; config?: unknown; disabled?: unknown; inject?: unknown }

/** Flatten nested group rows (preset compaction groups) by entry id. */
function rowsById(rows: readonly PatchRow[]): Map<string, PatchRow> {
  const byId = new Map<string, PatchRow>()
  const visit = (row: PatchRow): void => {
    if (row.id !== undefined) byId.set(row.id, row)
    if (Array.isArray(row.config)) {
      for (const child of row.config as PatchRow[]) visit(child)
    }
  }
  for (const row of rows) visit(row)
  return byId
}

describe('web bundle bili wiring', () => {
  it('mounts bili-session (bili-native from the kept bundle), no gate mount of its own', () => {
    const ids = inserts.map(row => row.id)
    expect(ids).toContain('bili-session')
    expect(inserts.find(row => row.id === 'bili-session')?.name).toBe('@deepseek-ai/dsh-bili-session')
    // bili-native + MALFORMED_RESPONSE retry are owned by the kept billion-context
    // bundle layer (profiles/web keeps billion-context in dsh.profile.bundles and
    // points BILLION_CONTEXT_ATTACH at the shared server bili); not restated here.
    expect(ids).not.toContain('bili-native')
    expect(ids).not.toContain('bili-compaction-gate')
  })

  it('restates stock compaction auto instead of the bundle auto-off', () => {
    const text = readFileSync(patchPath, 'utf8')
    expect(text).not.toMatch(/^\s*auto:\s*false\s*$/m)
    expect(patches.find(patch => patch.id === 'compaction-basic')?.config).toMatchObject({ auto: true })
  })

  it('disables the bundle compaction gate and clears preset gate injects', () => {
    const biliPatches = loadPatches('../bili-compaction.patch.yml')
    expect(biliPatches.find(patch => patch.id === 'bili-compaction-gate')?.disabled).toBe(true)
    // The gate entry belongs to the external billion-context bundle; where that
    // bundle is not composed the row must apply to nothing without warning.
    expect(biliPatches.find(patch => patch.id === 'bili-compaction-gate')?.optional).toBe(true)
    for (const id of ['preset-standard', 'preset-ptc', 'preset-minimal', 'preset-cordis']) {
      expect(biliPatches.find(patch => patch.id === id)?.inject).toEqual([])
    }
  })

  it('pins billion-context to the shared daemon version with the fork bypass patch', () => {
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(manifest.dependencies['billion-context']).toBe('0.1.219')
    expect(manifest.dependencies['@deepseek-ai/dsh-bili-session']).toBeDefined()
    const workspace = readFileSync(fileURLToPath(new URL('../../../../pnpm-workspace.yaml', import.meta.url)), 'utf8')
    expect(workspace).toContain('billion-context@0.1.219: patches/billion-context@0.1.219.patch')
  })

  it('ships the per-session bypass in the installed billion-context build', () => {
    // The pnpm patch must land in the installed tarball: without bypassFor the
    // OFF lane still traverses the proxy. Both dist halves are required — the
    // intercept consults the hook and dsh-native arms it from biliContext.
    // The intercept chunk is content-hashed; locate it by the patched symbol.
    const chunksDir = fileURLToPath(new URL('../node_modules/billion-context/dist/chunks/', import.meta.url))
    const chunkName = readdirSync(chunksDir).find(name =>
      name.endsWith('.js') && readFileSync(fileURLToPath(new URL(`../node_modules/billion-context/dist/chunks/${name}`, import.meta.url)), 'utf8').includes('state.bypassFor'))
    expect(chunkName, 'expected a billion-context chunk containing the patched state.bypassFor hook').toBeTruthy()
    const native = readFileSync(fileURLToPath(new URL('../node_modules/billion-context/dist/agent/dsh-native.js', import.meta.url)), 'utf8')
    expect(native).toContain('state.bypassFor=()=>sessionBiliBypassed(ctx)')
    expect(native).toContain('biliContextService')
  })

  it('composed tree (bundle layer applied): gate off, OFF compaction and /compact survive', () => {
    // Real layer order for this wiring: base, then the kept billion-context
    // bundle layer, then this web-app bundle layer (main patch + presets).
    const warnings: string[] = []
    const warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
    const composed = applyEntryPatches([], [
      ...loadPatches('../../../bundle/base/cordis.patch.yml'),
      ...loadOverlayPatches('bili-wiring', fileURLToPath(new URL('../node_modules/billion-context/dsh.bundle.patch.yml', import.meta.url))),
      ...loadPatches('../presets/standard.patch.yml'),
      ...loadPatches('../presets/ptc.patch.yml'),
      ...loadPatches('../presets/minimal.patch.yml'),
      ...loadPatches('../presets/cordis.patch.yml'),
      ...patches,
      ...loadPatches('../bili-compaction.patch.yml'),
    ], warn).data
    const byId = rowsById(composed)

    // bili-native + bili-session both composed; the gate entry mounted by the
    // bundle layer is disabled by the web layer, so its load-time transform
    // cannot disable preset compaction rows process-wide.
    expect(byId.get('bili-native')).toBeDefined()
    expect(byId.get('bili-session')).toBeDefined()
    expect(byId.get('bili-compaction-gate')?.disabled).toBe(true)

    // Presets are not gated on the (disabled) gate service.
    for (const id of ['preset-standard', 'preset-ptc', 'preset-minimal', 'preset-cordis']) {
      const inject = byId.get(id)?.inject
      expect(Array.isArray(inject) ? inject : []).not.toContain('biliBasicCompactionPolicy')
    }

    // Host-plane compaction config is stock auto (the bundle's auto:false is
    // overridden); the preset-nested rows that actually run in web keep
    // compaction-basic and command-compact enabled for OFF sessions.
    expect(byId.get('compaction-basic')?.config).toMatchObject({ auto: true })
    const preset = byId.get('preset-standard')
    const presetRows = rowsById([preset!])
    expect(presetRows.get('compaction-basic')?.disabled).not.toBe(true)
    expect(presetRows.get('command-compact')?.disabled).not.toBe(true)
    expect(warnings.filter(warning => /bili-compaction-gate|bili-session/.test(warning))).toEqual([])
  })
})
