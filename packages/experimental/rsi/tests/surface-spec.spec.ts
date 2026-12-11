import { describe, it, expect } from 'vitest'
import { validateSurfaceSpec, validateReplayTask, validateBenchmarkSuite, parseSurfaceSpec, parseBenchmarkSuite } from '../src/surface-spec.js'

describe('validateSurfaceSpec', () => {
  it('accepts a valid spec', () => {
    const spec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('rejects missing name', () => {
    const spec = { version: '1.0.0', prompt: { system: 'test' }, skills: [], tools: {}, limits: {} }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('name is required and must be a string')
  })

  it('rejects missing version', () => {
    const spec = { name: 'test', prompt: { system: 'test' }, skills: [], tools: {}, limits: {} }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('version is required and must be a string')
  })

  it('rejects missing prompt.system', () => {
    const spec = { name: 'test', version: '1.0.0', prompt: {}, skills: [], tools: {}, limits: {} }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('prompt.system is required and must be a string')
  })

  it('validates skills array', () => {
    const spec = {
      name: 'test',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [{ name: 'skill1', path: 'path/to/skill' }],
      tools: {},
      limits: {},
    }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(true)
  })

  it('rejects invalid skills', () => {
    const spec = {
      name: 'test',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: 'not an array',
      tools: {},
      limits: {},
    }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('skills must be an array')
  })

  it('validates limits', () => {
    const spec = {
      name: 'test',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [],
      tools: {},
      limits: { maxTokens: 1000, maxSteps: 10 },
    }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(true)
  })

  it('rejects invalid limits', () => {
    const spec = {
      name: 'test',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [],
      tools: {},
      limits: 'not an object',
    }
    const result = validateSurfaceSpec(spec)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain('limits must be an object')
  })
})

describe('validateReplayTask', () => {
  it('accepts a valid task', () => {
    const task = {
      id: 'task-001',
      name: 'Test Task',
      setup: {},
      prompt: 'Do something',
      grader: { type: 'command' as const, command: 'echo test' },
      metrics: ['totalTokens'],
    }
    const result = validateReplayTask(task)
    expect(result.valid).toBe(true)
  })

  it('rejects missing id', () => {
    const task = { name: 'Test', setup: {}, prompt: 'test', grader: { type: 'command' as const, command: 'echo' }, metrics: [] }
    const result = validateReplayTask(task)
    expect(result.valid).toBe(false)
  })

  it('rejects invalid grader type', () => {
    const task = { id: 'test', name: 'Test', setup: {}, prompt: 'test', grader: { type: 'invalid', command: 'echo' }, metrics: [] }
    const result = validateReplayTask(task)
    expect(result.valid).toBe(false)
  })
})

describe('validateBenchmarkSuite', () => {
  it('accepts a valid suite', () => {
    const suite = {
      name: 'Test Suite',
      tasks: [
        {
          id: 'task-001',
          name: 'Test',
          setup: {},
          prompt: 'test',
          grader: { type: 'command' as const, command: 'echo' },
          metrics: [],
        },
      ],
    }
    const result = validateBenchmarkSuite(suite)
    expect(result.valid).toBe(true)
  })

  it('rejects missing tasks', () => {
    const suite = { name: 'Test' }
    const result = validateBenchmarkSuite(suite)
    expect(result.valid).toBe(false)
  })
})

describe('parseSurfaceSpec', () => {
  it('parses valid JSON', () => {
    const json = JSON.stringify({
      name: 'test',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [],
      tools: {},
      limits: {},
    })
    const result = parseSurfaceSpec(json)
    expect(result.valid).toBe(true)
  })

  it('rejects invalid JSON', () => {
    const result = parseSurfaceSpec('not json')
    expect(result.valid).toBe(false)
  })
})

describe('parseBenchmarkSuite', () => {
  it('parses valid JSON', () => {
    const json = JSON.stringify({
      name: 'Test',
      tasks: [
        {
          id: 'task-001',
          name: 'Test',
          setup: {},
          prompt: 'test',
          grader: { type: 'command' as const, command: 'echo' },
          metrics: [],
        },
      ],
    })
    const result = parseBenchmarkSuite(json)
    expect(result.valid).toBe(true)
  })

  it('rejects invalid JSON', () => {
    const result = parseBenchmarkSuite('not json')
    expect(result.valid).toBe(false)
  })
})
