/**
 * The `biliContext` service: sticky default-off selection folded from
 * `bili-context/selected` log events, locked at the first turn, vetoing
 * native compaction for ON sessions, and denying the registered bili tools
 * for OFF sessions. Subagent children inherit the parent Session's explicit
 * selection through the durable `parentSession` header lineage.
 */

import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Scope } from '@deepseek-ai/dsh-scope'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import BiliContextService from '../src/index.ts'
import { BILI_CONTEXT_TOOL_NAMES } from '../src/tool-names.ts'

const signal = new AbortController().signal

function tool(name: string): ToolDefinition {
  return {
    name,
    description: `tool ${name}`,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value as string }],
    },
    execute: (): Promise<string> => Promise.resolve(`ran:${name}`),
  }
}

async function harness(options: { biliTools?: boolean } = {}): Promise<{ ctx: Context; bili: BiliContextService }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(BiliContextService)
  const bili = ctx.biliContext
  const names = options.biliTools === false ? ['read'] : [...BILI_CONTEXT_TOOL_NAMES, 'read']
  for (const name of names) ctx.tools.register(tool(name))
  return { ctx, bili }
}

/** Mint a scoped Agent face over a Session, the way the agent loop does. */
async function mintAgent(ctx: Context, session: Session): Promise<Agent> {
  const agent = { id: session.id, session } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => {
    scope = createScope(inner, agent)
    ;(agent as { ctx: Context }).ctx = scope.ctx
  }, { inject: ['tools', 'systemPrompt'] }))
  return agent
}

/** Fake Loader service exposing a fixed entry list to the bili veto read. */
class FakeLoaderService extends Service {
  private readonly list: () => Iterable<{ id?: unknown; disabled?: unknown }>

  constructor(ctx: Context, list: () => Iterable<{ id?: unknown; disabled?: unknown }>) {
    super(ctx, 'loader')
    this.list = list
  }

  entries(): Iterable<{ id?: unknown; disabled?: unknown }> {
    return this.list()
  }
}

/** Mount a fake Loader service exposing the given entry list. */
async function mountLoader(ctx: Context, entries: () => Iterable<{ id?: unknown; disabled?: unknown }>): Promise<void> {
  await ctx.plugin(FakeLoaderService, entries)
}

async function run(ctx: Context, name: string, agent: Agent): Promise<string> {
  const result = await ctx.tools.execute({
    signal,
    calls: [{ type: 'tool-call', id: ToolCallId(`c-${name}`), name, arguments: '{}' }],
    agent,
  })
  const first = result.results[0]?.result.content[0]
  return first?.type === 'text' ? first.text : JSON.stringify(result.results[0]?.result.content)
}

describe('biliContext selection', () => {
  it('defaults off for a fresh session and for unknown ids', async () => {
    const { ctx, bili } = await harness()
    const session = await createLiveSession(ctx, { id: SessionId('fresh') })
    expect(bili.selectionOf(session)).toBeUndefined()
    expect(bili.enabledFor(session)).toBe(false)
    expect(bili.enabled(SessionId('fresh'))).toBe(false)
    expect(bili.enabled(SessionId('never-created'))).toBe(false)
    expect(ctx.sessionProjections.getProjections(session).values.biliContext).toBe(false)
  })

  it('records a blank-session selection and lets later blank edits supersede it', async () => {
    const { ctx, bili } = await harness()
    const session = await createLiveSession(ctx, { id: SessionId('chosen') })
    bili.select(session, true)
    expect(bili.enabledFor(session)).toBe(true)
    expect(ctx.sessionProjections.getProjections(session).values.biliContext).toBe(true)
    bili.select(session, false)
    expect(bili.enabledFor(session)).toBe(false)
    bili.select(session, true)
    expect(bili.enabled(SessionId('chosen'))).toBe(true)
  })

  it('locks the selection after the first turn', async () => {
    const { ctx, bili } = await harness()
    const session = await createLiveSession(ctx, { id: SessionId('locked') })
    bili.select(session, true)
    session.append('turn/start', { turn: 1 })
    expect(bili.isLocked(session)).toBe(true)
    // A later turn/start keeps the same locked fold state.
    session.append('turn/start', { turn: 2 })
    expect(bili.isLocked(session)).toBe(true)
    expect(() => { bili.select(session, false) }).toThrow(/locked after the first turn/)
    expect(bili.enabledFor(session)).toBe(true)
  })

  it('folds the selection back from the log on resume (seeded replay)', async () => {
    const { ctx, bili } = await harness()
    const original = await createLiveSession(ctx, { id: SessionId('original') })
    bili.select(original, true)
    original.append('turn/start', { turn: 1 })

    const resumed = await createLiveSession(ctx, { id: SessionId('resumed'), seed: original.snapshotEvents() })
    expect(bili.enabledFor(resumed)).toBe(true)
    expect(ctx.sessionProjections.getProjections(resumed).values.biliContext).toBe(true)
    expect(() => { bili.select(resumed, false) }).toThrow(/locked/)
  })
})

