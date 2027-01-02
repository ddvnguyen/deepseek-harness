/**
 * Pure types of the bili-session domain: the ONE home of the
 * `bili-context/selected` Session event and `biliContext` projection-key
 * declarations, free of this package's host-side value imports (cordis,
 * schemastery, zod).
 *
 * @module @deepseek-ai/dsh-bili-session/types
 */

// Marks this file a module so the declarations below AUGMENT the tables
// instead of declaring ambient modules.
export {}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The bili-context selection chosen for this Session, committed while
     * the Session is still blank. The last such event before the first turn
     * wins; the fold defaults to `false` (off) with no event.
     */
    'bili-context/selected': {
      /** Whether billion-context owns this Session's model traffic. */
      enabled: boolean
    }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Effective bili selection for Session observations: the recorded choice, or the lane default while the Session is blank. */
    biliContext: boolean
  }
}
