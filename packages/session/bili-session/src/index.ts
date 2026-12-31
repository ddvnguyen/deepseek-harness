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
 *   session vetoes native compaction because bili owns compression for it —
 *   but only when `bili-native` is actually composed in this process. Without
 *   it, native compaction still runs for every session.
 * - OFF sessions lose the registered bili tools (`compress`, `decompress`,
 *   `acp_status`) through a scoped `tools.restrict({ deny })` on the Agent.
 *
 * @module @deepseek-ai/dsh-bili-session
 */

import { Context, Service } from '@deepseek-ai/cordis'
import zs from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-tools'
import { BILI_CONTEXT_TOOL_NAMES } from './tool-names.ts'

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
    /** Effective bili selection for Session observations: the recorded choice, or the lane default while the Session is blank. */
    biliContext: boolean
  }
}

/** Folded bili selection for one Session: absent until a selection event records a choice. */
interface BiliContextState {
  selected?: boolean | undefined
  locked: boolean
}

function createBiliContextProjectionDefinition(defaultEnabled: boolean) {
  return {
    key: 'biliContext',
    stateVersion: 2,
    stateSchema: z.object({ selected: z.boolean().optional(), locked: z.boolean() }),
    init: () => ({ locked: false }),
    apply: (state, event) => {
      if (event.type === 'bili-context/selected') return { ...state, selected: event.data.enabled }
      if (event.type === 'turn/start') return state.locked ? state : { ...state, locked: true }
      return state
    },
    wire: { viewSchema: z.boolean(), view: (state: BiliContextState) => state.selected ?? (!state.locked && defaultEnabled) },
  } satisfies ProjectionDefinition<'biliContext', BiliContextState>
}

/** Host-only gate state behind `selectionOf`/`isLocked`: the recorded selection
 *  (`null` until any selection event) and whether the first turn has started. */
interface BiliContextGateState {
  selected: boolean | null
  locked: boolean
}

/** Folded selection + first-turn lock for one Session; host-only, no client view. */
const biliContextGateDefinition = {
  key: 'biliContextGate',
  stateVersion: 1,
  stateSchema: z.object({ selected: z.boolean().nullable(), locked: z.boolean() }),
  init: (): BiliContextGateState => ({ selected: null, locked: false }),
  apply: (state: BiliContextGateState, event: SessionEvent): BiliContextGateState => {
    if (event.type === 'bili-context/selected') return { ...state, selected: event.data.enabled }
    if (event.type === 'turn/start') return state.locked ? state : { ...state, locked: true }
    return state
  },
} satisfies ProjectionDefinition<'biliContextGate', BiliContextGateState>

/** Service configuration. */
export interface Config {
  /**
   * Default bili selection for new Sessions. An ON default is recorded in the
   * log when the Agent is created, so it survives a later config change;
   * Sessions that started without a recorded selection stay off.
   */
  defaultEnabled?: boolean
}

/** Read face for the Loader entry list, used only to tell whether the
 *  `bili-native` entry is composed in this process. */
interface LoaderEntriesFace {
  entries: () => Iterable<{ id?: unknown; disabled?: unknown }>
}

/** Owner of the per-Session bili selection, its compaction veto, and its tool gating. */
export class BiliContextService extends Service {
  static inject = ['sessionProjections']

  /** Schemastery config schema; default preserves the historical off-by-default behavior. */
  static Config: zs<Config> = zs.object({
    defaultEnabled: zs.boolean().default(false),
  })

  private readonly defaultEnabled: boolean

  private gateHandle!: ProjectionHandle<BiliContextGateState>

  /** Live tool-restriction disposers, one per gated Agent. Re-selection lifts
   *  the previous restriction through its disposer before re-applying. */
  private readonly restrictionDisposers = new WeakMap<Agent, () => void>()

