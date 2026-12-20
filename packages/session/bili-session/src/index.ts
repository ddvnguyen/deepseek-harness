/**
 * Per-conversation billion-context (bili) selection for DeepSeek Harness.
 *
 * One sticky, default-off choice per Session, durable in the Session log as
 * `bili-context/selected` events and folded by the `biliContext` projection.
 * The selection is writable only while the Session is blank (before its first
 * `turn/start`); resume, restart, and fork reads replay the log, so the value
 * survives every transport. A subagent child whose Session records a parent
 * inherits the parent's selection at Agent creation.
 *
 * Consumers:
 * - `bili-native` (billion-context) reads {@link BiliContextService.enabled}
 *   by Session id to bypass its interception for OFF sessions.
 * - `compaction-basic` asks the generic `compaction/veto` waterfall; an ON
 *   session vetoes native compaction because bili owns compression for it.
 * - OFF sessions lose the registered bili tools (`compress`, `decompress`,
 *   `acp_status`) through a scoped `tools.restrict({ deny })` on the Agent.
 *
 * @module @deepseek-ai/dsh-bili-session
 */

import { Context, Service } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-tools'

declare module '@deepseek-ai/cordis' {
  interface Context {
    biliContext: BiliContextService
  }
}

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
    /** Recorded bili selection for Session observations; `false` until selected on. */
    biliContext: boolean
  }
}

/**
 * Global tool names the billion-context plugin registers. OFF sessions deny
 * exactly the subset of these names registered at Agent creation.
 */
export const BILI_CONTEXT_TOOL_NAMES = ['compress', 'decompress', 'acp_status'] as const

/** Folded bili selection for one Session: `false` until a selection event turns it on. */
const biliContextProjectionDefinition = {
  key: 'biliContext',
  stateVersion: 1,
  stateSchema: z.boolean(),
  init: () => false,
  apply: (state: boolean, event: SessionEvent) => event.type === 'bili-context/selected' ? event.data.enabled : state,
  wire: { viewSchema: z.boolean(), view: (state: boolean) => state },
} satisfies ProjectionDefinition<'biliContext', boolean>

/** Owner of the per-Session bili selection, its compaction veto, and its tool gating. */
export class BiliContextService extends Service {
  static inject = ['sessionProjections']

  private projectionHandle!: ProjectionHandle<boolean>

  constructor(ctx: Context) {
    super(ctx, 'biliContext')
    ctx.on('compaction/veto', ({ session }, next) =>
      this.enabledFor(session) ? true : next())
    ctx.on('agent/created', ({ agent }) => { this.applyToAgent(agent) })
  }

  protected async [Service.init](): Promise<void> {
    this.projectionHandle = await this.ctx.sessionProjections.register(biliContextProjectionDefinition)
  }

  /**
   * Whether bili owns the named Session, by Session id — the read face for
   * `bili-native`. Unknown or unloaded Sessions read as off (the default).
   * @param sessionId - Session whose selection is requested.
   * @returns `true` only when the Session's log selects bili on.
   */
  enabled(sessionId: SessionId): boolean {
    const session = this.ctx.get('sessions')?.get(sessionId)
    return session === undefined ? false : this.enabledFor(session)
  }

  /**
   * Whether bili owns the given Session, from its folded projection.
   * @param session - Session whose selection is requested.
   * @returns the Session's recorded selection, defaulting to off.
   */
  enabledFor(session: Session): boolean {
    return this.projectionHandle.stateOf(session)
  }

  /**
   * The recorded selection for a Session, when its log carries one.
   * @param session - Session whose recorded selection is requested.
   * @returns the last-selected value, or `undefined` before any selection event.
   */
  selectionOf(session: Session): boolean | undefined {
    let selected: boolean | undefined
    for (const event of session.snapshotEvents()) {
      if (event.type === 'bili-context/selected') selected = event.data.enabled
    }
    return selected
  }

  /**
   * Whether the Session's selection is locked: its first turn has started.
   * @param session - Session to inspect.
   * @returns `true` once any `turn/start` exists in the Session log.
   */
  isLocked(session: Session): boolean {
    return session.snapshotEvents().some(event => event.type === 'turn/start')
  }

  /**
   * Record the bili selection for a blank Session. The choice is appended to
   * the Session log and folded immediately; a later call while the Session is
   * still blank supersedes it (last wins).
   * @param session - blank Session receiving the selection.
   * @param enabled - whether bili owns this Session.
   * @throws when the Session's first turn has already started.
   */
  select(session: Session, enabled: boolean): void {
    if (this.isLocked(session)) {
      throw new Error('bili-context: selection is locked after the first turn')
    }
    session.append('bili-context/selected', { enabled })
  }

  /**
   * Apply the Session's selection to a newly created Agent: a subagent child
   * inherits its parent Session's explicit selection, and an OFF Session's
   * Agent loses every registered bili tool. Called from `agent/created`;
   * exported for compositions that create Agents without that announcement.
   * @param agent - Agent whose Session selection governs its tools.
   */
  applyToAgent(agent: Agent): void {
    this.inheritFromParent(agent)
    if (this.enabledFor(agent.session)) return
    // A composition without the tools service in this Agent's scope has no
    // bili tools to deny; creation must not fail for their absence.
    if (agent.ctx.get('tools') === undefined) return
    const deny = BILI_CONTEXT_TOOL_NAMES.filter(
      name => agent.ctx.tools.get(name, agent) !== undefined,
    )
    if (deny.length > 0) agent.ctx.tools.restrict({ deny: [...deny] })
  }

  /**
   * Append the parent Session's selection to a blank child Session that has
   * none, so subagents inherit the parent's choice durably. Forks need no
   * copy: their inherited log prefix already carries the selection events.
   * @param agent - Agent whose Session may inherit.
   */
  private inheritFromParent(agent: Agent): void {
    const child = agent.session
    const parentId = child.header.parentSession
    if (parentId === undefined || this.isLocked(child) || this.hasSelection(child)) return
    const parent = this.ctx.get('sessions')?.get(parentId)
    if (parent === undefined) return
    if (!this.hasSelection(parent) && !this.enabledFor(parent)) return
    child.append('bili-context/selected', { enabled: this.enabledFor(parent) })
  }

  /**
   * Whether the Session log already records any bili selection.
   * @param session - Session to inspect.
   * @returns `true` when a `bili-context/selected` event exists.
   */
  private hasSelection(session: Session): boolean {
    return this.selectionOf(session) !== undefined
  }
}

export default BiliContextService
