import { describe, it, expect } from 'vitest'
import { validateSurfaceSpec, validateReplayTask, validateBenchmarkSuite, parseSurfaceSpec, parseBenchmarkSuite } from '../src/surface-spec.js'

function validSpec(): Record<string, unknown> {
  return {
    name: 'test-agent',
    version: '1.0.0',
    surfaces: {
      dsh_system_prompt: { personaPrefix: 'You are a test agent.' },
    },
    limits: {},
  }
}

describe('validateSurfaceSpec', () => {
  it('accepts all six K surfaces', () => {
    const spec = {
      name: 'full',
      version: '1.0.0',
      surfaces: {
        dsh_instructions: { maxBytes: 65536 },
        dsh_system_prompt: { personaPrefix: 'Be helpful.' },
        dsh_guard: { repeatToolReminder: { thresholds: [3, 5, 8], argumentsPreviewChars: 500 } },
        dsh_compaction: { toolResultPruner: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 } },
        dsh_tools_mode: { executor: 'ptc', maxParallelSubCalls: 10 },
        skill: [{ name: 'review', path: 'skills/review/SKILL.md' }],
      },
      limits: { maxTokens: 1000, maxSteps: 10 },
    }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
    expect(result.value?.surfaces.dsh_guard?.repeatToolReminder?.thresholds).toEqual([3, 5, 8])
  })

  it('rejects missing name', () => {
    const spec = { ...validSpec(), name: undefined }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('name: required non-empty string')
  })

  it('rejects missing version', () => {
    const spec = { ...validSpec(), version: ' ' }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('version: required non-empty string')
  })

  it('rejects missing surfaces', () => {
    const { surfaces: _omitted, ...rest } = validSpec()
    const result = validateSurfaceSpec(rest)
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.startsWith('surfaces: required object'))).toBe(true)
  })

  it('rejects empty surfaces', () => {
    const result = validateSurfaceSpec({ name: 't', version: '1', surfaces: {}, limits: {} })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('at least one of'))).toBe(true)
  })

  it('rejects unknown surfaces', () => {
    const result = validateSurfaceSpec({
      name: 't', version: '1', surfaces: { dsh_brain: {} }, limits: {},
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('unknown surface'))).toBe(true)
  })

  it('rejects bad guard thresholds', () => {
    const spec = validSpec()
    ;(spec.surfaces as Record<string, unknown>).dsh_guard = { repeatToolReminder: { thresholds: [1, 3, 3] } }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('thresholds'))).toBe(true)
  })

  it('rejects tools mode on the shared tools row', () => {
    const spec = validSpec()
    ;(spec.surfaces as Record<string, unknown>).dsh_tools_mode = { executor: 'turbo' }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('surfaces.dsh_tools_mode.executor: must be "native" or "ptc"')
  })

  it('validates skill entries', () => {
    const spec = validSpec()
    ;(spec.surfaces as Record<string, unknown>).skill = [{ name: '', path: 'x' }]
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('surfaces.skill[0].name: required non-empty string')
  })

  it('accepts an optional model pin', () => {
    const spec = { ...validSpec(), model: { provider: 'deepseek-official', model: 'deepseek-flash' } }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(true)
    expect(result.value?.model?.model).toBe('deepseek-flash')
  })

  it('rejects an empty model pin field', () => {
    const result = validateSurfaceSpec({ ...validSpec(), model: { model: ' ' } })
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('model.model: must be a non-empty string if present')
  })

  it('accepts a custom provider route on the model pin', () => {
    const result = validateSurfaceSpec({
      ...validSpec(),
      model: {
        provider: 'basalt',
        model: 'qwen4-35b-a3b',
        reasoningEffort: 'low',
        api: 'openai-completions',
        apiKeyEnv: 'BASALT_API_KEY',
        baseURL: 'http://127.0.0.1:8085/v1',
        envFile: '~/.dsh/.env',
        models: [{
          id: 'qwen4-35b-a3b',
          input: ['text', 'image'],
          contextWindow: 122880,
          maxTokens: 16384,
          reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
        }],
      },
    })
    expect(result.valid).toBe(true)
    expect(result.value?.model?.provider).toBe('basalt')
    expect(result.value?.model?.baseURL).toBe('http://127.0.0.1:8085/v1')
    expect(result.value?.model?.models?.[0]?.contextWindow).toBe(122880)
  })

  it('rejects model route fields without a provider', () => {
    const result = validateSurfaceSpec({
      ...validSpec(),
      model: { model: 'qwen4-35b-a3b', baseURL: 'http://127.0.0.1:8085/v1' },
    })
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('model.provider: required when model route fields are present')
  })

  it('rejects invalid model route entries', () => {
    const result = validateSurfaceSpec({
      ...validSpec(),
      model: {
        provider: 'basalt',
        models: [{ id: '', contextWindow: 0, reasoningEfforts: { low: 1 } }],
      },
    })
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('model.models[0].id: required non-empty string')
    expect(result.errors).toContain('model.models[0].contextWindow: must be a positive integer if present')
    expect(result.errors).toContain('model.models[0].reasoningEfforts.low: must be a string or null')
  })
})

