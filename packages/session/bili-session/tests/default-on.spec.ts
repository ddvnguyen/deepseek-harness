import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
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
  it('explicit toggle off overrides default on', async () => {
    const { ctx, bili } = await harness(true)
    const session = await createLiveSession(ctx, { id: SessionId('t') })
    bili.select(session, false)
    expect(bili.enabledFor(session)).toBe(false)
    expect(ctx.sessionProjections.getProjections(session).values.biliContext).toBe(false)
  })
})
