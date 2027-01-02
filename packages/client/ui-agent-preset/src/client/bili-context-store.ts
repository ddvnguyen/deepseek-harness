/**
 * New-session bili toggle controller: stages the next session's biliContext
 * and commits it to the blank session through `sessions.create`, which is the
 * host's only writable point for a selection before the first turn.
 *
 * The default is off. A stage survives until a blank session is current, then
 * clears; a session already carrying the staged value needs no write. After
 * the first turn the host refuses the write and the refusal is shown in place.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.sessions merge into this program.
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the `biliContext` projection merge into this program.
import type {} from '@deepseek-ai/dsh-bili-session/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Toggle snapshot. */
export interface BiliContextSeatState {
  /** The selection shown on the toggle; false until switched on. */
  enabled: boolean
  /** True while the host write is in flight. */
  busy: boolean
  /** Host refusal text, or null after a successful write. */
  error: string | null
}

const INITIAL: BiliContextSeatState = { enabled: false, busy: false, error: null }

/** One-shot choice shared while the new-session screen has no blank session. */
export interface BiliContextStage {
  /** Selection awaiting application; absence means no staged choice. */
  enabled: boolean | undefined
}

/** Stages and commits the next session's bili selection. */
export class BiliContextSeatController {
  /** Toggle snapshot the renderer subscribes to. */
  readonly store: SnapshotStore<BiliContextSeatState> = createSnapshotStore(INITIAL)

  constructor(
    private readonly ctx: ClientContext,
    /** The blank Session the hero is about to hand over to, when there is one. */
    private readonly currentSession: () => (Pick<SessionSummary, 'id' | 'blank' | 'projectionValues'> & { readonly cwd: string | undefined }) | undefined,
    private readonly staged: BiliContextStage = { enabled: undefined },
  ) {}

  private set(patch: Partial<BiliContextSeatState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /** Read the current blank Session's recorded selection, unless a pick is staged. */
  load(): void {
    const session = this.currentSession()
    const recorded = session?.projectionValues?.biliContext
    this.set({
      enabled: this.staged.enabled ?? (typeof recorded === 'boolean' ? recorded : false),
      error: null,
    })
    void this.apply()
  }

  /**
   * Stage a selection and commit it when a blank Session is current.
   * @param enabled - whether bili owns the next Session's traffic.
   * @returns the host refusal text, or undefined once the pick settled.
   */
  async select(enabled: boolean): Promise<string | undefined> {
    this.staged.enabled = enabled
    this.set({ enabled, error: null })
    return await this.apply()
  }

  /**
   * Commit the staged selection to the current blank Session, if any.
   * @returns this attempt's host refusal, or undefined when no write was needed.
   */
  async apply(): Promise<string | undefined> {
    if (this.store.getSnapshot().busy) return undefined
    const staged = this.staged.enabled
    const session = this.currentSession()
    if (staged === undefined || session === undefined || !session.blank) return undefined
    const recorded = session.projectionValues?.biliContext
    if (typeof recorded === 'boolean' && recorded === staged) {
      this.staged.enabled = undefined
      return undefined
    }
    this.staged.enabled = undefined
    this.set({ busy: true })
    try {
      // `cwd` keeps the reused blank Session in its workspace: create without
      // it would compare against the default cwd and refuse the reuse.
      await this.ctx.sessions.create({
        sessionId: session.id,
        ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
        biliContext: staged,
      })
      return undefined
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.set({ error: reason })
      return reason
    } finally {
      this.set({ busy: false })
    }
  }
}
