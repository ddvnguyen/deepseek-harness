import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'
import { ExternalWriterRegistry } from '../src/external-writers.ts'
import type { SessionRequestId } from '../src/types.ts'
import { createSessionTestController, installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'

const SESSION = brandString<SessionId>('external-session')
const USER_SOURCE = { kind: 'user', rpcId: 'req-1' as SessionRequestId } as const

function promptRequest(content: Parameters<SessionCommandController['prompt']>[0]['content']) {
  return {
    requestId: 'req-1' as SessionRequestId,
    sessionId: SESSION,
    mode: 'queue' as const,
    content,
  }
}

async function expectFailure(operation: Promise<unknown>, code: string): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code })
}

const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function harness(): Promise<{ ctx: Context; agents: ApiSessionAgentController; controller: SessionCommandController }> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await installSessionReadTestServices(ctx)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const agents = new ApiSessionAgentController(ctx)
  agents.initialize()
  const controller = new SessionCommandController(ctx, agents, '/workspace')
  return { ctx, agents, controller }
}

async function writerHeld(ctx: Context, sessionId: SessionId): Promise<() => void> {
  await createLiveSession(ctx, { id: sessionId, meta: { cwd: '/workspace' } })
  return ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
    list: () => Promise.resolve([{ version: 4, id: sessionId, createdAt: 1, isSeeded: false, cwd: '/workspace' }]),
    inspect: () => Promise.resolve({ meta: { version: 4, id: sessionId, createdAt: 1, isSeeded: false, cwd: '/workspace' }, events: [] }),
  }) as never)
}

describe('ExternalWriterRegistry', () => {
  it('throws session/writer-held when no external writer registry is registered', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    await expectFailure(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE), 'session/writer-held')
  })

  it('throws session/writer-held when a delegate returns unclaimed', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    registry.register(() => ({ status: 'unclaimed' }))

    await expectFailure(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE), 'session/writer-held')
  })

  it('accepts prompt when a delegate accepts', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    const delegate = vi.fn(() => ({ status: 'accepted' as const }))
    registry.register(delegate)

    await expect(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE)).resolves.toEqual({ accepted: true })
    expect(delegate).toHaveBeenCalledWith({
      sessionId: SESSION,
      requestId: 'req-1',
      mode: 'queue',
      content: [{ type: 'text', text: 'hello' }],
    })
  })

  it('throws session/agent-busy when a delegate rejects', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    registry.register(() => ({ status: 'rejected', reason: 'delegate at capacity' }))

    await expectFailure(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE), 'session/agent-busy')
  })

  it('throws session/writer-held when a delegate throws', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    registry.register(() => {
      throw new Error('delegate failed')
    })

    await expectFailure(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE), 'session/writer-held')
  })

  it('throws session/attachment-invalid when prompt contains non-text content', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    const delegate = vi.fn()
    registry.register(delegate)

    await expectFailure(
      controller.prompt(
        promptRequest([
          { type: 'text', text: 'hello' },
          { type: 'file', receiptId: 'receipt-123' as never },
        ]),
        USER_SOURCE,
      ),
      'session/attachment-invalid',
    )
    expect(delegate).not.toHaveBeenCalled()
  })

  it('consults delegates in registration order and returns first non-unclaimed outcome', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    const first = vi.fn(() => ({ status: 'unclaimed' as const }))
    const second = vi.fn(() => ({ status: 'rejected' as const, reason: 'second delegate busy' }))
    const third = vi.fn(() => ({ status: 'accepted' as const }))

    registry.register(first)
    registry.register(second)
    registry.register(third)

    await expectFailure(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE), 'session/agent-busy')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(third).not.toHaveBeenCalled()
  })

  it('allows delegate disposal and stops consulting disposed delegates', async () => {
    const { ctx, controller } = await harness()
    await writerHeld(ctx, SESSION)
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))

    const registry = new ExternalWriterRegistry(ctx)
    const first = vi.fn(() => ({ status: 'unclaimed' as const }))
    const second = vi.fn(() => ({ status: 'accepted' as const }))

    const disposeFirst = registry.register(first)
    registry.register(second)

    disposeFirst()
    disposeFirst() // Idempotent

    await expect(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), USER_SOURCE)).resolves.toEqual({ accepted: true })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('is provided by the composed SessionController and accepts a writer-held prompt through it', async () => {
    const ctx = new Context()
    roots.push(ctx)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(AgentRegistry)
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION, id: SESSION, createdAt: 1, cwd: '/workspace', isSeeded: false,
    }
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect: () => Promise.resolve({ meta: header, events: [] }),
    }) as never)
    const controller = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/workspace',
    })
    const registry = ctx.get('externalWriters')
    if (registry === undefined) throw new Error('composed SessionController did not provide externalWriters')
    expect(registry).toBeInstanceOf(ExternalWriterRegistry)

    await createLiveSession(ctx, { id: SESSION, meta: { cwd: '/workspace' } })
    vi.spyOn(ctx.agents, 'resume').mockRejectedValue(new SessionAlreadyOwnedError(SESSION))
    const signal = new AbortController().signal
    // The initially empty registry changes nothing.
    await expectFailure(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), signal), 'session/writer-held')

    const delegate = vi.fn(() => ({ status: 'accepted' as const }))
    registry.register(delegate)
    await expect(controller.prompt(promptRequest([{ type: 'text', text: 'hello' }]), signal)).resolves.toEqual({ accepted: true })
    expect(delegate).toHaveBeenCalledWith({
      sessionId: SESSION,
      requestId: 'req-1',
      mode: 'queue',
      content: [{ type: 'text', text: 'hello' }],
    })
  })
})
