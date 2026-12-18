/**
 * A2UI surface host: owns one MessageProcessor per settled payload.
 *
 * Strict validation runs at message processing as the second enforcement
 * layer behind the envelope allowlist in schema.ts: unknown components,
 * orphan subtrees, dangling child refs and a missing root are processing
 * errors, so the host reports a diagnostic and renders nothing. User actions
 * are forwarded through `onAction`; no AgentFunction caller is installed, so
 * `functionCall` actions cannot reach any remote execution path.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { A2uiSurface } from '@a2ui/react'
import {
  MessageProcessor,
  STRICT_VALIDATION,
  type ActionPayload,
} from '@a2ui/web_core'
import type { A2uiUserAction, ValidatedA2uiPayload } from '../schema.ts'
import { trustedA2uiCatalog } from './catalog.tsx'
import css from './A2ui.module.css'

type Processor = MessageProcessor

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message
  return String(error)
}

function toUserAction(payload: ActionPayload): A2uiUserAction {
  const action: A2uiUserAction = {
    name: payload.name,
    surfaceId: payload.surfaceId,
    sourceComponentId: payload.sourceComponentId,
    timestamp: payload.timestamp,
    context: payload.context,
  }
  return payload.userMessage !== undefined && payload.userMessage.length > 0
    ? { ...action, userMessage: payload.userMessage }
    : action
}

function buildProcessor(
  payload: ValidatedA2uiPayload,
  onAction: (action: A2uiUserAction) => void,
  onError: (message: string) => void,
): Processor {
  const processor = new MessageProcessor([trustedA2uiCatalog], undefined, {
    version: '1.0',
    validationConfig: STRICT_VALIDATION,
  })
  processor.model.onAction.subscribe((action) => { onAction(toUserAction(action)) })
  processor.model.onError.subscribe((error) => { onError(`${error.code}: ${error.message}`) })
  processor.processMessages(payload.messages)
  return processor
}

/** Props of the rendered surface host. */
export interface A2uiSurfaceViewProps {
  /** Validated payload from the envelope gate. */
  readonly payload: ValidatedA2uiPayload
  /** Stable memo key for the payload (`body` or serialized messages). */
  readonly sourceKey: string
  readonly onAction?: ((action: A2uiUserAction) => void) | undefined
  readonly onError?: ((message: string) => void) | undefined
}

/**
 * Render every surface produced by one validated payload.
 * @param props - payload, memo key and action/error callbacks.
 * @returns the surfaces, or null while the processor builds.
 */
export function A2uiSurfaceView({ payload, sourceKey, onAction, onError }: A2uiSurfaceViewProps): ReactNode {
  const [processor, setProcessor] = useState<Processor | null>(null)
  const actionRef = useRef(onAction)
  const errorRef = useRef(onError)
  actionRef.current = onAction
  errorRef.current = onError

  useEffect(() => {
    let next: Processor | null = null
    try {
      next = buildProcessor(
        payload,
        (action) => { actionRef.current?.(action) },
        (message) => { errorRef.current?.(message) },
      )
      if (next.model.surfacesMap.size === 0) {
        next.dispose()
        next = null
        errorRef.current?.('a2ui payload produced no renderable surface')
      }
    } catch (error) {
      next?.dispose()
      next = null
      errorRef.current?.(`a2ui payload rejected by strict validation: ${describeError(error)}`)
    }
    setProcessor(next)
    return () => { next?.dispose() }
    // Settled payload: rebuild only when the source key changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey])

  if (processor === null) return null
  const surfaces = Array.from(processor.model.surfacesMap.values())
  if (surfaces.length === 0) return null
  return (
    <div className={css.root} data-a2ui-surface="">
      {surfaces.map(surface => (
        <div key={surface.id} className={css.surface}>
          <A2uiSurface surface={surface as unknown as Parameters<typeof A2uiSurface>[0]['surface']} />
        </div>
      ))}
    </div>
  )
}
