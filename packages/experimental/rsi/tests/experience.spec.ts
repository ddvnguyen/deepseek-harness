import { describe, it, expect } from 'vitest'
import { writeExperience, rebuildIndex, hasExperience, type ExperienceEntry } from '../src/experience.js'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('experience', () => {
  it('hasExperience requires cue/lesson/evidence', () => {
    const entry: ExperienceEntry = { id: 'e1', domain: 'dsh-body', type: 'win', source_ref: 'x', cue: '', lesson: 'l', evidence: 'e' }
    expect(hasExperience(entry)).toBe(false)
    entry.cue = 'c'
    expect(hasExperience(entry)).toBe(true)
  })

  it('writes EXPERIENCE.md', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsi-'))
    const entry: ExperienceEntry = { id: 'e1', domain: 'dsh-body', type: 'win', source_ref: 'x', cue: 'c', lesson: 'l', evidence: 'e' }
    const mdPath = writeExperience(dir, entry, { 'snap.txt': 'data' })
    expect(existsSync(mdPath)).toBe(true)
    expect(readFileSync(mdPath, 'utf-8')).toContain('## Cue')
    expect(existsSync(join(dir, 'dsh-body', 'entries', 'e1', 'harness', 'snap.txt'))).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })

  it('rebuilds index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rsi-'))
    const entry: ExperienceEntry = { id: 'e1', domain: 'dsh-body', type: 'win', source_ref: 'x', cue: 'c', lesson: 'l', evidence: 'e' }
    writeExperience(dir, entry)
    const idx = rebuildIndex(dir, 'dsh-body')
    expect(existsSync(idx)).toBe(true)
    expect(readFileSync(idx, 'utf-8')).toContain('e1')
    rmSync(dir, { recursive: true, force: true })
  })
})
