/** `session.create` bili selection: recording, blank reuse, first-turn lock, and service absence. */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentFactory } from '@deepseek-ai/dsh-agent'
import BiliContextService from '@deepseek-ai/dsh-bili-session'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { prepareStoredSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import type { SessionAccess, SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { afterEach, describe, expect, it } from 'vitest'
import { createSessionTestRemote, testSessionPersistence } from './test-remote.ts'

const contexts: Context[] = []
const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function stubAgent(session: Session): Agent {
  return { id: session.id, session, status: 'idle' } as Agent
}

/** A stored Session the persistence double serves until an Agent resumes it. */
interface StoredSession {
  readonly header: SessionHeader
  readonly events: readonly SessionEvent[]
}

interface HarnessOptions {
  bili?: boolean
  stored?: ReadonlyMap<SessionId, StoredSession> | ((cwd: string) => ReadonlyMap<SessionId, StoredSession>)
}

async function harness(options: HarnessOptions = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-session-bili-')))
  tempDirs.push(cwd)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(AgentRegistry)
  // A private mutable copy, so sessions created or appended here are visible to later reads.
  const seeded = typeof options.stored === 'function' ? options.stored(cwd) : options.stored ?? new Map<SessionId, StoredSession>()
  const stored = new Map([...seeded].map(([id, record]) => [id, { header: record.header, events: [...record.events] }]))
  const resumed: SessionId[] = []
  const handle = (record: { header: SessionHeader; events: SessionEvent[] }, access: SessionAccess): SessionHandle => ({
    id: record.header.id,
    header: record.header,
    inheritedEventCount: SessionLogOffset(0),
    access,
    read: () => Promise.resolve({ eventState: 'detached', events: structuredClone(record.events) }),
    append: (events) => {
      record.events.push(...events)
      return Promise.resolve()
    },
    flush: () => Promise.resolve(),
    close: () => Promise.resolve(),
    [Symbol.asyncDispose]: () => Promise.resolve(),
  })
  ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
    list: () => Promise.resolve([...stored.values()].map(record => record.header)),
    create: (header: SessionHeader) => {
      const record = { header, events: new Array<SessionEvent>() }
      stored.set(header.id, record)
      return Promise.resolve(handle(record, 'write'))
    },
    open: (id: SessionId, access: SessionAccess) => {
      const record = stored.get(id)
      return record === undefined
        ? Promise.reject(new SessionPersistenceNotFoundError(id))
        : Promise.resolve(handle(record, access))
    },
  } as never) as never)
  const workspace = { id: 'workspace-1', path: cwd, sessionIds: [], attachSession: () => Promise.resolve() }
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => id === 'workspace-1' ? workspace : undefined,
    list: () => [workspace],
    archivedSessionIds: [],
  } as never)

  const publish = async (
    session: Session,
    setup: Parameters<AgentFactory['createAgent']>[1]['setup'],
  ): Promise<{ agent: Agent; dispose: () => Promise<void> }> => {
    const agent = stubAgent(session)
    ;(agent as { ctx?: Context }).ctx = ctx
    const detach = ctx.effect(() => ctx.sessions.enter(session))
    try {
      ctx.sessions.announce(session)
      const commit = await setup?.(ctx, agent)
      commit?.commit()
      const unregister = await ctx.agents.register(agent)
      return { agent, dispose: async () => { await unregister(); await detach() } }
    } catch (error) {
      await detach()
      throw error
    }
  }
  const factory: AgentFactory = {
    async createAgent(_ownerCtx, create) {
      const data = await ctx.sessionData.create(create.sessionId, create.meta)
      return publish(prepareStoredSession(ctx, data, { mode: 'create' }), create.setup)
    },
    async resume(_ownerCtx, resume) {
      const id = resume.resumeSessionId
      resumed.push(id)
      const data = await ctx.sessionData.open(id, { mode: 'write' })
      return publish(prepareStoredSession(ctx, data, { mode: 'restore' }), resume.setup)
    },
    createFromData: () => Promise.reject(new Error('createFromData is not used by these tests')),
  }
  ctx.agents.setFactory(factory)
  const remote = await createSessionTestRemote(ctx, {
    defaultModelSelection: () => ({ provider: 'test', model: 'test-model' }),
    cwd,
  })
  if (options.bili !== false) await ctx.plugin(BiliContextService)
  const bili = options.bili === false ? undefined : ctx.biliContext
  const selectedValues = (id: SessionId): unknown[] => {
    const session = ctx.sessions.get(id)
    return session === undefined ? [] : session.snapshotEvents()
      .filter(event => event.type === 'bili-context/selected')
      .map(event => event.data)
  }
  return { ctx, remote, bili, selectedValues, resumed, cwd }
}

