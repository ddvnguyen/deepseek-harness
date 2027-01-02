/** Shared polite and assertive live-region announcer for screen readers. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import css from './LiveAnnouncer.module.css'

/** ARIA live-region politeness level. */
export type LivePoliteness = 'polite' | 'assertive'

/** Imperative interface exposed by {@link useLiveAnnouncer}. */
export interface LiveAnnouncerHandle {
  /**
   * Queue a message for assistive technologies on the polite or assertive region.
   * Clears and re-queues on the next timer tick so repeated identical messages announce reliably.
   * @param message - Localized announcement text; blank strings are ignored.
   * @param politeness - Live-region politeness level; defaults to `'polite'`.
   */
  readonly announce: (message: string, politeness?: LivePoliteness) => void
  /**
   * Clear queued and active announcements immediately.
   * @param politeness - Optional channel to clear; clears both channels when omitted.
   */
  readonly clear: (politeness?: LivePoliteness) => void
}

/** Props for {@link LiveAnnouncer}. */
export interface LiveAnnouncerProps {
  /** Descendant tree that can publish announcements through {@link useLiveAnnouncer}. */
  readonly children: ReactNode
}

/** Props for {@link StatusRegion}. */
export interface StatusRegionProps {
  /** Localized status message exposed only to assistive technologies. */
  readonly children: ReactNode
  /** Live-region politeness level; defaults to `'polite'`. */
  readonly politeness?: LivePoliteness
  /** Whether assistive technologies read the whole region on change; defaults to `true`. */
  readonly atomic?: boolean
}

const NOOP_ANNOUNCER: LiveAnnouncerHandle = {
  announce: () => {},
  clear: () => {},
}

const LiveAnnouncerContext = createContext<LiveAnnouncerHandle | null>(null)

/**
 * Mount persistent visually hidden polite and assertive live regions for descendants.
 * Nested instances reuse the enclosing regions so the document keeps one pair per tree.
 * @param props - Child subtree.
 * @returns The children accompanied by persistent polite and assertive live regions.
 */
export function LiveAnnouncer({ children }: LiveAnnouncerProps): ReactNode {
  const parent = useContext(LiveAnnouncerContext)
  if (parent !== null) return <>{children}</>
  return <LiveAnnouncerRoot>{children}</LiveAnnouncerRoot>
}

function LiveAnnouncerRoot({ children }: LiveAnnouncerProps): ReactNode {
  const [polite, setPolite] = useState('')
  const [assertive, setAssertive] = useState('')
  const timers = useRef<Record<LivePoliteness, ReturnType<typeof setTimeout> | null>>({
    polite: null,
    assertive: null,
  })

  const cancelTimer = useCallback((channel: LivePoliteness): void => {
    const active = timers.current[channel]
    if (active === null) return
    clearTimeout(active)
    timers.current[channel] = null
  }, [])

  const clear = useCallback((politeness?: LivePoliteness): void => {
    if (politeness === undefined || politeness === 'polite') {
      cancelTimer('polite')
      setPolite('')
    }
    if (politeness === undefined || politeness === 'assertive') {
      cancelTimer('assertive')
      setAssertive('')
    }
  }, [cancelTimer])

  const announce = useCallback((message: string, politeness: LivePoliteness = 'polite'): void => {
    const normalized = message.trim()
    if (normalized === '') return
    cancelTimer(politeness)
    const setChannel = politeness === 'assertive' ? setAssertive : setPolite
    // Clear synchronously then re-apply on the next macrotask so identical
    // consecutive messages still trigger a fresh accessibility-tree update.
    setChannel('')
    timers.current[politeness] = setTimeout(() => {
      timers.current[politeness] = null
      setChannel(normalized)
    }, 0)
  }, [cancelTimer])

  useEffect(() => () => {
    cancelTimer('polite')
    cancelTimer('assertive')
  }, [cancelTimer])

  const handle = useMemo<LiveAnnouncerHandle>(() => ({ announce, clear }), [announce, clear])

  return (
    <LiveAnnouncerContext.Provider value={handle}>
      {children}
      <div
        className={css.visuallyHidden}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-live-announcer="polite"
      >
        {polite}
      </div>
      <div
        className={css.visuallyHidden}
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-live-announcer="assertive"
      >
        {assertive}
      </div>
    </LiveAnnouncerContext.Provider>
  )
}

/**
 * Read the nearest {@link LiveAnnouncer} handle.
 * @returns Live announcer controls, or a no-op handle when rendered outside a provider.
 */
export function useLiveAnnouncer(): LiveAnnouncerHandle {
  return useContext(LiveAnnouncerContext) ?? NOOP_ANNOUNCER
}

/**
 * Declarative visually hidden live region for status or alert copy.
 * @param props - Localized status content and optional politeness/atomic settings.
 * @returns A visually hidden live-region span.
 */
export function StatusRegion({
  children,
  politeness = 'polite',
  atomic = true,
}: StatusRegionProps): ReactNode {
  return (
    <span
      className={css.visuallyHidden}
      role={politeness === 'assertive' ? 'alert' : 'status'}
      aria-live={politeness}
      aria-atomic={atomic}
    >
      {children}
    </span>
  )
}
