/** Opt-in delegates that claim prompts for Sessions whose local writer is held elsewhere. */

import { type Context, Service } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PromptContentPart, SessionRequestId } from './types.ts'

/** Text-only prompt part offered to an external writer delegate. */
export type ExternalWriterTextPart = Extract<PromptContentPart, { readonly type: 'text' }>

/** One prompt offered to an external writer delegate. */
export interface ExternalWriterClaim {
  /** Session whose local writer is held by another owner. */
  readonly sessionId: SessionId
  /** Client-minted prompt identity, reusable as an idempotency key downstream. */
  readonly requestId: SessionRequestId
  /** Delivery mode the caller requested. */
  readonly mode: 'queue' | 'steer'
  /** Text-only prompt content; image and file parts never reach a delegate. */
  readonly content: readonly ExternalWriterTextPart[]
}

/** Outcome of offering one prompt to an external writer delegate. */
export type ExternalWriterClaimResult =
  | { readonly status: 'accepted' }
  | { readonly status: 'rejected'; readonly reason: string }
  | { readonly status: 'unclaimed' }

/**
 * Delegate a host plugin registers to claim prompts for Sessions it owns elsewhere.
 * @param claim - Session, prompt identity, mode, and text-only content.
 * @returns accepted when the delegate takes the prompt, rejected with a human-readable
 * reason when it refuses it, or unclaimed when the Session is not externally owned.
 */
export type ExternalWriterDelegate = (
  claim: ExternalWriterClaim,
) => ExternalWriterClaimResult | Promise<ExternalWriterClaimResult>

/**
 * Optional host registry of external writer delegates, provided as `ctx.externalWriters`
 * by the Session Controller, which registers an initially empty registry on init.
 *
 * A deployment without a registered delegate behaves exactly as before: a prompt for a
 * Session whose writer is held elsewhere fails with `session/writer-held`. A host plugin
 * that owns Sessions outside the local writer (for example a task runner holding the
 * writer in another process) registers a delegate to claim those prompts instead.
 */
export class ExternalWriterRegistry extends Service {
  private readonly delegates = new Set<ExternalWriterDelegate>()

  constructor(ctx: Context) {
    super(ctx, 'externalWriters')
  }

  /**
   * Register one delegate, consulted in registration order.
   * @param delegate - delegate consulted for prompts the local writer cannot admit.
   * @returns disposer removing the delegate; safe to call more than once.
   */
  register(delegate: ExternalWriterDelegate): () => void {
    this.delegates.add(delegate)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      this.delegates.delete(delegate)
    }
  }

  /**
   * Offer one claim to delegates in registration order.
   * @param claim - Session, prompt identity, mode, and text-only content.
   * @returns the first accepted or rejected outcome, or unclaimed when no delegate claims it.
   */
  async claim(claim: ExternalWriterClaim): Promise<ExternalWriterClaimResult> {
    // Snapshot so a delegate may dispose itself or another delegate while answering.
    for (const delegate of [...this.delegates]) {
      const outcome = await delegate(claim)
      if (outcome.status !== 'unclaimed') return outcome
    }
    return { status: 'unclaimed' }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional external writer delegates consulted on `session/writer-held`. */
    externalWriters: ExternalWriterRegistry
  }
}
