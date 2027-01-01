import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
} from '../src/agent.ts'
import { attachStoredSession, installSessionReadTestServices, mountTestPersistence, storeSession } from './test-remote.ts'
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
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await mountTestPersistence(ctx)
  await installSessionReadTestServices(ctx)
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

/** An Agent over a Session created live on the mounted provider, which stores it. */
async function agent(ctx: Context, meta: SessionHeader): Promise<Agent> {
  const session = await createLiveSession(ctx, { id: meta.id, meta })
  return { id: meta.id, session, status: 'idle', ctx } as Agent
}

/** A retained observation of an ordinary stored Session, as the Host hands one to a resume. */
function observationOf(meta: SessionHeader): SessionObservation {
  return {
    source: 'prepared',
    header: meta,
    events: [],
    cursor: -1,
    projections: { asOfSeq: -1, values: {} },
    retain: vi.fn(),
    [Symbol.dispose]: vi.fn(),
  } as unknown as SessionObservation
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
    const observed = observationOf(meta)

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
    const live = await agent(ctx, header('live'))
    await ctx.agents.register(live)
    const host = ctx.typert.contexts.getHost('agent')
    if (host === undefined) throw new Error('Agent Context resolver was not registered')

    await expect(host.resolve(live.id)).resolves.toBe(live.ctx)
    await expect(host.resolve(brandString<SessionId>('missing'))).rejects.toMatchObject({ code: 'session/not-found' })
  })

  it('returns raced ordinary Agents and ownership failures after resume throws', async () => {
    const ordinary = await harness()
    const ordinaryMeta = await storeSession(ordinary.ctx, header('ordinary-race'))
    // The raced winner publishes the stored log live, as another resume of the same Session would.
    vi.spyOn(ordinary.ctx.agents, 'resume').mockImplementation(async () => {
      const session = await attachStoredSession(ordinary.ctx, ordinaryMeta.id)
      await ordinary.ctx.agents.register({ id: session.id, session, status: 'idle', ctx: ordinary.ctx } as Agent)
      throw new Error('raced publication')
    })
    const resolved = await ordinary.agents.resolveAgent(ordinaryMeta.id)
    expect(resolved).toEqual({ agent: ordinary.ctx.agents.get(ordinaryMeta.id) })

    // A retained observation of an ordinary Session races with a subagent child created under its id.
    const child = await harness()
    const childMeta = header('child-race')
    vi.spyOn(child.ctx.agents, 'resume').mockImplementation(async () => {
      await agent(child.ctx, { ...childMeta, parentSession: brandString<SessionId>('parent'), origin: 'subagent' })
      throw new Error('raced child publication')
    })
    await expect(child.agents.resolveObservedAgent(observationOf(childMeta))).resolves.toMatchObject({
      error: { code: 'session/agent-busy' },
    })
  })

  it('reports not-found and ordinary resume failures without fabricating an Agent', async () => {
    const missing = await harness()
    await expect(missing.agents.resolveAgent(brandString<SessionId>('missing'))).resolves.toMatchObject({
      error: { code: 'session/not-found' },
    })

    const failed = await harness()
    const meta = await storeSession(failed.ctx, header('failed'))
    vi.spyOn(failed.ctx.agents, 'resume').mockRejectedValue(new Error('factory unavailable'))
    await expect(failed.agents.resolveAgent(meta.id)).resolves.toMatchObject({
      error: { code: 'gateway/internal', message: expect.stringContaining('factory unavailable') as string },
    })
  })

  it('identifies a held Session writer without classifying other resume failures as contention', async () => {
    const { ctx, agents } = await harness()
    const meta = await storeSession(ctx, header('owned-session'))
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

  it('retains resume diagnostics for a Session the backend stores', async () => {
    const { ctx, agents } = await harness()
    const meta = header('stored-resume')
    await createLiveSession(ctx, { id: meta.id, meta })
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
    // The preset resolution of a retained observation overlaps with a subagent child created under its id.
    child.ctx.provide('agentPresets', {
      resolve: async () => {
        await agent(child.ctx, { ...childMeta, parentSession: brandString<SessionId>('parent'), origin: 'subagent' })
        return Promise.resolve({ id: 'standard' })
      },
      mount: () => Promise.resolve(),
    } as never)
    await expect(child.agents.resolveObservedAgent(observationOf(childMeta))).resolves.toMatchObject({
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

async function makeHeld(
  ctx: Context,
  id: string,
  status: 'idle' | 'running',
  disposed: string[],
  extra?: Partial<Agent>,
) {
  const meta = header(id)
  const session = await createLiveSession(ctx, { id: meta.id, meta })
  const live = { id: meta.id, status, session, ctx, ...extra } as Agent
  const handle = { agent: live, dispose: vi.fn(async () => { disposed.push(id) }) }
  return { id: meta.id, handle }
}

describe('ApiSessionAgentController idle eviction (M-1270)', () => {
  it('evicts idle agents past TTL and disposes them, but never evicts running agents', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 })
    const disposed: string[] = []
    const now = Date.now()
    const h1 = await makeHeld(ctx, 'idle-old', 'idle', disposed)
    agents['held'].set(h1.id, { handle: h1.handle, lastUsed: now - 1000 })
    const runningOld = await makeHeld(ctx, 'running-old', 'running', disposed)
    agents['held'].set(runningOld.id, { handle: runningOld.handle, lastUsed: now - 1000 })
    const h3 = await makeHeld(ctx, 'idle-fresh', 'idle', disposed)
    agents['held'].set(h3.id, { handle: h3.handle, lastUsed: now })

    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['idle-old'])
    expect(agents.isHeld(h1.id)).toBe(false)
    expect(agents.isHeld(runningOld.id)).toBe(true)
    expect(agents.isHeld(h3.id)).toBe(true)
    expect(agents.activeAgentCount).toBe(2)
    expect(runningOld.handle.dispose).not.toHaveBeenCalled()
    await agents.dispose()
    expect(agents.activeAgentCount).toBe(0)
  })

  it('evicts least-recently-used idle agents when over maxActiveAgents cap', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 2 })
    const disposed: string[] = []
    const t = Date.now()
    const hO = await makeHeld(ctx, 'oldest', 'idle', disposed)
    agents['held'].set(hO.id, { handle: hO.handle, lastUsed: t - 3000 })
    const hM = await makeHeld(ctx, 'middle', 'idle', disposed)
    agents['held'].set(hM.id, { handle: hM.handle, lastUsed: t - 2000 })
    const hN = await makeHeld(ctx, 'newest', 'idle', disposed)
    agents['held'].set(hN.id, { handle: hN.handle, lastUsed: t - 1000 })

    const evicted = await agents.evictIdle(t)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['oldest'])
    expect(agents.activeAgentCount).toBe(2)
    expect(agents.isHeld(hO.id)).toBe(false)
    expect(agents.isHeld(hM.id)).toBe(true)
    expect(agents.isHeld(hN.id)).toBe(true)
    await agents.dispose()
  })

  it('refreshes recency on api-session/activity and agent/status idle events', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 1 })
    const disposed: string[] = []
    const t = Date.now()
    const h1 = await makeHeld(ctx, 'touched-by-activity', 'idle', disposed)
    const h2 = await makeHeld(ctx, 'older-untouched', 'idle', disposed)
    agents['held'].set(h1.id, { handle: h1.handle, lastUsed: t - 5000 })
    agents['held'].set(h2.id, { handle: h2.handle, lastUsed: t - 2000 })

    ctx.emit('api-session/activity', h1.id, t)
    const evicted = await agents.evictIdle(t)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['older-untouched'])
    expect(agents.isHeld(h1.id)).toBe(true)

    const h3 = await makeHeld(ctx, 'touched-by-status', 'idle', disposed)
    agents['held'].set(h1.id, { handle: h1.handle, lastUsed: t - 2000 })
    agents['held'].set(h3.id, { handle: h3.handle, lastUsed: t - 5000 })
    ctx.emit('agent/status', { agent: h1.handle.agent, status: 'running' })
    ctx.emit('agent/status', { agent: h3.handle.agent, status: 'idle' })
    const evicted2 = await agents.evictIdle(t)
    expect(evicted2).toBe(1)
    expect(disposed).toEqual(['older-untouched', 'touched-by-activity'])
    expect(agents.isHeld(h3.id)).toBe(true)
    await agents.dispose()
  })

  it('runs periodic eviction sweep on the background interval timer', async () => {
    vi.useFakeTimers()
    try {
      const { ctx } = await harness()
      const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 1000, maxActiveAgents: 10 })
      const disposed: string[] = []
      const h1 = await makeHeld(ctx, 'timer-evict', 'idle', disposed)
      agents['held'].set(h1.id, { handle: h1.handle, lastUsed: Date.now() - 2000 })

      await vi.advanceTimersByTimeAsync(1000)
      expect(disposed).toEqual(['timer-evict'])
      expect(agents.isHeld(h1.id)).toBe(false)
      await agents.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not evict running agents even when over cap (evicts idle instead)', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 1 })
    const disposed: string[] = []
    const t = Date.now()
    const hR = await makeHeld(ctx, 'running-oldest', 'running', disposed)
    agents['held'].set(hR.id, { handle: hR.handle, lastUsed: t - 3000 })
    const hI = await makeHeld(ctx, 'idle-newest', 'idle', disposed)
    agents['held'].set(hI.id, { handle: hI.handle, lastUsed: t - 1000 })

    const evicted = await agents.evictIdle(t)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['idle-newest'])
    expect(agents.isHeld(hR.id)).toBe(true)
    expect(agents.isHeld(hI.id)).toBe(false)

    // When every resident agent above cap is non-evictable, LRU eviction stops cleanly.
    const hR2 = await makeHeld(ctx, 'running-second', 'running', disposed)
    agents['held'].set(hR2.id, { handle: hR2.handle, lastUsed: t - 2000 })
    expect(await agents.evictIdle(t)).toBe(0)
    await agents.dispose()
  })

  it('does not evict agents with queued inbox work or an open turn boundary', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 })
    const disposed: string[] = []
    const now = Date.now()

    const queuedTurn = await makeHeld(ctx, 'queued-turn', 'idle', disposed, {
      inbox: { nextTurn: [{ id: 'm1' }], nextStep: [] } as never,
    })
    const queuedStep = await makeHeld(ctx, 'queued-step', 'idle', disposed, {
      inbox: { nextTurn: [], nextStep: [{ id: 'm2' }] } as never,
    })
    const openTurn = await makeHeld(ctx, 'open-turn', 'idle', disposed)
    openTurn.handle.agent.session.append('turn/start', { turn: 1 })

    agents['held'].set(queuedTurn.id, { handle: queuedTurn.handle, lastUsed: now - 1000 })
    agents['held'].set(queuedStep.id, { handle: queuedStep.handle, lastUsed: now - 1000 })
    agents['held'].set(openTurn.id, { handle: openTurn.handle, lastUsed: now - 1000 })

    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(0)
    expect(agents.isHeld(queuedTurn.id)).toBe(true)
    expect(agents.isHeld(queuedStep.id)).toBe(true)
    expect(agents.isHeld(openTurn.id)).toBe(true)
    await agents.dispose()
  })

  it('does not evict agents with an owned running or stopping background job, but ignores unowned jobs', async () => {
    const { ctx } = await harness()
    const ownedRunningId = brandString<SessionId>('job-running')
    const ownedStoppingId = brandString<SessionId>('job-stopping')
    const unownedOnlyId = brandString<SessionId>('job-unowned')
    ctx.provide('jobs', {
      list: (caller?: SessionId) => {
        if (caller === ownedRunningId) return [{ id: 'job-1', owner: ownedRunningId, status: 'running' }]
        if (caller === ownedStoppingId) return [{ id: 'job-2', owner: ownedStoppingId, status: 'stopping' }]
        return [{ id: 'job-open', owner: undefined, status: 'running' }, { id: 'job-done', owner: unownedOnlyId, status: 'completed' }]
      },
    } as never)
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 })
    const disposed: string[] = []
    const now = Date.now()
    const running = await makeHeld(ctx, 'job-running', 'idle', disposed)
    const stopping = await makeHeld(ctx, 'job-stopping', 'idle', disposed)
    const unowned = await makeHeld(ctx, 'job-unowned', 'idle', disposed)
    agents['held'].set(ownedRunningId, { handle: running.handle, lastUsed: now - 1000 })
    agents['held'].set(ownedStoppingId, { handle: stopping.handle, lastUsed: now - 1000 })
    agents['held'].set(unownedOnlyId, { handle: unowned.handle, lastUsed: now - 1000 })

    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(1)
    expect(disposed).toEqual(['job-unowned'])
    expect(agents.isHeld(ownedRunningId)).toBe(true)
    expect(agents.isHeld(ownedStoppingId)).toBe(true)
    expect(agents.isHeld(unownedOnlyId)).toBe(false)
    await agents.dispose()
  })

  it('skips agents with in-flight resume, claim, or disposal and deduplicates concurrent evictOne', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 })
    const disposed: string[] = []
    const now = Date.now()
    const hResume = await makeHeld(ctx, 'in-resume', 'idle', disposed)
    const hClaim = await makeHeld(ctx, 'in-claim', 'idle', disposed)
    const hDisposing = await makeHeld(ctx, 'in-disposing', 'idle', disposed)

    agents['held'].set(hResume.id, { handle: hResume.handle, lastUsed: now - 1000 })
    agents['held'].set(hClaim.id, { handle: hClaim.handle, lastUsed: now - 1000 })
    agents['held'].set(hDisposing.id, { handle: hDisposing.handle, lastUsed: now - 1000 })
    agents['resumes'].set(hResume.id, Promise.resolve(hResume.handle.agent))
    agents['claims'].set(hClaim.id, Promise.resolve())
    agents['disposing'].set(hDisposing.id, Promise.resolve())

    expect(await agents.evictIdle(now)).toBe(0)
    // Calling disposeAgent when a disposal is already in flight joins it without double-disposing.
    await agents.disposeAgent(hDisposing.id)
    expect(hDisposing.handle.dispose).not.toHaveBeenCalled()

    agents['resumes'].clear()
    agents['claims'].clear()
    agents['disposing'].clear()
    await agents.dispose()
  })

  it('does not evict agents with live subagent children (subagent runtime)', async () => {
    const { ctx } = await harness()
    const sessionId = brandString<SessionId>('subagent-pending')
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 })
    const disposed: string[] = []
    const now = Date.now()
    const pending = await makeHeld(ctx, 'subagent-pending', 'idle', disposed)
    ctx.provide('subagents', {
      hasActiveWork: (root: Agent) => root.id === sessionId,
    } as never)
    agents['held'].set(sessionId, { handle: pending.handle, lastUsed: now - 1000 })
    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(0)
    expect(agents.isHeld(sessionId)).toBe(true)
    await agents.dispose()
  })

  it('does not evict agents with an active user question (userQuestions projection)', async () => {
    const { ctx } = await harness()
    const sessionId = brandString<SessionId>('question-pending')
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 100, maxActiveAgents: 10 })
    const disposed: string[] = []
    const now = Date.now()
    const pending = await makeHeld(ctx, 'question-pending', 'idle', disposed)
    ctx.provide('userQuestions', {
      hasActiveQuestion: (liveAgent: Agent) => liveAgent.id === sessionId,
    } as never)
    agents['held'].set(sessionId, { handle: pending.handle, lastUsed: now - 1000 })
    const evicted = await agents.evictIdle(now)
    expect(evicted).toBe(0)
    expect(agents.isHeld(sessionId)).toBe(true)
    await agents.dispose()
  })

  it('disposes one agent explicitly via disposeAgent and tolerates disposal errors', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 10 })
    const disposed: string[] = []
    const failing = await makeHeld(ctx, 'failing-dispose', 'idle', disposed)
    failing.handle.dispose.mockRejectedValueOnce(new Error('dispose failed'))
    agents.hold(failing.id, failing.handle)

    await expect(agents.disposeAgent(failing.id)).resolves.toBeUndefined()
    expect(agents.isHeld(failing.id)).toBe(false)
    await expect(agents.disposeAgent(failing.id)).resolves.toBeUndefined()
    await agents.dispose()
  })

  it('does not self-evict a newly held idle agent when maxActiveAgents existing agents are all running', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 2 })
    const disposed: string[] = []
    const r1 = await makeHeld(ctx, 'running-1', 'running', disposed)
    const r2 = await makeHeld(ctx, 'running-2', 'running', disposed)
    const fresh = await makeHeld(ctx, 'newly-held-idle', 'idle', disposed)

    agents.hold(r1.id, r1.handle)
    agents.hold(r2.id, r2.handle)
    agents.hold(fresh.id, fresh.handle)
    await Promise.resolve()
    await Promise.resolve()

    expect(disposed).toEqual([])
    expect(fresh.handle.dispose).not.toHaveBeenCalled()
    expect(agents.isHeld(r1.id)).toBe(true)
    expect(agents.isHeld(r2.id)).toBe(true)
    expect(agents.isHeld(fresh.id)).toBe(true)
    expect(agents.activeAgentCount).toBe(3)

    // Holding a second idle agent still evicts the older idle agent while keeping the newly held one.
    const heldFresh = agents['held'].get(fresh.id)
    if (heldFresh === undefined) throw new Error('expected newly held entry')
    heldFresh.lastUsed = Date.now() - 5000
    const newer = await makeHeld(ctx, 'newer-held-idle', 'idle', disposed)
    agents.hold(newer.id, newer.handle)
    await Promise.resolve()
    await Promise.resolve()

    expect(disposed).toEqual(['newly-held-idle'])
    expect(agents.isHeld(fresh.id)).toBe(false)
    expect(agents.isHeld(newer.id)).toBe(true)
    expect(newer.handle.dispose).not.toHaveBeenCalled()
    await agents.dispose()
  })

  it('disposes all held agents in parallel on controller dispose', async () => {
    const { ctx } = await harness()
    const agents = new ApiSessionAgentController(ctx, { idleTtlMs: 60_000, maxActiveAgents: 10 })
    const started: string[] = []
    let releaseFirst!: () => void
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve })
    const h1 = await makeHeld(ctx, 'parallel-1', 'idle', [])
    const h2 = await makeHeld(ctx, 'parallel-2', 'idle', [])
    h1.handle.dispose.mockImplementation(async () => {
      started.push('parallel-1')
      await firstBlocked
    })
    h2.handle.dispose.mockImplementation(async () => {
      started.push('parallel-2')
    })
    agents.hold(h1.id, h1.handle)
    agents.hold(h2.id, h2.handle)

    const disposing = agents.dispose()
    await Promise.resolve()
    // Second agent's dispose starts even while the first agent's dispose is still pending.
    expect(started).toEqual(['parallel-1', 'parallel-2'])
    releaseFirst()
    await disposing
    expect(agents.activeAgentCount).toBe(0)
  })
})

