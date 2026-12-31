/**
 * Register the A2UI browser surface: locale dictionary, the `a2ui` Markdown
 * fence layer and the `a2ui_render` tool row. Both registrations receive a
 * per-session `steer` callback closed over `ctx.sessions`.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { A2uiFenceLayer } from './fence.tsx'
import { A2uiToolRow } from './tool-row.tsx'
import { steerSession, type A2uiSteerFace } from './steer.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'

/** Services required by the browser half. */
export const inject = ['slots', 'locale', 'sessions']

/** Locale namespace owned by this plugin. */
const NS = 'a2ui'

/**
 * Apply the A2UI browser plugin.
 * @param ctx - client plugin context.
 */
export function registerA2ui(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }), 'a2ui: locale')
  const steering = (sessionId: SessionId): A2uiSteerFace => ({
    steer: action => steerSession(ctx, sessionId, action),
  })
  ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
    name: 'conversation.chat.markdown.fence',
    key: 'a2ui',
    id: '@deepseek-ai/dsh-client-ui-a2ui/fence/a2ui',
    locale: NS,
    inject: steering,
  }, A2uiFenceLayer))
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: 'a2ui_render',
    locale: NS,
    inject: steering,
  }, A2uiToolRow))
}
