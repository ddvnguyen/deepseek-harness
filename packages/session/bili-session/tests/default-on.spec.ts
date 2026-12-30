import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import BiliContextService from '../src/index.ts'

async function harness(defaultEnabled: boolean) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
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
    const session = ctx.sessions.create(SessionId('fresh'))
    expect(bili.enabledFor(session)).toBe(true)
    expect(bili.enabled(SessionId('fresh'))).toBe(true)
    expect(ctx.sessionProjections.snapshot(session).values.biliContext).toBe(true)
    expect(bili.selectionOf(session)).toBeUndefined()
  })
  it('defaults off when not configured', async () => {
    const { ctx, bili } = await harness(false)
    const session = ctx.sessions.create(SessionId('fresh'))
    expect(bili.enabledFor(session)).toBe(false)
  })
  it('explicit toggle off overrides default on', async () => {
    const { ctx, bili } = await harness(true)
    const session = ctx.sessions.create(SessionId('t'))
    bili.select(session, false)
    expect(bili.enabledFor(session)).toBe(false)
    expect(ctx.sessionProjections.snapshot(session).values.biliContext).toBe(false)
  })
})