describe('ApiSessionAgentController eviction reload (M-1270)', () => {
  it('resumes again after an idle agent is evicted', async () => {
    const { ctx, agents } = await harness()
    const meta = await storeSession(ctx, header('reloadable'))
    const session = await attachStoredSession(ctx, meta.id)
    const first = { id: meta.id, status: 'idle', session, ctx } as Agent
    let live: Agent | undefined
    vi.spyOn(ctx.agents, 'get').mockImplementation(() => live)
    const dispose = vi.fn(async () => { live = undefined })
    const resume = vi.spyOn(ctx.agents, 'resume').mockImplementation(() => {
      live = first
      return Promise.resolve({ agent: first, dispose })
    })

    const resolved = await agents.resolveAgent(meta.id)
    expect(resolved).toEqual({ agent: first })

    const heldEntry = agents['held'].get(meta.id)
    expect(heldEntry).toBeDefined()
    if (heldEntry === undefined) throw new Error('expected held entry')
    heldEntry.lastUsed = 0
    await agents.evictIdle(Date.now())
    expect(dispose).toHaveBeenCalledOnce()
    expect(agents.isHeld(meta.id)).toBe(false)

    const second = { id: meta.id, status: 'idle', session, ctx } as Agent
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
    const meta = await storeSession(ctx, header('race-evict'))
    const session = await attachStoredSession(ctx, meta.id)
    const first = { id: meta.id, status: 'idle', session, ctx } as Agent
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
    const heldEntry = agents['held'].get(meta.id)
    if (heldEntry === undefined) throw new Error('expected held entry')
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

  it('awaits in-flight disposal before claiming a named session in createSession', async () => {
    const { ctx, agents } = await harness()
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-claim-dispose-'))
    tempDirs.push(cwd)
    const meta = await storeSession(ctx, header('claim-race', cwd))
    const session = await attachStoredSession(ctx, meta.id)
    const first = { id: meta.id, status: 'idle', session, ctx } as Agent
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

    await agents.resolveAgent(meta.id)
    const heldEntry = agents['held'].get(meta.id)
    if (heldEntry === undefined) throw new Error('expected held entry')
    heldEntry.lastUsed = 0
    const eviction = agents.evictIdle(Date.now())

    let claimed = false
    const claimPromise = agents.createSession({ sessionId: meta.id, cwd, reusable: () => true })
      .then((res) => { claimed = true; return res })
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    expect(claimed).toBe(false)

    releaseDispose()
    await eviction
    const result = await claimPromise
    expect(claimed).toBe(true)
    expect(result.agent).toBe(first)
    await agents.dispose()
  })
})
