import { describe, it, expect } from 'vitest'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildIsolatedEnv,
  buildOverlayEntries,
  renderOverlayYaml,
  generateOverlay,
  encodeSegmentForEval,
  projectKeyForEval,
  resolveSessionPath,
  extractSessionId,
  buildDshArgs,
  runGrader,
  RSI_DEFAULT_TMP_ROOT,
  RSI_PERMISSION_MODE,
} from '../src/evaluator.js'
import type { SurfaceSpec } from '../src/types.js'

const TEST_ROOT = process.env.RSI_TEST_TMP_ROOT ?? '/mnt/workspace/tmp/rsi-tests'

function fullSpec(): SurfaceSpec {
  return {
    name: 'eval-candidate',
    version: '1.0.0',
    surfaces: {
      dsh_system_prompt: { personaPrefix: 'Be concise.' },
      dsh_instructions: { maxBytes: 32768 },
      dsh_guard: { repeatToolReminder: { thresholds: [3, 5], argumentsPreviewChars: 200 } },
      dsh_compaction: { toolResultPruner: { thresholdChars: 4096, headChars: 2048, tailChars: 512 } },
      dsh_tools_mode: { executor: 'ptc', maxParallelSubCalls: 4 },
      skill: [{ name: 'review', path: 'skills/review/SKILL.md' }],
    },
    model: { provider: 'deepseek-official', model: 'deepseek-flash' },
    limits: { maxDurationMs: 60000 },
  }
}

describe('overlay generation', () => {
  it('emits a top-level patch array, not a { patches, inserts } envelope', () => {
    const yaml = renderOverlayYaml(buildOverlayEntries(fullSpec()))
    expect(yaml).not.toContain('patches:')
    expect(yaml).not.toContain('inserts:')
    const rowStarts = yaml.split('\n').filter(line => line.startsWith('- id: '))
    expect(rowStarts.length).toBeGreaterThan(0)
    expect(yaml.endsWith('\n')).toBe(true)
  })

  it('maps each surface to its loader row', () => {
    const entries = buildOverlayEntries(fullSpec())
    const byId = new Map(entries.map(e => [e.id, e.body]))
    expect(byId.get('system-prompt')).toEqual({ config: { personaPrefix: 'Be concise.' } })
    expect(byId.get('agent-instructions')).toEqual({ config: { maxBytes: 32768 } })
    expect(byId.get('repeat-tool-reminder')).toEqual({
      config: { thresholds: [3, 5], argumentsPreviewChars: 200 },
    })
    expect(byId.get('tool-result-pruner')).toEqual({
      config: { thresholdChars: 4096, headChars: 2048, tailChars: 512 },
    })
    expect(byId.get('skill-filesystem')).toEqual({
      config: { customSkillDirs: ['skills/review/SKILL.md'], includeDefaultRoots: false },
    })
    expect(byId.get('agent-default-model')).toEqual({
      config: { provider: 'deepseek-official', model: 'deepseek-flash' },
    })
  })

  it('emits a custom llm-pi-ai route for a local provider pin', () => {
    const spec: SurfaceSpec = {
      name: 'local', version: '1.0.0',
      surfaces: { dsh_system_prompt: { personaPrefix: 'hi' } },
      limits: {},
    }
    const pin = {
      provider: 'basalt',
      model: 'qwen4-35b-a3b',
      reasoningEffort: 'low',
      api: 'openai-completions',
      apiKeyEnv: 'BASALT_API_KEY',
      baseURL: 'http://127.0.0.1:8085/v1',
      models: [{
        id: 'qwen4-35b-a3b',
        name: 'Qwen4',
        input: ['text', 'image'],
        contextWindow: 122880,
        maxTokens: 16384,
        reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
      }],
    }
    const entries = buildOverlayEntries(spec, pin)
    const ids = entries.map(e => e.id)
    expect(ids.indexOf('llm-pi-ai')).toBeLessThan(ids.indexOf('agent-default-model'))
    expect(entries.find(e => e.id === 'llm-pi-ai')?.body).toEqual({
      config: {
        providers: {
          basalt: {
            api: 'openai-completions',
            apiKeyEnv: 'BASALT_API_KEY',
            baseURL: 'http://127.0.0.1:8085/v1',
            models: [{
              id: 'qwen4-35b-a3b',
              name: 'Qwen4',
              input: ['text', 'image'],
              contextWindow: 122880,
              maxTokens: 16384,
              reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
            }],
          },
        },
      },
    })
    expect(entries.find(e => e.id === 'agent-default-model')?.body).toEqual({
      config: { provider: 'basalt', model: 'qwen4-35b-a3b', reasoningEffort: 'low' },
    })
    const yaml = renderOverlayYaml(entries)
    expect(yaml).toContain('      basalt:')
    expect(yaml).toContain('          - id: "qwen4-35b-a3b"')
    expect(yaml).toContain('            reasoningEfforts:')
    expect(yaml).toContain('              off: "none"')
  })

  it('emits baseURL and apiKeyEnv on the llm-deepseek row for deepseek-official', () => {
    const entries = buildOverlayEntries(fullSpec(), {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      baseURL: 'http://127.0.0.1:9000/anthropic',
      apiKeyEnv: 'CUSTOM_DEEPSEEK_KEY',
    })
    const route = entries.find(e => e.id === 'llm-deepseek')
    expect(route?.body).toEqual({
      config: { baseURL: 'http://127.0.0.1:9000/anthropic', apiKeyEnv: 'CUSTOM_DEEPSEEK_KEY' },
    })
    expect(entries.find(e => e.id === 'llm-pi-ai')).toBeUndefined()
  })

  it('disables the native executor when PTC is selected', () => {
    const byId = new Map(buildOverlayEntries(fullSpec()).map(e => [e.id, e.body]))
    expect(byId.get('tool-executor-native')).toEqual({ disabled: true })
    expect(byId.get('tool-executor-ptc')).toEqual({ config: { maxParallelSubCalls: 4 } })
  })

  it('emits no rows for absent surfaces', () => {
    const entries = buildOverlayEntries({
      name: 'minimal', version: '1.0.0',
      surfaces: { dsh_system_prompt: { personaPrefix: 'hi' } },
      limits: {},
    })
    expect(entries.map(e => e.id)).toEqual(['system-prompt'])
  })

  it('writes the overlay file', () => {
    const dir = join(TEST_ROOT, 'overlay')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'candidate.patch.yml')
    generateOverlay(fullSpec(), path)
    expect(existsSync(path)).toBe(true)
  })
})

