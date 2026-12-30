import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import SessionStore, { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
} from '../src/agent.ts'
import { installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

const roots: Context[] = []

/** Session cwd roots created per test, removed after their context settles. */
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function harness(): Promise<{ ctx: Context; agents: ApiSessionAgentController }> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  installSessionReadTestServices(ctx)
  await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const agents = new ApiSessionAgentController(ctx)
  agents.initialize()
  return { ctx, agents }
}

function header(id: string, cwd: string | null = '/workspace'): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: brandString<SessionId>(id),
    createdAt: 1,
    isSeeded: false,
    ...(cwd === null ? {} : { cwd }),
  }
}

function providePersistence(ctx: Context, persistence: Record<string, unknown>): () => void {
  return ctx.provide('sessionPersistence', testSessionPersistence(ctx, persistence) as never)
}

function agent(ctx: Context, meta: SessionHeader): Agent {
  const session = ctx.sessions.create(meta.id, { meta })
  return { id: meta.id, session, status: 'idle', ctx } as Agent
}

function unpublishedAgent(ctx: Context, meta: SessionHeader): Agent {
  return {
    id: meta.id,
    session: { id: meta.id, header: meta, events: [] },
    status: 'idle',
    ctx,
  } as unknown as Agent
}

describe('ApiSession identity failures', () => {
  it('describes cwd conflicts with and without a recorded cwd', () => {
    expect(new ApiSessionCwdConflict(brandString<SessionId>('missing-cwd'), '/wanted', undefined).message)
      .toContain('records no cwd')
    expect(new ApiSessionCwdConflict(brandString<SessionId>('wrong-cwd'), '/wanted', '/existing').message)
      .toContain('belongs to "/existing"')
  })
})

