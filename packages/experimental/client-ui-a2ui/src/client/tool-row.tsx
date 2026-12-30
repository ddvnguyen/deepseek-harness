/**
 * `tool.call.toolview` row for the `a2ui_render` tool.
 *
 * The recorded call arguments carry the A2UI payload (`messages`, optional
 * `title`), so the row derives the surface from `block.args` at every stage.
 * While preparing or running it shows a compact status row; once settled it
 * renders the validated surface with the same action steering as a fence.
 * Invalid payloads and recorded tool errors show a readable diagnostic, and a
 * failed surface validation falls back to a note instead of throwing.
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { validateA2uiValue, type A2uiUserAction } from '../types.ts'
import { A2uiSurfaceView } from './surface.tsx'
import type { A2uiSteerFace } from './steer.ts'
import type {} from './locales.ts'
import css from './A2ui.module.css'

/** Row props: the tool call, locale copy and steering callback. */
export type A2uiToolRowProps =
  ToolCallViewProps
  & PropsLocale<'a2ui'>
  & InjectFace<A2uiSteerFace>

function resultError(block: Extract<ToolCallViewProps, { phase: 'result' }>['block']): string {
  if (!block.isError) return ''
  return block.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n')
}

/**
 * Render an `a2ui_render` call from its recorded arguments and result.
 * @param props - tool call stage data, locale and steering callback.
 * @returns the tool row, status, or interactive surface.
 */
export function A2uiToolRow(props: A2uiToolRowProps): ReactNode {
  const { block, phase, t, steer } = props
  const messages = block.args.value('messages')
  const title = block.args.text('title') ?? ''
  const [status, setStatus] = useState<{ tone: 'note' | 'error'; text: string } | null>(null)
  const validated = useMemo(() => validateA2uiValue(messages), [messages])

  /* jscpd:ignore-start -- tool-row mirrors fence's action-steering handler */
  const handleAction = useCallback((action: A2uiUserAction): void => {
    setStatus(null)
    void steer(action).then((result) => {
      if (!result.ok) {
        setStatus({ tone: 'error', text: `${t('steer.failed')}: ${result.message}` })
        return
      }
      setStatus({ tone: 'note', text: result.mode === 'steer' ? t('steer.steered') : t('steer.queued') })
    }).catch((failure: unknown) => {
      setStatus({ tone: 'error', text: `${t('steer.failed')}: ${failure instanceof Error ? failure.message : String(failure)}` })
    })
  }, [steer, t])
  const showError = useCallback((message: string): void => { setStatus({ tone: 'error', text: message }) }, [])
  /* jscpd:ignore-end */

  if (phase === 'preparing') {
    return <div data-tool="a2ui_render" data-state="preparing" className={css.status}>{t('tool.preparing')}</div>
  }
  if (phase === 'start') {
    return (
      <div data-tool="a2ui_render" data-state="running" className={css.status}>
        {title !== '' ? `${title} · ` : ''}{t('tool.running')}
      </div>
    )
  }
  const error = resultError(block)
  if (error !== '') {
    return (
      <div data-tool="a2ui_render" data-state="error" className={css.root}>
        <div className={css.statusError} role="alert">{error}</div>
      </div>
    )
  }
  if (!validated.ok) {
    return (
      <div data-tool="a2ui_render" data-state="invalid" className={css.root}>
        <div className={css.statusError} role="alert">{`${t('tool.invalid')}: ${validated.diagnosis.message}`}</div>
      </div>
    )
  }

  const statusFailed = status?.tone === 'error'
  const statusClass = statusFailed ? css.statusError : css.status
  const statusRole = statusFailed ? 'alert' : 'status'
  return (
    <div data-tool="a2ui_render" data-state="rendered" className={css.root}>
      {title !== '' ? <div className={css.caption}>{title}</div> : null}
      <A2uiSurfaceView
        payload={validated.payload}
        sourceKey={JSON.stringify(messages)}
        onAction={handleAction}
        onError={showError}
      />
      {/* jscpd:ignore-start -- tool-row mirrors fence's status line */}
      {status === null
        ? null
        : <div className={statusClass} role={statusRole}>{status.text}</div>}
      {/* jscpd:ignore-end */}
    </div>
  )
}
