import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseBenchmarkSuite, validateReplayTask } from '../src/surface-spec.js'

const suiteUrl = new URL('../../../../benchmarks/mmx-replay/benchmark-suite.json', import.meta.url)
const suiteText = readFileSync(suiteUrl, 'utf-8')
const rawSuite = JSON.parse(suiteText) as Record<string, unknown>
const suite = parseBenchmarkSuite(suiteText)
if (!suite.valid || !suite.value) {
  throw new Error(`Benchmark suite invalid: ${suite.errors.join(', ')}`)
}
const tasks = [...suite.value.tasks, ...suite.value.heldOut]

/** Keys permitted in committed replay JSON; generator scaffolding is not among them. */
const ALLOWED_TASK_KEYS = new Set(['id', 'name', 'kind', 'complexity_tier', 'source', 'prompt', 'setup', 'grader', 'metrics'])
const ALLOWED_SUITE_KEYS = new Set(['id', 'name', 'description', 'version', 'tasks', 'held_out'])

/**
 * Compute the git blob id of exact file text without spawning git.
 *
 * @param content - File content.
 * @returns Git SHA-1 object id.
 */
function blobSha(content: string): string {
  const header = `blob ${Buffer.byteLength(content)}\0`
  return createHash('sha1').update(header).update(content).digest('hex')
}

/**
 * Compute SHA-256 of exact file text.
 *
 * @param content - File content.
 * @returns Hex digest.
 */
function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

describe('curated replay suite source pins', () => {
  it('has 10 dev and 5 held-out tasks with disjoint ids', () => {
    expect(suite.value!.tasks).toHaveLength(10)
    expect(suite.value!.heldOut).toHaveLength(5)
    const ids = tasks.map(task => task.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('pins tasks to all three source repositories and both trigger categories', () => {
    const repos = new Set(tasks.map(task => task.source?.repo))
    expect([...repos].sort()).toEqual(['deepseek-harness', 'moct', 'multica-x'])
    const kinds = new Set(tasks.map(task => task.kind))
    expect(kinds.has('tool-loop')).toBe(true)
    expect(kinds.has('compaction-pressure')).toBe(true)
    expect(kinds.has('multi-step')).toBe(true)
  })

  it('commits no generator scaffolding, duplicate files or hidden answer keys', () => {
    expect(Object.keys(rawSuite).every(key => ALLOWED_SUITE_KEYS.has(key))).toBe(true)
    for (const [folder, set] of [
      ['dev-tasks', suite.value!.tasks],
      ['held-out-tasks', suite.value!.heldOut],
    ] as const) {
      for (const task of set) {
        const url = new URL(`../../../../benchmarks/mmx-replay/${folder}/${task.id}.json`, import.meta.url)
        const raw = JSON.parse(readFileSync(url, 'utf-8')) as Record<string, unknown>
        expect(Object.keys(raw).every(key => ALLOWED_TASK_KEYS.has(key)), `${task.id} has scaffolding keys`).toBe(true)
        const setup = raw.setup as { files?: Record<string, string> }
        expect(Object.keys(setup.files ?? {}).some(name => /^verify.*\.py$/.test(name)),
          `${task.id} ships an answer-key checker in setup.files`).toBe(false)
        expect(task.grader.command, `${task.id} grader reads a setup-file checker`).not.toMatch(/verify[-_a-z]*\.py/)
      }
    }
    // Grader checks for compaction tasks must live only in grader.command.
    for (const task of tasks.filter(task => task.kind === 'compaction-pressure')) {
      expect(task.grader.command).toContain('python3 -')
      expect(task.grader.command).toContain('answer.txt')
    }
  })

  it('keeps held-out commits and pinned paths disjoint from dev tasks', () => {
    const devPairs = new Set(suite.value!.tasks.map(task => `${task.source?.repo}:${task.source?.commit}`))
    const heldPairs = suite.value!.heldOut.map(task => `${task.source?.repo}:${task.source?.commit}`)
    expect(heldPairs.filter(pair => devPairs.has(pair))).toEqual([])
    const devPaths = new Set(suite.value!.tasks.map(
      task => `${task.source?.repo}:${task.source?.commit}:${task.source?.path}`,
    ))
    const heldPaths = suite.value!.heldOut.map(
      task => `${task.source?.repo}:${task.source?.commit}:${task.source?.path}`,
    )
    expect(heldPaths.filter(path => devPaths.has(path))).toEqual([])
  })

  it('rejects toy tasks: every prompt names a pinned repo path or source commit', () => {
    for (const task of tasks) {
      const source = task.source
      expect(source, `${task.id} has no pinned source`).toBeDefined()
      expect(source!.path.length).toBeGreaterThan(0)
      expect(task.prompt.includes(source!.path)
        || /commit|pinned|byte-exact/.test(task.prompt)).toBe(true)
      expect(task.prompt).not.toMatch(/Compute 2 \+ 2|sum of the squares of the integers/)
      expect(task.grader.command).not.toMatch(/curl|wget|npm install|pnpm install|pip install|apt-get/)
    }
  })

  it.each(tasks)('$id: embedded content matches its pinned blob or excerpt hash', (task) => {
    const source = task.source!
    const files = Object.values(task.setup.files ?? {})
    if (source.excerpt) {
      expect(files.some(content => sha256(content) === source.excerpt!.sha256)).toBe(true)
      expect(source.excerpt.lines[1]).toBeGreaterThanOrEqual(source.excerpt.lines[0])
    } else {
      const pinned = task.setup.files?.[source.path]
      expect(pinned, `${task.id} missing setup file ${source.path}`).toBeDefined()
      expect(blobSha(pinned!)).toBe(source.blobSha)
    }
    if (source.test) {
      const testFile = task.setup.files?.[source.test.path]
      expect(testFile, `${task.id} missing test file ${source.test.path}`).toBeDefined()
      expect(blobSha(testFile!)).toBe(source.test.blobSha)
    }
    for (const path of source.paths ?? []) {
      expect(task.setup.files?.[path], `${task.id} missing pinned path ${path}`).toBeDefined()
    }
  })

  it('keeps per-task JSON copies in sync with the suite', () => {
    for (const [folder, set] of [
      ['dev-tasks', suite.value!.tasks],
      ['held-out-tasks', suite.value!.heldOut],
    ] as const) {
      for (const task of set) {
        const url = new URL(`../../../../benchmarks/mmx-replay/${folder}/${task.id}.json`, import.meta.url)
        const parsed: unknown = JSON.parse(readFileSync(url, 'utf-8'))
        const result = validateReplayTask(parsed)
        expect(result.valid, `${task.id}: ${result.errors.join(', ')}`).toBe(true)
        expect(result.value).toEqual(task)
      }
    }
  })
})