describe('isolated environment', () => {
  it('sets the eval permission grant and isolation roots', () => {
    const env = buildIsolatedEnv('/scratch/dsh-home', '/scratch/dsh-agents')
    expect(env.DSH_HOME).toBe('/scratch/dsh-home')
    expect(env.DSH_AGENTS_HOME).toBe('/scratch/dsh-agents')
    expect(env.DSH_PERMISSION_MODE).toBe(RSI_PERMISSION_MODE)
    expect(RSI_PERMISSION_MODE).toBe('danger-full-access')
    expect(RSI_DEFAULT_TMP_ROOT).toBe('/mnt/workspace/tmp/rsi-eval')
  })

  it('passes launch-time credentials through', () => {
    const saved = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'test-key'
    try {
      const env = buildIsolatedEnv('/h', '/a')
      expect(env.DEEPSEEK_API_KEY).toBe('test-key')
    } finally {
      if (saved === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = saved
    }
  })

  it('loads route credentials from a dotenv file and forwards apiKeyEnv', () => {
    const dir = join(TEST_ROOT, 'env-file')
    mkdirSync(dir, { recursive: true })
    const envPath = join(dir, '.env')
    writeFileSync(envPath, 'BASALT_API_KEY=local-test-key\n# comment\n', 'utf-8')
    const saved = process.env.BASALT_API_KEY
    delete process.env.BASALT_API_KEY
    try {
      const env = buildIsolatedEnv('/h', '/a', {
        credentialEnvs: ['BASALT_API_KEY'],
        envFile: envPath,
      })
      expect(env.BASALT_API_KEY).toBe('local-test-key')
    } finally {
      if (saved === undefined) delete process.env.BASALT_API_KEY
      else process.env.BASALT_API_KEY = saved
    }
  })
})

describe('grader', () => {
  it('passes when the grader exits 0', () => {
    const verdict = runGrader(
      { id: 't', name: 't', setup: {}, prompt: 'p', grader: { type: 'command', command: 'echo ok' }, metrics: [] },
      TEST_ROOT,
    )
    expect(verdict.passed).toBe(true)
    expect(verdict.exitCode).toBe(0)
    expect(verdict.output).toContain('ok')
  })

  it('fails when the grader exits non-zero', () => {
    const verdict = runGrader(
      { id: 't', name: 't', setup: {}, prompt: 'p', grader: { type: 'command', command: 'exit 3' }, metrics: [] },
      TEST_ROOT,
    )
    expect(verdict.passed).toBe(false)
    expect(verdict.exitCode).toBe(3)
  })

  it('honours a non-zero expectExitCode', () => {
    const verdict = runGrader(
      {
        id: 't', name: 't', setup: {}, prompt: 'p',
        grader: { type: 'command', command: 'exit 3', expectExitCode: 3 }, metrics: [],
      },
      TEST_ROOT,
    )
    expect(verdict.passed).toBe(true)
  })

  it('requires the expectOutput substring', () => {
    const verdict = runGrader(
      {
        id: 't', name: 't', setup: {}, prompt: 'p',
        grader: { type: 'command', command: 'echo hello', expectOutput: 'goodbye' }, metrics: [],
      },
      TEST_ROOT,
    )
    expect(verdict.passed).toBe(false)
  })
})

describe('dsh invocation', () => {
  it('builds headless JSON args with the overlay', () => {
    expect(buildDshArgs('/w/.rsi-overlay.patch.yml', 'do it')).toEqual([
      '--profile', 'headless', '--patch', '/w/.rsi-overlay.patch.yml', '--json', 'do it',
    ])
  })

  it('extracts the session id from NDJSON', () => {
    const stdout = [
      JSON.stringify({ type: 'session', sessionId: 'abc123', cwd: '/w' }),
      JSON.stringify({ type: 'status', phase: 'step_end', turn: 0, step: 0 }),
    ].join('\n')
    expect(extractSessionId(stdout)).toBe('abc123')
  })

  it('returns unknown when no session event is present', () => {
    expect(extractSessionId('not json\n')).toBe('unknown')
  })
})

describe('session path resolution', () => {
  it('builds project keys like the session backend', () => {
    // Golden vectors mirroring projectKey/encodeSegment in
    // packages/session/session-persistence-jsonl/src/format.ts: separators
    // become '-', unsafe units become ~XXXX, slugs cap at 251 code units.
    expect(projectKeyForEval('/mnt/workspace/tmp/w')).toBe('--mnt-workspace-tmp-w--')
    expect(projectKeyForEval('C:\\Users\\dev\\work')).toBe('--C-Users-dev-work--')
    expect(encodeSegmentForEval('sess:ion/id')).toBe('sess~003Aion~002Fid')
    expect(encodeSegmentForEval('..')).toBe('~002E~002E')
    expect(encodeSegmentForEval('plain_.-9')).toBe('plain_.-9')
  })

  it('resolves an existing session log under <dshHome>/sessions', () => {
    const dshHome = join(TEST_ROOT, 'dsh-home-path')
    const cwd = join(TEST_ROOT, 'worktree-path')
    const sessionDir = join(dshHome, 'sessions', projectKeyForEval(cwd), encodeSegmentForEval('sess-1'))
    mkdirSync(sessionDir, { recursive: true })
    const logPath = join(sessionDir, 'session.v4.jsonl.zstd')
    writeFileSync(logPath, 'compressed-placeholder', 'utf-8')

    expect(resolveSessionPath(dshHome, cwd, 'sess-1')).toBe(logPath)
  })

  it('falls back to the newest-generation guess for unknown sessions', () => {
    const resolved = resolveSessionPath(join(TEST_ROOT, 'missing-home'), join(TEST_ROOT, 'w'), 'nope')
    expect(resolved).toContain(join('sessions', projectKeyForEval(join(TEST_ROOT, 'w'))))
    expect(resolved.endsWith('session.v9.jsonl.zstd')).toBe(true)
  })
})
