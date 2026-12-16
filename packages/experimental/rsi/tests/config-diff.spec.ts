import { describe, it, expect } from 'vitest'
import {
  captureSpec,
  compareSnapshots,
  parseDumpedRows,
  diffDumpedConfigs,
  guardOverlayWholeRowReplacement,
  type DumpRunner,
} from '../src/config-diff.js'
import type { SurfaceSpec } from '../src/types.js'

function specWith(surfaces: SurfaceSpec['surfaces']): SurfaceSpec {
  return { name: 'test-agent', version: '1.0.0', surfaces, limits: {} }
}

describe('config-diff', () => {
  it('captures a spec snapshot', () => {
    const spec = specWith({ dsh_system_prompt: { personaPrefix: 'hi' } })

    const snapshot = captureSpec(spec, 'test-label')
    expect(snapshot.hash).toBeDefined()
    expect(snapshot.data).toEqual(spec)
    expect(snapshot.capturedAt).toBeDefined()
    expect(snapshot.label).toBe('test-label')
  })

  it('compares identical snapshots', () => {
    const before = captureSpec(specWith({ dsh_guard: { repeatToolReminder: { thresholds: [3] } } }))
    const after = captureSpec(specWith({ dsh_guard: { repeatToolReminder: { thresholds: [3] } } }))

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(true)
    expect(diff.summary).toBe('identical')
    expect(diff.added).toHaveLength(0)
    expect(diff.removed).toHaveLength(0)
    expect(diff.changed).toHaveLength(0)
  })

  it('detects added keys', () => {
    const before = captureSpec(specWith({ dsh_system_prompt: { personaPrefix: 'hi' } }))
    const after = captureSpec(specWith({
      dsh_system_prompt: { personaPrefix: 'hi' },
      dsh_guard: { repeatToolReminder: { thresholds: [3, 5] } },
    }))

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.added).toContain('surfaces.dsh_guard')
    expect(diff.summary).toContain('added')
  })

  it('detects removed keys', () => {
    const before = captureSpec(specWith({
      dsh_system_prompt: { personaPrefix: 'hi' },
      dsh_compaction: { toolResultPruner: { thresholdChars: 100 } },
    }))
    const after = captureSpec(specWith({ dsh_system_prompt: { personaPrefix: 'hi' } }))

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.removed).toContain('surfaces.dsh_compaction')
    expect(diff.summary).toContain('removed')
  })

  it('detects changed values', () => {
    const before = captureSpec(specWith({ dsh_instructions: { maxBytes: 100 } }))
    const after = captureSpec(specWith({ dsh_instructions: { maxBytes: 200 } }))

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.changed).toContain('surfaces.dsh_instructions.maxBytes')
    expect(diff.summary).toContain('changed')
  })
})

const INCUMBENT_DUMP = `# == base cordis.patch.yml
- id: system-prompt
  name: '@deepseek-ai/dsh-system-prompt'
  config:
    personaPrefix: ''
- id: repeat-tool-reminder
  name: '@deepseek-ai/dsh-repeat-tool-reminder'
  config:
    thresholds: [3, 5, 8]
    argumentsPreviewChars: 500
- id: skill
  name: '@deepseek-ai/dsh-skill'
`

const CANDIDATE_DROP_DUMP = `# == base cordis.patch.yml + overlay
- id: system-prompt
  name: '@deepseek-ai/dsh-system-prompt'
  config:
    personaPrefix: ''
- id: repeat-tool-reminder
  name: '@deepseek-ai/dsh-repeat-tool-reminder'
  config:
    thresholds: [3, 5]
- id: skill
  name: '@deepseek-ai/dsh-skill'
`

describe('parseDumpedRows', () => {
  it('parses row ids from a dump', () => {
    const rows = parseDumpedRows(INCUMBENT_DUMP)
    expect(rows.map(r => r.id)).toEqual(['system-prompt', 'repeat-tool-reminder', 'skill'])
  })

  it('returns an empty list for an empty dump', () => {
    expect(parseDumpedRows('')).toEqual([])
  })
})

describe('diffDumpedConfigs', () => {
  it('reports identical dumps', () => {
    const diff = diffDumpedConfigs(INCUMBENT_DUMP, INCUMBENT_DUMP)
    expect(diff.identical).toBe(true)
    expect(diff.summary).toBe('identical')
  })

  it('reports whole-row replacements that drop keys', () => {
    const diff = diffDumpedConfigs(INCUMBENT_DUMP, CANDIDATE_DROP_DUMP)
    expect(diff.identical).toBe(false)
    expect(diff.droppedKeys).toHaveLength(1)
    expect(diff.droppedKeys[0]!.row).toBe('repeat-tool-reminder')
    expect(diff.droppedKeys[0]!.keys).toContain('argumentsPreviewChars')
    expect(diff.summary).toContain('drops keys')
  })

  it('reports added and removed rows', () => {
    const after = `${INCUMBENT_DUMP}- id: extra-row
  name: '@deepseek-ai/dsh-extra'
`
    const beforeWithoutSkill = INCUMBENT_DUMP.split('- id: skill')[0]
    const diff = diffDumpedConfigs(beforeWithoutSkill!, after)
    expect(diff.addedRows).toContain('extra-row')
    expect(diff.removedRows).toHaveLength(0)
  })

  it('reports changed rows without dropped keys', () => {
    const after = INCUMBENT_DUMP.replace("personaPrefix: ''", "personaPrefix: 'hi'")
    const diff = diffDumpedConfigs(INCUMBENT_DUMP, after)
    expect(diff.identical).toBe(false)
    expect(diff.droppedKeys).toHaveLength(0)
    expect(diff.changedRows).toContain('system-prompt')
  })
})

describe('guardOverlayWholeRowReplacement', () => {
  it('composes with and without the overlay through the runner', () => {
    const calls: string[][] = []
    const runner: DumpRunner = (args) => {
      calls.push(args)
      return args.includes('overlay.yml') ? CANDIDATE_DROP_DUMP : INCUMBENT_DUMP
    }
    const diff = guardOverlayWholeRowReplacement('headless', 'overlay.yml', runner)
    expect(diff.identical).toBe(false)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual(['--profile', 'headless', '--dump-config'])
    expect(calls[1]).toEqual(['--profile', 'headless', '--dump-config', '--patch', 'overlay.yml'])
    expect(diff.droppedKeys[0]!.row).toBe('repeat-tool-reminder')
  })
})
