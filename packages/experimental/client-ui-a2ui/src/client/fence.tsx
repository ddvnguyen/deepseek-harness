/**
 * Chat Markdown fence layer for settled ```a2ui blocks.
 *
 * Registered into the existing `conversation.chat.markdown.fence` HOC slot
 * keyed by language `a2ui`; the inner fallback is Chat's own `FenceCodeBlock`.
 * While streaming or when the envelope fails validation, the inner code block
 * renders unchanged (source fallback); only a settled, validated payload
 * mounts the A2UI surface. Buttons/forms in the surface steer the active
 * Session through the injected `steer` callback.
 */

import { useMemo, useState, type ReactNode } from 'react'
import type { HocShare, InjectFace, PropsLocale, PropsRuntime, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import { validateA2uiPayload, type A2uiUserAction } from '../types.ts'
import { A2uiSurfaceView } from './surface.tsx'
import type { A2uiSteerFace } from './steer.ts'
import type {} from './locales.ts'
import css from './A2ui.module.css'

/** Fence layer props: the fence, Chat's inner fallback and the steering face. */
export type A2uiFenceLayerProps =
  PropsRuntime<'conversation.chat.markdown.fence'>
  & HocShare<SlotMap['conversation.chat.markdown.fence']>
  & PropsLocale<'a2ui'>
  & InjectFace<A2uiSteerFace>

/**
 * Render a settled ```a2ui fence as an interactive surface, or the inner code
 * block while streaming or when the payload is invalid.
 * @param props - fence data, inner fallback, locale and steering callback.
 * @returns the surface or the fallback code block.
 */
export function A2uiFenceLayer({ code, streaming, children, steer, t }: A2uiFenceLayerProps): ReactNode {
  const validated = useMemo(() => validateA2uiPayload(code), [code])
  const [status, setStatus] = useState<{ tone: 'note' | 'error'; text: string } | null>(null)

  if (streaming || !validated.ok) return children

  /* jscpd:ignore-start -- fence and tool-row share the action-steering handler */
  const handleAction = (action: A2uiUserAction): void => {
    setStatus(null)
    void steer(action).then((result) => {
      if (!result.ok) {
        setStatus({ tone: 'error', text: `${t('steer.failed')}: ${result.message}` })
        return
      }
      setStatus({ tone: 'note', text: result.mode === 'steer' ? t('steer.steered') : t('steer.queued') })
    }).catch((error: unknown) => {
      setStatus({ tone: 'error', text: `${t('steer.failed')}: ${error instanceof Error ? error.message : String(error)}` })
    })
  }
  /* jscpd:ignore-end */

  return (
    <div className={css.root} data-a2ui-fence={t('fence.title')}>
      <A2uiSurfaceView
        payload={validated.payload}
        sourceKey={code}
        onAction={handleAction}
        onError={(message) => { setStatus({ tone: 'error', text: message }) }}
      />
      {/* jscpd:ignore-start -- fence and tool-row share the status line */}
      {status === null
        ? null
        : <div className={status.tone === 'error' ? css.statusError : css.status} role={status.tone === 'error' ? 'alert' : 'status'}>{status.text}</div>}
      {/* jscpd:ignore-end */}
    </div>
  )
}