function storedHeader(id: SessionId, cwd: string): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false, cwd }
}

function biliSelection(seq: number, enabled: boolean): SessionEvent {
  return { type: 'bili-context/selected', seq: SessionSeq(seq), time: 1, data: { enabled } }
}

function presetSelection(seq: number, agentPreset: string): SessionEvent {
  return { type: 'agent-preset/selected', seq: SessionSeq(seq), time: 1, data: { agentPreset } }
}

function turnStart(seq: number): SessionEvent {
  return { type: 'turn/start', seq: SessionSeq(seq), time: 1, data: { turn: 1 } }
}

describe('session.create bili selection', () => {
  it('records an explicit on selection and reports it back', async () => {
    const { ctx, remote, bili, selectedValues } = await harness()

    const created = await remote.create({ sessionId: SessionId('bili-on'), biliContext: true })

    expect(created).toMatchObject({ ok: true, value: { sessionId: 'bili-on', biliContext: true } })
    expect(selectedValues(SessionId('bili-on'))).toEqual([{ enabled: true }])
    expect(bili?.enabled(SessionId('bili-on'))).toBe(true)
    expect(ctx.sessionProjections.snapshot(ctx.sessions.get(SessionId('bili-on'))!).values.biliContext).toBe(true)
  })

  it('reports the off default without recording a selection when the request omits it', async () => {
    const { remote, selectedValues } = await harness()

    const created = await remote.create({ sessionId: SessionId('bili-default') })

    expect(created).toMatchObject({ ok: true, value: { sessionId: 'bili-default', biliContext: false } })
    expect(selectedValues(SessionId('bili-default'))).toEqual([])
  })

  it('applies a changed selection to a reused live blank Session', async () => {
    const { remote, selectedValues } = await harness()
    await remote.create({ sessionId: SessionId('draft'), biliContext: false })

    const reused = await remote.create({ sessionId: SessionId('draft'), biliContext: true })

    expect(reused).toMatchObject({ ok: true, value: { sessionId: 'draft', biliContext: true } })
    expect(selectedValues(SessionId('draft'))).toEqual([{ enabled: false }, { enabled: true }])
  })

  it('keeps the chosen preset on a bili-only write to a reused blank Session', async () => {
    const { ctx, remote } = await harness()
    const selections: string[] = []
    const fakePresetOf = (session: Session): string | undefined => {
      let chosen: string | undefined
      for (const event of session.snapshotEvents()) {
        if (event.type === 'agent-preset/selected') chosen = event.data.agentPreset
      }
      const header = session.header as { agentPreset?: unknown; meta?: { agentPreset?: unknown } }
      const fromHeader = header.agentPreset ?? header.meta?.agentPreset
      return chosen ?? (typeof fromHeader === 'string' ? fromHeader : undefined)
    }
    ctx.provide('agentPresets', {
      defaultId: 'standard',
      presetForSession: (session: Session) => fakePresetOf(session) ?? null,
      resolve: (id?: string) => Promise.resolve({ id: id ?? 'standard' }),
      mount: (_ctx: Context, id?: string) => Promise.resolve({ id: id ?? 'standard' }),
      select: async (agent: Agent, agentPreset: string) => {
        selections.push(agentPreset)
        agent.session.append('agent-preset/selected', { agentPreset })
        return agentPreset
      },
    } as never)

    const created = await remote.create({ sessionId: SessionId('preset-draft'), agentPreset: 'chosen', biliContext: false })
    expect(created).toMatchObject({ ok: true, value: { sessionId: 'preset-draft', agentPreset: 'chosen' } })

    // Bili-only write: no preset named, so the chosen preset must survive
    // (resolving the default here previously reset it).
    const reused = await remote.create({ sessionId: SessionId('preset-draft'), biliContext: true })

    expect(reused).toMatchObject({ ok: true, value: { sessionId: 'preset-draft', agentPreset: 'chosen', biliContext: true } })
    expect(selections).toEqual([])
    const session = ctx.sessions.get(SessionId('preset-draft'))!
    expect(fakePresetOf(session)).toBe('chosen')
    expect(session.snapshotEvents().filter(event => event.type === 'agent-preset/selected')).toEqual([])
  })

  it('rejects changing the selection after the first turn', async () => {
    const { ctx, remote } = await harness()
    await remote.create({ sessionId: SessionId('started'), biliContext: true })
    ctx.sessions.get(SessionId('started'))!.append('turn/start', { turn: 1 })

    const response = await remote.create({ sessionId: SessionId('started'), biliContext: false })

    expect(response).toMatchObject({ ok: false, error: { code: 'bili-context/locked' } })
  })

  it('rejects an explicit selection when no bili-session service is composed', async () => {
    const { remote } = await harness({ bili: false })

    const response = await remote.create({ sessionId: SessionId('no-service'), biliContext: true })

    expect(response).toMatchObject({ ok: false, error: { code: 'bili-context/unavailable' } })
  })

  it('records no second selection when a reused draft already carries the requested one', async () => {
    const { remote, selectedValues } = await harness()
    await remote.create({ sessionId: SessionId('same-draft'), biliContext: false })

    const reused = await remote.create({ sessionId: SessionId('same-draft'), biliContext: false })

    expect(reused).toMatchObject({ ok: true, value: { sessionId: 'same-draft', biliContext: false } })
    expect(selectedValues(SessionId('same-draft'))).toEqual([{ enabled: false }])
  })

  it('keeps the stored preset on a bili-only write to a resumed blank Session', async () => {
    const id = SessionId('resume-draft')
    const stored = (cwd: string) => new Map<SessionId, StoredSession>([
      [id, { header: storedHeader(id, cwd), events: [presetSelection(0, 'chosen')] }],
    ])
    const { ctx, remote, resumed, selectedValues } = await harness({ stored })
    const selections: string[] = []
    const fakePresetOf = (session: Session): string | undefined => {
      let chosen: string | undefined
      for (const event of session.snapshotEvents()) {
        if (event.type === 'agent-preset/selected') chosen = event.data.agentPreset
      }
      return chosen
    }
    ctx.provide('agentPresets', {
      defaultId: 'standard',
      presetForSession: (session: Session) => fakePresetOf(session) ?? null,
      resolve: (presetId?: string) => Promise.resolve({ id: presetId ?? 'standard' }),
      mount: (_ctx: Context, presetId?: string) => Promise.resolve({ id: presetId ?? 'standard' }),
      select: async (agent: Agent, agentPreset: string) => {
        selections.push(agentPreset)
        agent.session.append('agent-preset/selected', { agentPreset })
        return agentPreset
      },
    } as never)

    const created = await remote.create({ sessionId: id, biliContext: true })

    expect(created).toMatchObject({ ok: true, value: { sessionId: 'resume-draft', agentPreset: 'chosen', biliContext: true } })
    expect(resumed).toEqual(['resume-draft'])
    expect(selections).toEqual([])
    expect(selectedValues(id)).toEqual([{ enabled: true }])
    const session = ctx.sessions.get(id)!
    expect(session.snapshotEvents().filter(event => event.type === 'agent-preset/selected')).toHaveLength(1)
  })

  it('rejects changing the stored selection of a started Session', async () => {
    const id = SessionId('stored-started')
    const stored = (cwd: string) => new Map<SessionId, StoredSession>([
      [id, { header: storedHeader(id, cwd), events: [biliSelection(0, true), turnStart(1)] }],
    ])
    const { remote } = await harness({ stored })

    const response = await remote.create({ sessionId: id, biliContext: false })

    expect(response).toMatchObject({ ok: false, error: { code: 'bili-context/locked' } })
  })

  it('reports a selection that locks between the blank check and recording as locked', async () => {
    const { ctx, remote } = await harness({ bili: false })
    ctx.provide('biliContext', {
      selectionOf: () => undefined,
      select: () => { throw new Error('bili-context: selection is locked after the first turn') },
      enabledFor: () => false,
    } as never)

    const response = await remote.create({ sessionId: SessionId('locked-race'), biliContext: true })

    expect(response).toMatchObject({ ok: false, error: { code: 'bili-context/locked' } })
  })
})
