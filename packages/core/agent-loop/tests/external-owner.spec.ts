/** The DSH_SESSION_OWNER environment stamp lands on freshly created session headers. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'

const contexts: Context[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function makeCoreContext(): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  return ctx
}

describe('DSH_SESSION_OWNER stamping', () => {
  it('stamps an owner without caller metadata and ignores an empty label', async () => {
    const ctx = await makeCoreContext()
    contexts.push(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    vi.stubEnv('DSH_SESSION_OWNER', '  run without metadata  ')
    const owned = await ctx.agents.create({
      sessionId: SessionId('owner-no-meta'), agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(owned.agent.session.header.externalOwner).toBe('run without metadata')
    vi.stubEnv('DSH_SESSION_OWNER', ' \n ')
    const bare = await ctx.agentLoop.create(SessionId('empty-owner-label'), { provider: 'mock', model: 'mock' })
    expect(bare.session.header.externalOwner).toBeUndefined()
  })

  it('stamps created sessions with the environment label', async () => {
    vi.stubEnv('DSH_SESSION_OWNER', 'Multica run M-142')
    const ctx = await makeCoreContext()
    contexts.push(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    const agent = await ctx.agentLoop.create(SessionId('owned-session'), { provider: 'mock', model: 'mock' })
    expect(agent.session.header.externalOwner).toBe('Multica run M-142')
  })

  it('an explicit caller label wins over the environment, and an absent environment stamps nothing', async () => {
    vi.stubEnv('DSH_SESSION_OWNER', 'Multica run env')
    const ctx = await makeCoreContext()
    contexts.push(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    const handle = await ctx.agents.create({
      sessionId: SessionId('explicit-session'),
      meta: { externalOwner: 'Multica run explicit' },
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(handle.agent.session.header.externalOwner).toBe('Multica run explicit')

    const bare = await makeCoreContext()
    contexts.push(bare)
    await bare.plugin(AgentLoop, { agents: [] })
    vi.unstubAllEnvs()
    const bareHandle = await bare.agents.create({
      sessionId: SessionId('bare-session'),
      agentOptions: { provider: 'mock', model: 'mock' },
    })
    expect(bareHandle.agent.session.header.externalOwner).toBeUndefined()
  })
})
