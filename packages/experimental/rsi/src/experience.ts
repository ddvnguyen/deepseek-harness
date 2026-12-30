/**
 * Harness² Experience Library for RRSI Stage 2B.
 *
 * Writes EXPERIENCE.md entries (cue + lesson + evidence) with full snapshot trees,
 * supports forget/retain and rebuild-index.
 */

import { writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export interface ExperienceEntry {
  id: string
  domain: string
  type: 'win' | 'failure'
  source_ref: string
  cue: string
  lesson: string
  evidence: string
  outcome_metrics?: Record<string, unknown>
}

export function hasExperience(entry: ExperienceEntry): boolean {
  return (
    entry.cue.trim().length > 0 &&
    entry.lesson.trim().length > 0 &&
    entry.evidence.trim().length > 0
  )
}

export function writeExperience(
  baseDir: string,
  entry: ExperienceEntry,
  snapshot?: Record<string, string>,
): string {
  if (!hasExperience(entry)) {
    throw /* plain-error: offline evaluation input validation. */ new Error('Experience entry requires non-empty cue, lesson, and evidence')
  }
  const entryDir = join(baseDir, entry.domain, 'entries', entry.id)
  mkdirSync(entryDir, { recursive: true })

  const harnessDir = join(entryDir, 'harness')
  if (snapshot) {
    mkdirSync(harnessDir, { recursive: true })
    for (const [path, content] of Object.entries(snapshot)) {
      const fullPath = join(harnessDir, path)
      const dir = fullPath.split('/').slice(0, -1).join('/')
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      writeFileSync(fullPath, content, 'utf-8')
    }
  }

  const md = `---
type: ${entry.type}
source_ref: ${entry.source_ref}
domain: ${entry.domain}
---

# ${entry.id}

## Cue
${entry.cue}

## Lesson
${entry.lesson}

## Evidence
${entry.evidence}

## Outcome Metrics
${JSON.stringify(entry.outcome_metrics ?? {}, null, 2)}
`
  const mdPath = join(entryDir, 'EXPERIENCE.md')
  writeFileSync(mdPath, md, 'utf-8')
  return mdPath
}

export function rebuildIndex(baseDir: string, domain: string): string {
  const domainDir = join(baseDir, domain)
  const entriesDir = join(domainDir, 'entries')
  const indexPath = join(domainDir, 'INDEX.md')
  mkdirSync(domainDir, { recursive: true })

  let entries: string[] = []
  if (existsSync(entriesDir)) {
    entries = readdirSync(entriesDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
  }

  const lines = [`# ${domain} Experience Index`, '', `Total entries: ${entries.length}`, '']
  for (const e of entries) {
    lines.push(`- [${e}](entries/${e}/EXPERIENCE.md)`)
  }
  const content = lines.join('\n') + '\n'
  writeFileSync(indexPath, content, 'utf-8')
  return indexPath
}