describe('ApiSession Agent lookup and recovery', () => {
  it('resumes directly from a retained observation and rejects an invalid observed header', async () => {
    const { ctx, agents } = await harness()
    const meta = header('observed-resume')
    const resumed = unpublishedAgent(ctx, meta)
    const resume = vi.spyOn(ctx.agents, 'resume').mockResolvedValue({
      agent: resumed,
      dispose: () => Promise.resolve(),
    })
    const observed = {
      source: 'prepared',
      header: meta,
      events: [],
      cursor: -1,
      projections: { asOfSeq: -1, values: {} },
      retain: vi.fn(),
      [Symbol.dispose]: vi.fn(),
    } as unknown as SessionObservation

    await expect(agents.resolveObservedAgent(observed)).resolves.toEqual({ agent: resumed })
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ resumeSessionId: meta.id }))

    const invalid = {
      ...observed,
      header: header('observed-without-cwd', null),
    } as SessionObservation
    await expect(agents.resolveObservedAgent(invalid)).resolves.toMatchObject({
      error: { code: 'session/not-found' },
    })
  })

  it('projects live Agent contexts and maps missing cold identities through Typert lookup failures', async () => {
    const { ctx } = await harness()
    const live = agent(ctx, header('live'))
    await ctx.agents.register(live)
    providePersistence(ctx, {
      list: () => Promise.resolve([]),
      inspect: vi.fn(),
    })
    const host = ctx.typert.contexts.getHost('agent')
    if (host === undefined) throw new Error('Agent Context resolver was not registered')

    await expect(host.resolve(live.id)).resolves.toBe(live.ctx)
    await expect(host.resolve(brandString<SessionId>('missing'))).rejects.toMatchObject({ code: 'session/not-found' })
  })

  it('returns raced ordinary Agents and ownership failures after resume throws', async () => {
    const ordinary = await harness()
    const ordinaryMeta = header('ordinary-race')
    providePersistence(ordinary.ctx, {
      list: () => Promise.resolve([ordinaryMeta]),
      inspect: () => Promise.resolve({ meta: ordinaryMeta, events: [] }),
    })
    const winner = agent(ordinary.ctx, ordinaryMeta)
    vi.spyOn(ordinary.ctx.agents, 'resume').mockImplementation(async () => {
      await ordinary.ctx.agents.register(winner)
      throw new Error('raced publication')
    })
    await expect(ordinary.agents.resolveAgent(ordinaryMeta.id)).resolves.toEqual({ agent: winner })

    const child = await harness()
    const childMeta = header('child-race')
    providePersistence(child.ctx, {
      list: () => Promise.resolve([childMeta]),
      inspect: () => Promise.resolve({ meta: childMeta, events: [] }),
    })
    vi.spyOn(child.ctx.agents, 'resume').mockImplementation(async () => {
      child.ctx.sessions.create(childMeta.id, {
        meta: { ...childMeta, parentSession: brandString<SessionId>('parent'), origin: 'subagent' },
      })
      throw new Error('raced child publication')
    })
    await expect(child.agents.resolveAgent(childMeta.id)).resolves.toMatchObject({
      error: { code: 'session/agent-busy' },
    })
  })

  it('reports not-found and ordinary resume failures without fabricating an Agent', async () => {
    const missing = await harness()
    providePersistence(missing.ctx, {
      list: () => Promise.resolve([]),
      inspect: vi.fn(),
    })
    await expect(missing.agents.resolveAgent(brandString<SessionId>('missing'))).resolves.toMatchObject({
      error: { code: 'session/not-found' },
    })

    const failed = await harness()
    const meta = header('failed')
    providePersistence(failed.ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events: [] }),
    })
    vi.spyOn(failed.ctx.agents, 'resume').mockRejectedValue(new Error('factory unavailable'))
    await expect(failed.agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal', message: expect.stringContaining('factory unavailable') as string },
    })
  })

  it('identifies a held Session writer without classifying other resume failures as contention', async () => {
    const { ctx, agents } = await harness()
    const meta = header('owned-session')
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events: [] }),
    })
    const resume = vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(meta.id))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'session/writer-held', details: { sessionId: meta.id } },
    })
    resume.mockRejectedValue(Object.assign(new Error('another module copy'), { name: 'SessionAlreadyOwnedError' }))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'session/writer-held', details: { sessionId: meta.id } },
    })
    resume.mockRejectedValue(new Error('unrelated failure'))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal' },
    })
  })

  it('retains resume diagnostics without a persistence service', async () => {
    const { ctx, agents } = await harness()
    const meta = header('memory-only-resume')
    ctx.sessions.create(meta.id, { meta })
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new Error('factory unavailable'))
    await expect(agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal', message: expect.stringContaining('factory unavailable') as string },
    })
  })

  it('requires projected observations before activation', async () => {
    const { agents } = await harness()
    const meta = header('unprojected-observation')
    const observed = {
      source: 'prepared',
      header: meta,
      events: [],
      cursor: -1,
      retain: vi.fn(),
      [Symbol.dispose]: vi.fn(),
    } as unknown as SessionObservation

    expect(() => agents.presetForObservation(observed)).toThrow(
      'Agent activation requires a projected Session observation',
    )
  })
})

describe('ApiSession creation', () => {
  it('rejects a resume that subagent routing adopts before publication', async () => {
    const child = await harness()
    const childMeta = header('resume-child-race')
    providePersistence(child.ctx, {
      list: () => Promise.resolve([childMeta]),
      inspect: () => Promise.resolve({ meta: childMeta, events: [] }),
    })
    child.ctx.provide('agentPresets', {
      resolve: () => {
        child.ctx.sessions.create(childMeta.id, {
          meta: { ...childMeta, parentSession: brandString<SessionId>('parent'), origin: 'subagent' },
        })
        return Promise.resolve({ id: 'standard' })
      },
      mount: () => Promise.resolve(),
    } as never)
    await expect(child.agents.resolveAgent(childMeta.id)).resolves.toMatchObject({
      error: { code: 'session/agent-busy' },
    })
  })

  it('surfaces directory creation failure', async () => {
    const { agents } = await harness()
    const parent = mkdtempSync(join(tmpdir(), 'dsh-session-controller-file-'))
    tempDirs.push(parent)
    const file = join(parent, 'file')
    writeFileSync(file, 'not a directory')
    await expect(agents.createSession({ cwd: join(file, 'child'), reusable: () => true }))
      .rejects.toThrow('failed to ensure project directory')
  })
})

function makeHeld(ctx: Context, id: string, status: 'idle' | 'running', disposed: string[]) {
  const a = { id: SessionId(id), status, session: { id: SessionId(id) }, ctx } as unknown as Agent
  const handle = { agent: a, dispose: vi.fn(async () => { disposed.push(id) }) }
  return handle
}