  /** Live Agents by Session id, so a blank-Session re-selection can re-apply
   *  tool gating to Agents created under the earlier choice. */
  private readonly agentsBySession = new Map<SessionId, Set<Agent>>()

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'biliContext')
    this.defaultEnabled = config.defaultEnabled ?? false
    ctx.on('compaction/veto', ({ session }, next) =>
      this.enabledFor(session) && this.biliNativeComposed() ? true : next())
    ctx.on('agent/created', ({ agent }) => { this.applyToAgent(agent) })
    ctx.on('agent/disposed', ({ agent }) => { this.untrackAgent(agent) })
  }

  /**
   * Whether `bili-native` (the billion-context interception entry) is
   * composed in this process. The Loader entry list is authoritative when a
   * Loader is mounted; without one (unit compositions), the registered bili
   * tools are the composition signal. Without `bili-native` nothing owns
   * compression for an ON Session, so native compaction must still run.
   * @returns `true` when the bili-native entry is present and not disabled.
   */
  private biliNativeComposed(): boolean {
    const loader = this.ctx.get('loader') as LoaderEntriesFace | undefined
    if (loader?.entries !== undefined) {
      try {
        for (const entry of loader.entries()) {
          if (entry.id === 'bili-native' && entry.disabled !== true) return true
        }
        return false
      } catch {
        return false
      }
    }
    return this.ctx.get('tools')?.get('compress') !== undefined
  }

  protected async [Service.init](): Promise<void> {
    // The client-facing projection registers for its snapshot view; host reads
    // (`selectionOf`/`isLocked`/`enabledFor`) go through the gate projection.
    await this.ctx.sessionProjections.register(createBiliContextProjectionDefinition(this.defaultEnabled))
    this.gateHandle = await this.ctx.sessionProjections.register(biliContextGateDefinition)
  }

  /**
   * Whether bili owns the named Session, by Session id — the read face for
   * `bili-native`. Unknown or unloaded Sessions read as off (the default).
   * @param sessionId - Session whose selection is requested.
   * @returns `true` when the Session's effective selection is on.
   */
  enabled(sessionId: SessionId): boolean {
    const session = this.ctx.get('sessions')?.get(sessionId)
    return session === undefined ? false : this.enabledFor(session)
  }

  /**
   * Whether bili owns the given Session, from its folded projection.
   * @param session - Session whose selection is requested.
   * @returns the Session's recorded selection; without one, the configured lane
   * default while the Session is blank and off once it has started.
   */
  enabledFor(session: Session): boolean {
    const { selected, locked } = this.gateHandle.stateOf(session)
    return selected ?? (!locked && this.defaultEnabled)
  }

  /**
   * The recorded selection for a Session, when its log carries one.
   * @param session - Session whose recorded selection is requested.
   * @returns the last-selected value, or `undefined` before any selection event.
   */
  selectionOf(session: Session): boolean | undefined {
    return this.gateHandle.stateOf(session).selected ?? undefined
  }

  /**
   * Whether the Session's selection is locked: its first turn has started.
   * @param session - Session to inspect.
   * @returns `true` once any `turn/start` exists in the Session log.
   */
  isLocked(session: Session): boolean {
    return this.gateHandle.stateOf(session).locked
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
      throw /* plain-error: bili selection locked after first turn */ new Error('bili-context: selection is locked after the first turn')
    }
    session.append('bili-context/selected', { enabled })
    // A blank Session may already carry a live Agent gated under the earlier
    // choice (created while OFF, toggled ON in the UI). Re-apply so each
    // selection lifts the previous restriction and re-denies when turning off.
    const agents = this.agentsBySession.get(session.id)
    if (agents !== undefined) {
      for (const agent of [...agents]) this.applyToAgent(agent)
    }
  }

  /**
   * Apply the Session's selection to a newly created Agent: a subagent child
   * inherits its parent Session's selection, a blank Session records an ON lane
   * default, and an OFF Session's Agent loses every registered bili tool. Called from `agent/created`;
   * exported for compositions that create Agents without that announcement.
   * @param agent - Agent whose Session selection governs its tools.
   */
  applyToAgent(agent: Agent): void {
    this.trackAgent(agent)
    this.inheritFromParent(agent)
    this.recordDefault(agent.session)
    // Lift any restriction from an earlier application first: re-selection
    // (OFF→ON) must make the bili tools usable again, and ON→OFF must deny
    // them anew. The stored disposer is the exact restriction to lift.
    this.restrictionDisposers.get(agent)?.()
    this.restrictionDisposers.delete(agent)
    if (this.enabledFor(agent.session)) return
    // A composition without the tools service in this Agent's scope has no
    // bili tools to deny; creation must not fail for their absence.
    if (agent.ctx.get('tools') === undefined) return
    const deny = BILI_CONTEXT_TOOL_NAMES.filter(
      name => agent.ctx.tools.get(name, agent) !== undefined,
    )
    if (deny.length > 0) {
      this.restrictionDisposers.set(agent, agent.ctx.tools.restrict({ deny: [...deny] }))
    }
  }

  /**
   * Record a live Agent under its Session id for later re-selection.
   * @param agent - Agent to track.
   */
  private trackAgent(agent: Agent): void {
    let agents = this.agentsBySession.get(agent.session.id)
    if (agents === undefined) {
      agents = new Set()
      this.agentsBySession.set(agent.session.id, agents)
    }
    agents.add(agent)
  }

  /**
   * Forget a disposed Agent and lift its tool restriction.
   * @param agent - Agent being disposed.
   */
  private untrackAgent(agent: Agent): void {
    const agents = this.agentsBySession.get(agent.session.id)
    if (agents !== undefined) {
      agents.delete(agent)
      if (agents.size === 0) this.agentsBySession.delete(agent.session.id)
    }
    this.restrictionDisposers.get(agent)?.()
    this.restrictionDisposers.delete(agent)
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
    if (!this.defaultEnabled && !this.hasSelection(parent) && !this.enabledFor(parent)) return
    child.append('bili-context/selected', { enabled: this.enabledFor(parent) })
  }

  /**
   * Make an ON lane default durable on a blank Session with no selection, so the
   * first turn does not change what the Session runs with.
   * @param session - Session whose Agent was just created.
   */
  private recordDefault(session: Session): void {
    if (!this.defaultEnabled || this.isLocked(session) || this.hasSelection(session)) return
    session.append('bili-context/selected', { enabled: true })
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