describe('biliContext compaction veto', () => {
  it('vetoes native compaction only for ON sessions', async () => {
    const { ctx, bili } = await harness()
    const on = await createLiveSession(ctx, { id: SessionId('veto-on') })
    const off = await createLiveSession(ctx, { id: SessionId('veto-off') })
    bili.select(on, true)
    expect(ctx.waterfall('compaction/veto', { session: on }, () => false)).toBe(true)
    expect(ctx.waterfall('compaction/veto', { session: off }, () => false)).toBe(false)
  })

  it('does not veto native compaction when bili-native is not composed', async () => {
    const { ctx, bili } = await harness({ biliTools: false })
    const on = await createLiveSession(ctx, { id: SessionId('veto-no-native-on') })
    bili.select(on, true)
    expect(bili.enabledFor(on)).toBe(true)
    expect(ctx.waterfall('compaction/veto', { session: on }, () => false)).toBe(false)
  })
})

describe('biliContext tool gating', () => {
  it('denies the registered bili tools for OFF sessions and keeps them for ON', async () => {
    const { ctx, bili } = await harness()
    const offSession = await createLiveSession(ctx, { id: SessionId('tools-off') })
    const onSession = await createLiveSession(ctx, { id: SessionId('tools-on') })
    bili.select(onSession, true)
    const offAgent = await mintAgent(ctx, offSession)
    const onAgent = await mintAgent(ctx, onSession)

    bili.applyToAgent(offAgent)
    bili.applyToAgent(onAgent)

    expect(ctx.tools.getAll(offAgent).map(t => t.name).sort()).toEqual(['read'])
    expect(await run(ctx, 'compress', offAgent)).toBe('Error: unknown tool "compress"')
    expect(await run(ctx, 'read', offAgent)).toBe('ran:read')

    expect(ctx.tools.getAll(onAgent).map(t => t.name).sort())
      .toEqual(['acp_status', 'compress', 'decompress', 'read'])
    expect(await run(ctx, 'compress', onAgent)).toBe('ran:compress')
  })

  it('re-applies gating when a blank session is re-selected after Agent creation', async () => {
    const { ctx, bili } = await harness()
    const session = await createLiveSession(ctx, { id: SessionId('toggle-after-create') })
    const agent = await mintAgent(ctx, session)

    // Created under the default OFF choice: bili tools denied.
    bili.applyToAgent(agent)
    expect(ctx.tools.getAll(agent).map(t => t.name)).toEqual(['read'])

    // UI toggle ON for the still-blank session lifts the denial.
    bili.select(session, true)
    expect(ctx.tools.getAll(agent).map(t => t.name).sort())
      .toEqual(['acp_status', 'compress', 'decompress', 'read'])
    expect(await run(ctx, 'compress', agent)).toBe('ran:compress')

    // Toggling back OFF denies them again.
    bili.select(session, false)
    expect(ctx.tools.getAll(agent).map(t => t.name)).toEqual(['read'])
    expect(await run(ctx, 'compress', agent)).toBe('Error: unknown tool "compress"')
  })

  it('inherits an explicit parent selection into a blank subagent child session', async () => {
    const { ctx, bili } = await harness()
    const parent = await createLiveSession(ctx, { id: SessionId('parent') })
    bili.select(parent, true)
    const child = await createLiveSession(ctx, { id: SessionId('child'), meta: { parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } })
    const childAgent = await mintAgent(ctx, child)

    bili.applyToAgent(childAgent)

    expect(bili.enabledFor(child)).toBe(true)
    expect(child.snapshotEvents().some(event => event.type === 'bili-context/selected')).toBe(true)
    expect(ctx.tools.getAll(childAgent).map(t => t.name)).toContain('compress')
  })

  it('leaves a child of an unselected parent at the default off without recording noise', async () => {
    const { ctx, bili } = await harness()
    const parent = await createLiveSession(ctx, { id: SessionId('plain-parent') })
    const child = await createLiveSession(ctx, { id: SessionId('plain-child'), meta: { parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } })
    const childAgent = await mintAgent(ctx, child)

    bili.applyToAgent(childAgent)

    expect(bili.enabledFor(child)).toBe(false)
    expect(child.snapshotEvents().some(event => event.type === 'bili-context/selected')).toBe(false)
    expect(ctx.tools.getAll(childAgent).map(t => t.name)).toEqual(['read'])
  })
})