type ControllerView = {
  held: Map<SessionId, { handle: { agent: Agent; dispose(): Promise<void> }; lastUsed: number }>
  evictIdle(now?: number): Promise<number>
  dispose(): Promise<void>
}

describe('ApiSessionAgentController idle eviction (M-1270)', () => {
  it('evicts idle agents past TTL and disposes them, but never evicts running agents', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 }) as unknown as ControllerView
    const disposed: string[] = []
    const now = Date.now()
    const h1 = makeHeld(ctx, 'idle-old', 'idle', disposed)
    agents.held.set(SessionId('idle-old'), { handle: h1, lastUsed: now - 1000 })
    const runningOld = makeHeld(ctx, 'running-old', 'running', disposed)
    agents.held.set(SessionId('running-old'), { handle: runningOld, lastUsed: now - 1000 })
    const h3 = makeHeld(ctx, 'idle-fresh', 'idle', disposed)
    agents.held.set(SessionId('idle-fresh'), { handle: h3, lastUsed: now })

    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['idle-old'])
    expect(agents.held.has(SessionId('idle-old'))).toBe(false)
    expect(agents.held.has(SessionId('running-old'))).toBe(true)
    expect(agents.held.has(SessionId('idle-fresh'))).toBe(true)
    expect((runningOld.dispose as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(0)
    await agents.dispose()
  })

  it('evicts least-recently-used idle agents when over maxActiveAgents cap', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 2 }) as unknown as ControllerView
    const disposed: string[] = []
    const t = Date.now()
    const hO = makeHeld(ctx, 'oldest', 'idle', disposed)
    agents.held.set(SessionId('oldest'), { handle: hO, lastUsed: t - 3000 })
    const hM = makeHeld(ctx, 'middle', 'idle', disposed)
    agents.held.set(SessionId('middle'), { handle: hM, lastUsed: t - 2000 })
    const hN = makeHeld(ctx, 'newest', 'idle', disposed)
    agents.held.set(SessionId('newest'), { handle: hN, lastUsed: t - 1000 })

    const evicted = await agents.evictIdle(t)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['oldest'])
    expect(agents.held.size).toBe(2)
    expect(agents.held.has(SessionId('oldest'))).toBe(false)
    expect(agents.held.has(SessionId('middle'))).toBe(true)
    expect(agents.held.has(SessionId('newest'))).toBe(true)
    await agents.dispose()
  })

  it('does not evict running agents even when over cap (evicts idle instead)', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 1 }) as unknown as ControllerView
    const disposed: string[] = []
    const t = Date.now()
    const hR = makeHeld(ctx, 'running-oldest', 'running', disposed)
    agents.held.set(SessionId('running-oldest'), { handle: hR, lastUsed: t - 3000 })
    const hI = makeHeld(ctx, 'idle-newest', 'idle', disposed)
    agents.held.set(SessionId('idle-newest'), { handle: hI, lastUsed: t - 1000 })

    const evicted = await agents.evictIdle(t)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['idle-newest'])
    expect(agents.held.has(SessionId('running-oldest'))).toBe(true)
    expect(agents.held.has(SessionId('idle-newest'))).toBe(false)
    await agents.dispose()
  })

  it('does not evict agents with an unfinished background job (jobs service)', async () => {
    const { ctx } = await harness()
    const sessionId = SessionId('job-pending')
    ctx.provide('jobs', {
      list: (caller?: SessionId) => caller === sessionId
        ? [{ id: 'job-1', status: 'running' }]
        : [],
    } as never)
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 }) as unknown as ControllerView
    const disposed: string[] = []
    const now = Date.now()
    const pending = makeHeld(ctx, 'job-pending', 'idle', disposed)
    agents.held.set(sessionId, { handle: pending, lastUsed: now - 1000 })
    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(0)
    expect(agents.held.has(sessionId)).toBe(true)
    await agents.dispose()
  })

  it('does not evict agents with live subagent children (subagent manager)', async () => {
    const { ctx } = await harness()
    const sessionId = SessionId('subagent-pending')
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 }) as unknown as ControllerView
    const disposed: string[] = []
    const now = Date.now()
    const pending = makeHeld(ctx, 'subagent-pending', 'idle', disposed)
    ctx.provide('subagents', {
      hasActiveWork: (root: Agent) => root.id === sessionId,
    } as never)
    agents.held.set(sessionId, { handle: pending, lastUsed: now - 1000 })
    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(0)
    expect(agents.held.has(sessionId)).toBe(true)
    await agents.dispose()
  })

  it('does not evict agents with an active user question (userQuestions projection)', async () => {
    const { ctx } = await harness()
    const sessionId = SessionId('question-pending')
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 }) as unknown as ControllerView
    const disposed: string[] = []
    const now = Date.now()
    const pending = makeHeld(ctx, 'question-pending', 'idle', disposed)
    ctx.provide('userQuestions', {
      hasActiveQuestion: (agent: Agent) => agent.id === sessionId,
    } as never)
    agents.held.set(sessionId, { handle: pending, lastUsed: now - 1000 })
    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(0)
    expect(agents.held.has(sessionId)).toBe(true)
    await agents.dispose()
  })
})