describe('validateReplayTask', () => {
  it('accepts a valid task', () => {
    const result = validateReplayTask({
      id: 't1', name: 'task', prompt: 'do it',
      setup: {}, grader: { type: 'command', command: 'true' }, metrics: [],
    })
    expect(result.valid).toBe(true)
  })

  it('rejects non-command graders', () => {
    const result = validateReplayTask({
      id: 't1', name: 'task', prompt: 'do it',
      setup: {}, grader: { type: 'llm', command: 'true' }, metrics: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('grader.type: must be "command"')
  })
})

describe('validateBenchmarkSuite', () => {
  function suite(): Record<string, unknown> {
    return {
      name: 'suite',
      tasks: [
        { id: 'dev-1', name: 'a', prompt: 'p', setup: {}, grader: { type: 'command', command: 'true' }, metrics: [] },
      ],
      held_out: [
        { id: 'held-1', name: 'b', prompt: 'p', setup: {}, grader: { type: 'command', command: 'true' }, metrics: [] },
      ],
    }
  }

  it('accepts tasks plus held_out', () => {
    const result = validateBenchmarkSuite(suite())
    expect(result.valid).toBe(true)
    expect(result.value?.tasks).toHaveLength(1)
    expect(result.value?.heldOut).toHaveLength(1)
  })

  it('defaults missing held_out to empty', () => {
    const { held_out: _omitted, ...rest } = suite()
    const result = validateBenchmarkSuite(rest)
    expect(result.valid).toBe(true)
    expect(result.value?.heldOut).toHaveLength(0)
  })

  it('rejects overlapping ids across tasks and held_out', () => {
    const input = suite()
    ;((input.held_out as unknown[])[0] as Record<string, unknown>).id = 'dev-1'
    const result = validateBenchmarkSuite(input)
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('duplicate task id: dev-1'))).toBe(true)
  })

  it('rejects invalid held_out entries with indexed paths', () => {
    const input = suite()
    input.held_out = [{ id: '', name: 'b', prompt: 'p', setup: {}, grader: { type: 'command', command: 'true' }, metrics: [] }]
    const result = validateBenchmarkSuite(input)
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.startsWith('held_out[0]:'))).toBe(true)
  })
})

describe('parse helpers', () => {
  it('parses a SurfaceSpec from JSON', () => {
    const result = parseSurfaceSpec(JSON.stringify(validSpec()))
    expect(result.valid).toBe(true)
  })

  it('reports JSON parse errors', () => {
    const result = parseSurfaceSpec('{nope')
    expect(result.valid).toBe(false)
    expect(result.errors[0]).toMatch(/JSON parse error/)
  })

  it('parses a BenchmarkSuite from JSON', () => {
    const result = parseBenchmarkSuite(JSON.stringify({ name: 's', tasks: [], held_out: [] }))
    expect(result.valid).toBe(true)
    expect(result.value?.heldOut).toHaveLength(0)
  })
})