describe('biliContext loader composition signal', () => {
  it('vetoes when the loader lists an enabled bili-native entry, even without bili tools', async () => {
    const { ctx, bili } = await harness({ biliTools: false })
    await mountLoader(ctx, () => [{ id: 'bili-native' }])
    const on = await createLiveSession(ctx, { id: SessionId('loader-native-on') })
    bili.select(on, true)
    expect(ctx.waterfall('compaction/veto', { session: on }, () => false)).toBe(true)
  })

  it('does not veto when the loader entries omit bili-native, even with bili tools composed', async () => {
    const { ctx, bili } = await harness()
    await mountLoader(ctx, () => [{ id: 'other-entry' }])
    const on = await createLiveSession(ctx, { id: SessionId('loader-native-absent') })
    bili.select(on, true)
    expect(ctx.waterfall('compaction/veto', { session: on }, () => false)).toBe(false)
  })

  it('treats a disabled bili-native entry as not composed', async () => {
    const { ctx, bili } = await harness()
    await mountLoader(ctx, () => [{ id: 'bili-native', disabled: true }])
    const on = await createLiveSession(ctx, { id: SessionId('loader-native-disabled') })
    bili.select(on, true)
    expect(ctx.waterfall('compaction/veto', { session: on }, () => false)).toBe(false)
  })

  it('does not veto when the loader entry list throws', async () => {
    const { ctx, bili } = await harness()
    await mountLoader(ctx, () => { throw new Error('loader unavailable') })
    const on = await createLiveSession(ctx, { id: SessionId('loader-throws') })
    bili.select(on, true)
    expect(ctx.waterfall('compaction/veto', { session: on }, () => false)).toBe(false)
  })
})

describe('biliContext tool gating guards', () => {
  it('applies no restriction when no bili tools are registered', async () => {
    const { ctx, bili } = await harness({ biliTools: false })
    const session = await createLiveSession(ctx, { id: SessionId('no-bili-tools') })
    const agent = await mintAgent(ctx, session)
    bili.applyToAgent(agent)
    expect(ctx.tools.getAll(agent).map(t => t.name)).toEqual(['read'])
  })

  it('ignores a child whose recorded parent session does not exist', async () => {
    const { ctx, bili } = await harness()
    const child = await createLiveSession(ctx, { id: SessionId('ghost-child'), meta: { parentSession: SessionId('ghost-parent'), origin: 'subagent', delegationDepth: 1 } })
    const agent = await mintAgent(ctx, child)
    bili.applyToAgent(agent)
    expect(bili.enabledFor(child)).toBe(false)
    expect(child.snapshotEvents().some(event => event.type === 'bili-context/selected')).toBe(false)
  })
})

describe('biliContext agent disposal', () => {
  it('lifts the restriction of a disposed agent while a sibling stays gated', async () => {
    const { ctx, bili } = await harness()
    const session = await createLiveSession(ctx, { id: SessionId('dispose-session') })
    const first = await mintAgent(ctx, session)
    const second = await mintAgent(ctx, session)
    bili.applyToAgent(first)
    bili.applyToAgent(second)
    expect(ctx.tools.getAll(first).map(t => t.name)).toEqual(['read'])

    ctx.emit('agent/disposed', { agent: first })
    expect(ctx.tools.getAll(first).map(t => t.name)).toContain('compress')
    expect(ctx.tools.getAll(second).map(t => t.name)).toEqual(['read'])
  })

  it('disposing an untracked agent is a no-op', async () => {
    const { ctx } = await harness()
    const session = await createLiveSession(ctx, { id: SessionId('dispose-untracked') })
    const agent = await mintAgent(ctx, session)
    expect(() => { ctx.emit('agent/disposed', { agent }) }).not.toThrow()
  })
})