describe('ApiSessionAgentController eviction reload (M-1270)', () => {
  it('resumes again after an idle agent is evicted', async () => {
    const { ctx, agents } = await harness()
    const meta = header('reloadable')
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events: [] }),
    })
    const first = { id: meta.id, status: 'idle', session: { id: meta.id, header: meta, events: [] }, ctx } as unknown as Agent
    let live: Agent | undefined
    vi.spyOn(ctx.agents, 'get').mockImplementation(() => live)
    const dispose = vi.fn(async () => { live = undefined })
    const resume = vi.spyOn(ctx.agents, 'resume').mockImplementation(() => {
      live = first
      return Promise.resolve({ agent: first, dispose })
    })

    const resolved = await agents.resolveAgent(meta.id)
    expect(resolved).toEqual({ agent: first })

    const heldEntry = (agents as unknown as ControllerView).held.get(meta.id)
    expect(heldEntry).toBeDefined()
    heldEntry!.lastUsed = 0
    await agents.evictIdle(Date.now())
    expect(dispose).toHaveBeenCalledOnce()
    expect((agents as unknown as ControllerView).held.has(meta.id)).toBe(false)

    const second = { id: meta.id, status: 'idle', session: { id: meta.id, header: meta, events: [] }, ctx } as unknown as Agent
    resume.mockImplementation(() => {
      live = second
      return Promise.resolve({ agent: second, dispose: vi.fn(async () => {}) })
    })
    const resolved2 = await agents.resolveAgent(meta.id)
    expect(resolved2).toEqual({ agent: second })
    expect(resume).toHaveBeenCalledTimes(2)
    await agents.dispose()
  })

  it('awaits in-flight disposal before resolving (concurrent prompt race, M-1270)', async () => {
    const { ctx, agents } = await harness()
    const meta = header('race-evict')
    providePersistence(ctx, {
      list: () => Promise.resolve([meta]),
      inspect: () => Promise.resolve({ meta, events: [] }),
    })
    const first = { id: meta.id, status: 'idle', session: { id: meta.id, header: meta, events: [] }, ctx } as unknown as Agent
    let releaseDispose!: () => void
    const disposeBlocked = new Promise<void>((resolve) => { releaseDispose = resolve })
    let live: Agent | undefined
    vi.spyOn(ctx.agents, 'get').mockImplementation(() => live)
    const dispose = vi.fn(async () => {
      await disposeBlocked
      live = undefined
    })
    vi.spyOn(ctx.agents, 'resume').mockImplementation(() => {
      live = first
      return Promise.resolve({ agent: first, dispose })
    })

    const resolved = await agents.resolveAgent(meta.id)
    expect(resolved).toEqual({ agent: first })

    // Start eviction; it blocks inside handle.dispose().
    const ctrl = agents as unknown as ControllerView
    const heldEntry = ctrl.held.get(meta.id)!
    heldEntry.lastUsed = 0
    const eviction = agents.evictIdle(Date.now())
    // The registry announces disposal before the handle finishes releasing.
    ctx.emit('agent/disposed', { agent: first })

    let raced: unknown = 'pending'
    const racePromise = agents.resolveAgent(meta.id).then((r) => { raced = r })
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    // Must not resolve while disposal is in flight.
    expect(raced).toBe('pending')

    releaseDispose()
    await eviction
    await racePromise
    // After disposal completes, resolve proceeds.
    expect(raced).not.toBe('pending')
    await agents.dispose()
  })
})
