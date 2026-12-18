/**
 * Route one A2UI userAction into the Session Inbox.
 *
 * The real call path is the browser Session Controller (`ctx.sessions`,
 * provided by `@deepseek-ai/dsh-api-session-controller/client`):
 * `sessions.binding(sessionId).session.prompt(content, mode)`, which sends the
 * Session Controller's `session.prompt` Remote command. The Host writes the
 * message into the Session log/Inbox — durable across reload because the
 * browser holds no pending state: `mode: 'steer'` interrupts the running turn
 * (the Host queues it into the next-step inbox), while an idle Session takes
 * `mode: 'queue'`, which starts a new turn. With no retained binding (session
 * closed/not yet open) steering is refused with a visible message and nothing
 * is queued; the caller can reopen the Session and click again.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { formatA2uiUserAction, type A2uiUserAction } from '../schema.ts'

/** Outcome reported by the A2UI surface below the control after a click. */
export type A2uiSteerResult =
  | { readonly ok: true; readonly mode: 'steer' | 'queue' }
  | { readonly ok: false; readonly message: string }

/** Injected steering face of an A2UI fence layer or tool row. */
export interface A2uiSteerFace {
  readonly steer: (action: A2uiUserAction) => Promise<A2uiSteerResult>
}

/**
 * Send one A2UI userAction to the Session as a durable prompt.
 * @param ctx - client plugin context carrying `sessions`.
 * @param sessionId - Session the surface belongs to.
 * @param action - dispatched A2UI action.
 * @returns delivery mode, or a readable failure.
 */
export async function steerSession(
  ctx: Context,
  sessionId: SessionId,
  action: A2uiUserAction,
): Promise<A2uiSteerResult> {
  const session = ctx.sessions.binding(sessionId)?.session
  if (session === undefined) {
    return { ok: false, message: 'This session is not open. Reopen it and try again.' }
  }
  const mode = session.getSnapshot().running ? 'steer' : 'queue'
  try {
    const result = await session.prompt([{ type: 'text', text: formatA2uiUserAction(action) }], mode)
    return result.ok ? { ok: true, mode } : { ok: false, message: result.error.message }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
