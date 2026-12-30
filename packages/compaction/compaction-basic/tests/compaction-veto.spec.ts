/**
 * Tests for the generic `compaction/veto` seam: a session-scoped compaction
 * owner can suppress native compaction-basic without patching the engine.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import LlmRuntime, {
  createMessage,
  createUserMessage,
  LlmAdapter,
} from '@deepseek-ai/dsh-llm'
import type { ContextFormed, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { type Session } from '@deepseek-ai/dsh-session-store'
import { createDetachedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SummarizationInput, SummaryResult } from '@deepseek-ai/dsh-compaction-basic/src/summarizer.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'veto-test': { kind: 'veto-test' } & ContextFormed
  }
}

const MODEL = 'veto-model'
const SIGNAL = new AbortController().signal

class ContextAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 1_000 },
    })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function createContext(): Context {
  const ctx = new Context()
  void new LlmRuntime(ctx)
  new MemorySessionDataService(ctx)
  new SessionStore(ctx)
  new SessionProjectionRegistry(ctx)
  void new TokenMeter(ctx)
  ctx.llm.registerAdapter([MODEL], new ContextAdapter())
  return ctx
}

/** Enough closed turns over a small window to exceed the compaction threshold. */
async function conversation(ctx: Context, id: string): Promise<Session> {
  const session = await createDetachedSession(ctx, { id: SessionId(id) })
  const text = 'older conversation history '.repeat(60)
  for (let turn = 1; turn <= 4; turn += 1) {
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${text} user ${turn}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', {
        header: { config: { provider: MODEL, model: MODEL } },
        reason: 'initial',
      })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `${text} assistant ${turn}` }],
        source: { kind: 'model', provider: MODEL, model: MODEL },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', { turn: 5 })
  return session
}

class TestCompactionEngine extends BasicCompactionEngine {
  calls = 0
  error: unknown

  override async summarize(
    _input: SummarizationInput,
    _agent: Agent,
    _signal?: AbortSignal,
  ): Promise<SummaryResult> {
    this.calls += 1
    if (this.error !== undefined) throw this.error
    return {
      summary: [{ type: 'text', text: 'checkpoint' }],
      provider: 'summary-provider',
      model: 'summary-model',
    }
  }
}

function service(ctx: Context): TestCompactionEngine {
  return new TestCompactionEngine(ctx, {
    auto: false,
    thresholdRatio: 0.5,
    retainTokens: 180,
    headroomTokens: 0,
    maxTokens: 8192,
    // The fixture's 1k-token window leaves a 375-token summary cap; keep the
    // required minimum below it so the engine accepts the policy.
    minSummaryTokens: 64,
  })
}

function agent(session: Session): Agent {
  return { session } as Pick<Agent, 'session'> as Agent
}

describe('compaction/veto', () => {
  it('defaults to false when no listener is registered', async () => {
    const ctx = createContext()
    expect(ctx.waterfall('compaction/veto', { session: await conversation(ctx, 'no-listener') }, () => false))
      .toBe(false)
  })

  it('vetoes only the named session and defers for all others', async () => {
    const ctx = createContext()
    const vetoed = await conversation(ctx, 'veto-on')
    ctx.on('compaction/veto', ({ session }, next) => session === vetoed ? true : next())
    expect(ctx.waterfall('compaction/veto', { session: vetoed }, () => false)).toBe(true)
    expect(ctx.waterfall('compaction/veto', { session: await conversation(ctx, 'veto-off') }, () => false))
      .toBe(false)
  })

  it('skips automatic pressure compaction for a vetoed session without summarizing', async () => {
    const ctx = createContext()
    const compact = service(ctx)
    const session = await conversation(ctx, 'auto-veto')
    ctx.on('compaction/veto', ({ session: target }, next) => target === session ? true : next())
    const generation = session.surface.replaceGeneration

    await expect(compact.compactIfNeeded(agent(session), 'pressure', SIGNAL)).resolves.toBeNull()
    expect(compact.calls).toBe(0)
    expect(session.surface.replaceGeneration).toBe(generation)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/start')).toBe(false)
  })

  it('skips context-overflow recovery for a vetoed session', async () => {
    const ctx = createContext()
    const compact = service(ctx)
    const session = await conversation(ctx, 'overflow-veto')
    ctx.on('compaction/veto', ({ session: target }, next) => target === session ? true : next())
    const generation = session.surface.replaceGeneration

    await expect(compact.compactIfNeeded(agent(session), 'context-overflow', SIGNAL)).resolves.toBeNull()
    expect(compact.calls).toBe(0)
    expect(session.surface.replaceGeneration).toBe(generation)
  })

  it('skips manual /compact for a vetoed session without entering runMaintenance', async () => {
    const ctx = createContext()
    const compact = service(ctx)
    const session = await conversation(ctx, 'manual-veto')
    ctx.on('compaction/veto', ({ session: target }, next) => target === session ? true : next())

    // The fake agent has no runMaintenance; an early veto return proves the
    // engine never entered the manual compaction transaction.
    await expect(compact.compactNow(agent(session), SIGNAL)).resolves.toBeNull()
    expect(compact.calls).toBe(0)
  })

  it('still enters compaction when nobody vetoes it', async () => {
    const ctx = createContext()
    const compact = service(ctx)
    compact.error = new Error('summarizer reached')
    const session = await conversation(ctx, 'native')
    await expect(compact.compactIfNeeded(agent(session), 'pressure', SIGNAL))
      .rejects.toThrow('summarizer reached')
    expect(compact.calls).toBe(1)
  })
})
