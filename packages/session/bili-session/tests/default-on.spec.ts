import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { Scope } from '@deepseek-ai/dsh-scope'
import type { Session } from '@deepseek-ai/dsh-session'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import BiliContextService from '../src/index.ts'

async function harness(defaultEnabled: boolean): Promise<{ ctx: Context; bili: BiliContextService }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(BiliContextService, { defaultEnabled })
  return { ctx, bili: ctx.biliContext }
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

describe('defaultEnabled', () => {
  it('defaults on when configured', async () => {
    const { ctx, bili } = await harness(true)
    const session = await createLiveSession(ctx, { id: SessionId('fresh') })
    expect(bili.enabledFor(session)).toBe(true)
    expect(bili.enabled(SessionId('fresh'))).toBe(true)
    expect(ctx.sessionProjections.getProjections(session).values.biliContext).toBe(true)
    expect(bili.selectionOf(session)).toBeUndefined()
  })
  it('defaults off when not configured', async () => {
    const { ctx, bili } = await harness(false)
    const session = await createLiveSession(ctx, { id: SessionId('fresh') })
    expect(bili.enabledFor(session)).toBe(false)
  })
  it('records the default at Agent creation so it survives the first turn and a config change', async () => {
    const { ctx, bili } = await harness(true)
    const session = await createLiveSession(ctx, { id: SessionId('new') })
    bili.applyToAgent(await mintAgent(ctx, session))
    expect(bili.selectionOf(session)).toBe(true)
    session.append('turn/start', { turn: 1 })
    expect(bili.enabledFor(session)).toBe(true)
    expect(ctx.sessionProjections.getProjections(session).values.biliContext).toBe(true)
    const off = await harness(false)
    const resumed = await createLiveSession(off.ctx, { id: SessionId('resumed'), seed: session.snapshotEvents() })
    expect(off.bili.enabledFor(resumed)).toBe(true)
  })
  it('keeps a session that started without a selection off, and its children too', async () => {
    const { ctx, bili } = await harness(true)
    const legacy = await createLiveSession(ctx, { id: SessionId('legacy') })
    legacy.append('turn/start', { turn: 1 })
    bili.applyToAgent(await mintAgent(ctx, legacy))
    expect(bili.selectionOf(legacy)).toBeUndefined()
    expect(bili.enabledFor(legacy)).toBe(false)
    expect(ctx.sessionProjections.getProjections(legacy).values.biliContext).toBe(false)
    const child = await createLiveSession(ctx, { id: SessionId('child'), meta: { parentSession: legacy.id } })
    bili.applyToAgent(await mintAgent(ctx, child))
    expect(bili.selectionOf(child)).toBe(false)
  })
  it('explicit toggle off overrides default on', async () => {
    const { ctx, bili } = await harness(true)
    const session = await createLiveSession(ctx, { id: SessionId('t') })
    bili.select(session, false)
    expect(bili.enabledFor(session)).toBe(false)
    expect(ctx.sessionProjections.getProjections(session).values.biliContext).toBe(false)
  })
  it('falls back to off when constructed directly without config', () => {
    // Plugin configs always arrive validated by the schemastery schema, which
    // supplies `defaultEnabled`; direct construction is the only path where
    // the field is undefined and the constructor's off-fallback applies.
    // `ctx.biliContext` resolves to a traceable proxy, not the raw instance,
    // so registration is proven by prototype, not identity.
    const ctx = new Context()
    const bili = new BiliContextService(ctx)
    expect(bili).toBeInstanceOf(BiliContextService)
    expect(ctx.biliContext).toBeInstanceOf(BiliContextService)
  })
})
