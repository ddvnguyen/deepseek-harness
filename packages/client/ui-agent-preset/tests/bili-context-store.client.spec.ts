import { describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the `biliContext` projection merge into this program.
import type {} from '@deepseek-ai/dsh-bili-session'
import { BiliContextSeatController } from '../src/client/bili-context-store.ts'

type Summary = Pick<SessionSummary, 'id' | 'blank' | 'projectionValues'> & { readonly cwd: string | undefined }

function fixture(recorded?: boolean) {
  const session: Summary = {
    id: 'blank' as SessionSummary['id'],
    blank: true,
    cwd: '/work',
    projectionValues: recorded === undefined ? {} : { biliContext: recorded },
  }
  const create = vi.fn(async (_request: unknown) => session.id)
  const ctx = { sessions: { create } }
  const controller = new BiliContextSeatController(ctx as never, () => session)
  return { controller, create, state: () => controller.store.getSnapshot() }
}

describe('the new-session bili controller', () => {
  it('defaults off and reads a recorded selection', () => {
    const absent = fixture()
    absent.controller.load()
    expect(absent.state().enabled).toBe(false)
    expect(absent.create).not.toHaveBeenCalled()

    const recorded = fixture(true)
    recorded.controller.load()
    expect(recorded.state().enabled).toBe(true)
    expect(recorded.create).not.toHaveBeenCalled()
  })

  it('commits a staged selection to the blank session with its cwd', async () => {
    const { controller, create, state } = fixture()
    expect(await controller.select(true)).toBeUndefined()
    expect(create).toHaveBeenCalledWith({ sessionId: 'blank', cwd: '/work', biliContext: true })
    expect(state()).toMatchObject({ enabled: true, busy: false, error: null })
  })

  it('skips a write when the session already carries the staged value', async () => {
    const { controller, create } = fixture(true)
    expect(await controller.select(true)).toBeUndefined()
    expect(create).not.toHaveBeenCalled()
  })

  it('shows a host refusal without losing the shown choice', async () => {
    const { controller, create, state } = fixture()
    create.mockRejectedValueOnce(new Error('bili-context/locked'))
    expect(await controller.select(true)).toBe('bili-context/locked')
    expect(state()).toMatchObject({ enabled: true, busy: false, error: 'bili-context/locked' })
  })

  it('does not write while no blank session is current', async () => {
    const create = vi.fn(async (_request: unknown) => 'blank')
    const controller = new BiliContextSeatController(
      { sessions: { create } } as never,
      () => undefined,
    )
    expect(await controller.select(true)).toBeUndefined()
    expect(create).not.toHaveBeenCalled()
    // A stage survives until a blank session appears.
    const session: Summary = { id: 'blank' as SessionSummary['id'], blank: true, cwd: '/work' }
    const arriving = new BiliContextSeatController(
      { sessions: { create } } as never,
      () => session,
      { enabled: true },
    )
    expect(await arriving.apply()).toBeUndefined()
    expect(create).toHaveBeenCalledWith({ sessionId: 'blank', cwd: '/work', biliContext: true })
  })
})
