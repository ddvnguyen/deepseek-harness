import { describe, it, expect } from 'vitest'
import { captureSpec, compareSnapshots } from '../src/config-diff.js'
import type { SurfaceSpec } from '../src/types.js'

describe('config-diff', () => {
  it('captures a spec snapshot', () => {
    const spec: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }

    const snapshot = captureSpec(spec, 'test-label')
    expect(snapshot.hash).toBeDefined()
    expect(snapshot.data).toEqual(spec)
    expect(snapshot.capturedAt).toBeDefined()
    expect(snapshot.label).toBe('test-label')
  })

  it('compares identical snapshots', () => {
    const spec: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }

    const before = captureSpec(spec)
    const after = captureSpec(spec)

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(true)
    expect(diff.summary).toBe('identical')
    expect(diff.added).toHaveLength(0)
    expect(diff.removed).toHaveLength(0)
    expect(diff.changed).toHaveLength(0)
  })

  it('detects added keys', () => {
    const spec1: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }

    const spec2: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: { newTool: { enabled: true } },
      limits: {},
    }

    const before = captureSpec(spec1)
    const after = captureSpec(spec2)

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.added).toContain('tools.newTool')
    expect(diff.summary).toContain('added')
  })

  it('detects removed keys', () => {
    const spec1: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: { oldTool: { enabled: true } },
      limits: {},
    }

    const spec2: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }

    const before = captureSpec(spec1)
    const after = captureSpec(spec2)

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.removed).toContain('tools.oldTool')
    expect(diff.summary).toContain('removed')
  })

  it('detects changed values', () => {
    const spec1: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }

    const spec2: SurfaceSpec = {
      name: 'test-agent-updated',
      version: '1.0.0',
      prompt: { system: 'You are a test agent.' },
      skills: [],
      tools: {},
      limits: {},
    }

    const before = captureSpec(spec1)
    const after = captureSpec(spec2)

    const diff = compareSnapshots(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.changed).toContain('name')
    expect(diff.summary).toContain('changed')
  })

  it('generates different hashes for different specs', () => {
    const spec1: SurfaceSpec = {
      name: 'agent-1',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [],
      tools: {},
      limits: {},
    }

    const spec2: SurfaceSpec = {
      name: 'agent-2',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [],
      tools: {},
      limits: {},
    }

    const snapshot1 = captureSpec(spec1)
    const snapshot2 = captureSpec(spec2)

    expect(snapshot1.hash).not.toBe(snapshot2.hash)
  })

  it('generates same hash for same spec', () => {
    const spec: SurfaceSpec = {
      name: 'test-agent',
      version: '1.0.0',
      prompt: { system: 'test' },
      skills: [],
      tools: {},
      limits: {},
    }

    const snapshot1 = captureSpec(spec)
    const snapshot2 = captureSpec(spec)

    expect(snapshot1.hash).toBe(snapshot2.hash)
  })
})
