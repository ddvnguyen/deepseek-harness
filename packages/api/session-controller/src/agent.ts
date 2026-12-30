/** Agent activation, composition, and initial model route owned by API Session. */

import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, AgentSetup } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-bili-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'

/** Cold Session identity absent from persistence. */
export class ApiSessionNotFound extends Error {}

/** Session identity whose lifecycle belongs to subagent routing. */
export class ApiSessionSubagentOwnership extends Error {
  /** @param sessionId - identity reserved to subagent routing. */
  constructor(readonly sessionId: SessionId) {
    super(`session "${sessionId}" is a subagent session; use subagent delivery`)
  }
}

/** Explicit-id creation attempted to adopt a Session under another cwd. */
export class ApiSessionCwdConflict extends Error {
  constructor(
    readonly sessionId: SessionId,
    readonly requestedCwd: string,
    readonly existingCwd: string | undefined,
  ) {
    super(
      existingCwd === undefined
        ? `session "${sessionId}" records no cwd and cannot be adopted for "${requestedCwd}"`
        : `session "${sessionId}" belongs to "${existingCwd}", not "${requestedCwd}"`,
    )
  }
}

/** Reuse of a Session named an Agent preset while the deployment composes no preset roster. */
export class ApiSessionPresetConflict extends Error {
  constructor(
    readonly sessionId: SessionId,
    readonly requestedPreset: string,
  ) {
    super(`the deployment composes no agent preset roster, so session "${sessionId}" cannot run preset "${requestedPreset}"`)
  }
}

/** A blank Session chosen for reuse started a turn before this Host acquired its writer. */
class ApiSessionStartedSinceObserved extends Error {}

/** A create request tried to change the bili selection of a Session that has already started. */
export class ApiSessionBiliLocked extends Error {
  /** @param sessionId - Session whose bili selection is locked. @param requestedBiliContext - rejected selection. */
  constructor(
    readonly sessionId: SessionId,
    readonly requestedBiliContext: boolean,
  ) {
    super(`session "${sessionId}" has already started; its bili selection is locked`)
  }
}

/** A create request named a bili selection while no bili-session service is composed. */
export class ApiSessionBiliUnavailable extends Error {
  /** @param sessionId - Session that cannot record the requested selection. */
  constructor(readonly sessionId: SessionId) {
    super(`the deployment composes no bili-session service, so session "${sessionId}" cannot record a bili selection`)
  }
}

/** Placement and Agent preset for one Session created for a new conversation. */
export interface ApiSessionCreateRequest {
  /** Blank Session to reuse, or the identity of a new Session when none is stored under it. */
  readonly sessionId?: SessionId
  /** Directory the Session owns. */
  readonly cwd: string
  /** Preset the Session runs; the configured default when omitted. */
  readonly agentPreset?: string
  /** Bili selection recorded while the Session is blank; the recorded default (off) when omitted. */
  readonly biliContext?: boolean
  /**
   * Placement rule the caller owns, such as Workspace membership and archive state.
   * @param sessionId - existing Session named by the request.
   * @returns whether that Session may be reused.
   */
  readonly reusable: (sessionId: SessionId) => boolean
}

/** The Session one creation request created or reused. */
export interface ApiSessionCreated {
  /** Live Agent of the Session. */
  readonly agent: Agent
  /** Preset the Session ran when the request finished, before a later request for the same identity; absent without a roster. */
  readonly agentPreset: string | undefined
  /** Effective bili selection the Session ran with; undefined when no bili-session service is composed. */
  readonly biliContext: boolean | undefined
}

/** Resolved preset and pre-publication Agent setup for one create or resume. */
interface ApiSessionComposition {
  readonly agentPreset?: string
  /** Bili selection to record during setup on create paths; absent on resume. */
  readonly biliContext?: boolean
  readonly setup: AgentSetup
}

/** Failures produced while resolving one ordinary Session identity to its live Agent. */
export type ApiSessionAgentError = RemoteError<'session/not-found' | 'session/agent-busy' | 'session/writer-held' | 'gateway/internal'>

/** Result of resolving one ordinary Session identity to its live Agent. */
export type ApiSessionAgentResult =
  | { readonly agent: Agent }
  | { readonly error: ApiSessionAgentError }

/**
 * Test whether generic Session routing must leave an identity to subagent routing.
 * @param session - Attached or live Session whose origin is tested.
 * @returns whether subagent routing owns the Session identity.
 */
export function hasApiSessionSubagentOwner(session: Pick<Session, 'header'>): boolean {
  return session.header.origin === 'subagent'
}

/**
 * Build the stable caller-facing subagent ownership rejection.
 * @param sessionId - Session identity owned by subagent routing.
 * @returns a stable Session-domain failure.
 */
export function apiSessionSubagentOwnershipError(sessionId: SessionId): ApiSessionAgentError {
  return new RemoteError(
    'session/agent-busy',
    `session "${sessionId}" is owned by subagent routing`,
    { reason: 'use subagent delivery for this child session' },
  )
}

/** Configuration for idle agent eviction in {@link ApiSessionAgentController}. */
export interface ApiSessionAgentControllerOptions {
  /** Milliseconds an idle non-running agent may stay resident before disposal. */
  readonly idleTtlMs?: number
  /** Maximum number of resident agents to keep; least-recently-used idle agents are evicted first. */
  readonly maxActiveAgents?: number
}

const DEFAULT_IDLE_TTL_MS = 10 * 60 * 1000
const DEFAULT_MAX_ACTIVE_AGENTS = 64

interface HeldAgent {
  readonly handle: { readonly agent: Agent; dispose(): Promise<void> }
  lastUsed: number
}

/** Owns every operation that may create, resume, or configure a Web Agent. */
export class ApiSessionAgentController {
  private readonly ctx: Context
  private readonly resumes = new Map<SessionId, Promise<Agent>>()
  private readonly claims = new Map<SessionId, Promise<void>>()
  private readonly imageAdmissionChains = new WeakMap<Agent, Promise<void>>()
  private readonly held = new Map<SessionId, HeldAgent>()
  private readonly disposing = new Map<SessionId, Promise<void>>()
  readonly idleTtlMs: number
  readonly maxActiveAgents: number
  private sweepTimer: ReturnType<typeof setInterval> | undefined

  /** @param ctx - Host context carrying Agent, model, persistence, and Typert services. */
  constructor(ctx: Context, options: ApiSessionAgentControllerOptions = {}) {
    this.ctx = ctx
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS
    this.maxActiveAgents = options.maxActiveAgents ?? DEFAULT_MAX_ACTIVE_AGENTS
    const intervalMs = Math.max(1000, Math.min(this.idleTtlMs, 60000))
    this.sweepTimer = setInterval(() => { void this.evictIdle() }, intervalMs)
    this.sweepTimer.unref()
    ctx.effect(() => () => { void this.dispose() }, 'api-session: agent eviction sweep')
    ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => {
      this.held.delete(agent.id)
    })
    ctx.on('api-session/activity', (sessionId: SessionId) => {
      this.touch(sessionId)
    })
    ctx.on('agent/status', ({ agent, status }: { agent: Agent; status: string }) => {
      if (status === 'idle') this.touch(agent.id)
    })
  }

  /**
   * Configure Session and Agent lookups for Typert.
   */
  initialize(): void {
    const ctx = this.ctx
    ctx.typert.lookups.configure('agent', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent
    })
    ctx.typert.lookups.configure('session', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent.session
    })
    ctx.typert.contexts.configureHost('agent', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent.ctx
    })
  }

  /**
   * Resolve or resume one ordinary Session, deduplicating concurrent resumes.
   * @param sessionId - ordinary Session identity.
   * @returns the live Agent or a stable Session-domain failure.
   */
  async resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.resolve(sessionId)
  }

  /**
   * Resolve one ordinary Session from an already-retained exact observation.
   * @param observation - Host-owned observation whose preparation stays pinned through setup.
   * @returns the live Agent or a stable Session-domain failure.
   */
  async resolveObservedAgent(observation: SessionObservation): Promise<ApiSessionAgentResult> {
    return this.resolve(observation.header.id, observation)
  }

  private async resolve(
    sessionId: SessionId,
    observation?: SessionObservation,
  ): Promise<ApiSessionAgentResult> {
    // Wait for an in-flight disposal of this session so a concurrent prompt
    // does not race a resume against a dying agent.
    const disposing = this.disposing.get(sessionId)
    if (disposing !== undefined) await disposing.catch(() => {})

    const live = this.liveAgent(sessionId)
    if (live !== undefined) return live
    const attached = this.ctx.sessions.get(sessionId)
    if (attached !== undefined && hasApiSessionSubagentOwner(attached)) {
      return { error: apiSessionSubagentOwnershipError(sessionId) }
    }

    let resume = this.resumes.get(sessionId)
    if (resume === undefined) {
      resume = this.resume(sessionId, observation).finally(() => { this.resumes.delete(sessionId) })
      this.resumes.set(sessionId, resume)
    }
    try {
      const agent = await resume
      // A shared resume can publish an identity that subagent routing adopts
      // before every waiter observes it; apply the live ownership policy again.
      const published = this.liveAgent(sessionId)
      return published ?? { agent }
    } catch (error: unknown) {
      if (error instanceof ApiSessionNotFound) {
        return { error: new RemoteError('session/not-found', error.message, { sessionId }) }
      }
      if (error instanceof ApiSessionSubagentOwnership) {
        return { error: apiSessionSubagentOwnershipError(error.sessionId) }
      }
      const raced = this.liveAgent(sessionId)
      if (raced !== undefined) return raced
      const racedSession = this.ctx.sessions.get(sessionId)
      if (racedSession !== undefined && hasApiSessionSubagentOwner(racedSession)) {
        return { error: apiSessionSubagentOwnershipError(sessionId) }
      }
      if (error instanceof Error && error.name === 'SessionAlreadyOwnedError') {
        return { error: new RemoteError('session/writer-held', error.message, { sessionId }) }
      }
      return {
        error: new RemoteError(
          'gateway/internal',
          `resume failed for session "${sessionId}": ${String(error)}`,
          {},
        ),
      }
    }
  }

  /**
   * Create a Session for a new conversation, reusing the named blank Session
   * while it is still reusable. A reused Session runs the requested preset, or
   * the configured default when the request names none; the preset it recorded
   * is not resolved, and a change is logged as `agent-preset/selected` before
   * the Agent is published. A named Session that has started a turn, fails the
   * caller's placement rule, or is written by another owner stays unchanged,
   * and a new Session is created instead. Requests naming one identity run in
   * arrival order, including their preset resolution, and check the named
   * Session's directory and ownership before resolving the preset.
   * @param request - optional Session to reuse, directory, preset, and placement rule.
   * @returns the reused or created Session and the preset it ran when this request finished.
   * @throws ApiSessionCwdConflict when the named Session belongs to another directory.
   * @throws ApiSessionSubagentOwnership when subagent routing owns the named Session.
   * @throws RemoteError `agent-preset/not-found` or `agent-preset/invalid` for the requested or default preset.
   * @throws ApiSessionPresetConflict when no roster is composed and the request names a preset for a reused Session.
   */
  async createSession(request: ApiSessionCreateRequest): Promise<ApiSessionCreated> {
    const named = request.sessionId
    if (named === undefined) {
      const composition = await this.composeAgent(request.agentPreset, request.biliContext)
      return this.created(await this.createMinted(request.cwd, composition))
    }
    return this.inOrder(named, async () => this.created(await this.claim(named, request)))
  }

  /**
   * Read the current Agent preset from the Session projection.
   * @param session - live Session whose projection state is available.
   * @returns the current preset, or undefined without a preset service or recorded selection.
   */
  presetForSession(session: Session): string | undefined {
    return this.ctx.get('agentPresets')?.presetForSession(session) ?? undefined
  }

  /**
   * Serialize image admission and model selection for one Agent.
   * @param agent - live Agent that owns the serialization chain.
   * @param operation - asynchronous operation admitted after prior work settles.
   * @returns the operation result or rejection.
   */
  serializeImageAdmission<Value>(agent: Agent, operation: () => Promise<Value>): Promise<Value> {
    const result = (this.imageAdmissionChains.get(agent) ?? Promise.resolve()).then(operation)
    this.imageAdmissionChains.set(agent, result.then(() => undefined, () => undefined))
    return result
  }

  /**
   * Resolve the preset id and pre-publication Agent setup for a create or resume.
   * @param presetId - requested preset or the configured default when omitted.
   * @param biliContext - bili selection create paths record during setup; omitted on resume.
   * @returns the resolved preset identity and Agent setup callback.
   */
  async composeAgent(presetId: string | undefined, biliContext?: boolean): Promise<ApiSessionComposition> {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined) {
      return { ...(biliContext === undefined ? {} : { biliContext }), setup: (agentCtx) => { installModelSelection(agentCtx) } }
    }
    const resolvedId = (await presets.resolve(presetId)).id
    return {
      agentPreset: resolvedId,
      ...(biliContext === undefined ? {} : { biliContext }),
      setup: async (agentCtx) => {
        installModelSelection(agentCtx)
        await presets.mount(agentCtx, resolvedId)
      },
    }
  }

  private liveAgent(sessionId: SessionId): ApiSessionAgentResult | undefined {
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined) {
      this.held.delete(sessionId)
      return undefined
    }
    const held = this.held.get(sessionId)
    if (held !== undefined) held.lastUsed = Date.now()
    return hasApiSessionSubagentOwner(agent.session)
      ? { error: apiSessionSubagentOwnershipError(sessionId) }
      : { agent }
  }

  private async resume(sessionId: SessionId, supplied?: SessionObservation): Promise<Agent> {
    if (supplied !== undefined) return this.resumeObserved(sessionId, supplied)
    try {
      using observation = await this.ctx.sessionQuery.observeSession(sessionId)
      return await this.resumeObserved(sessionId, observation)
    } catch (error: unknown) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new ApiSessionNotFound(`session "${sessionId}" not found`)
      }
      throw error
    }
  }

  private async resumeObserved(
    sessionId: SessionId,
    observation: SessionObservation,
  ): Promise<Agent> {
    if (observation.header.id !== sessionId || observation.header.cwd === undefined) {
      throw new ApiSessionNotFound(`session "${sessionId}" not found`)
    }
    if (hasApiSessionSubagentOwner({ header: observation.header })) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    const composition = await this.composeAgent(this.presetForObservation(observation))
    const published = this.ctx.sessions.get(sessionId)
    if (published !== undefined && hasApiSessionSubagentOwner(published)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    const handle = await this.ctx.agents.resume({
      resumeSessionId: sessionId,
      agentOptions: this.agentOptions(),
      setup: composition.setup,
    })
    this.hold(sessionId, handle)
    return handle.agent
  }

  private async inOrder<Value>(sessionId: SessionId, operation: () => Promise<Value>): Promise<Value> {
    const result = (this.claims.get(sessionId) ?? Promise.resolve()).then(operation)
    const settled = result.then(() => undefined, () => undefined)
    this.claims.set(sessionId, settled)
    try {
      return await result
    } finally {
      if (this.claims.get(sessionId) === settled) this.claims.delete(sessionId)
    }
  }

  /** @returns the reused Session, a new Session under `sessionId` when none is stored, or a new Session under a minted identity. */
  private async claim(sessionId: SessionId, request: ApiSessionCreateRequest): Promise<Agent> {
    const attached = this.ctx.sessions.get(sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (attached !== undefined && hasApiSessionSubagentOwner(attached)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    if (live !== undefined) {
      if (live.session.header.cwd !== request.cwd) {
        throw new ApiSessionCwdConflict(live.id, request.cwd, live.session.header.cwd)
      }
      const composition = await this.composeAgent(request.agentPreset, request.biliContext)
      return await this.reuseLive(live, request, composition) ?? this.createMinted(request.cwd, composition)
    }
    let observation: SessionObservation
    try {
      observation = await this.ctx.sessionQuery.observeSession(sessionId)
    } catch (error: unknown) {
      if (!(error instanceof SessionQueryError) || error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error
      return this.createAgent(sessionId, request.cwd, await this.composeAgent(request.agentPreset, request.biliContext))
    }
    let reusable: boolean
    {
      using observed = observation
      if (hasApiSessionSubagentOwner({ header: observed.header })) {
        throw new ApiSessionSubagentOwnership(sessionId)
      }
      if (observed.header.cwd !== request.cwd) {
        throw new ApiSessionCwdConflict(sessionId, request.cwd, observed.header.cwd)
      }
      reusable = request.reusable(sessionId) && !observed.events.some(event => event.type === 'turn/start')
      if (!reusable && request.reusable(sessionId)) {
        this.assertBiliChangeAllowed(sessionId, observed.events.some(event => event.type === 'turn/start'), observedSelection(observed.events), request.biliContext)
      }
    }
    const composition = await this.composeAgent(request.agentPreset, request.biliContext)
    if (!reusable) return this.createMinted(request.cwd, composition)
    this.assertPresetApplicable(sessionId, request.agentPreset)
    try {
      const handle = await this.ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions: this.agentOptions(),
        setup: this.reuseSetup(
          composition,
          request.agentPreset === undefined && request.biliContext !== undefined,
        ),
      })
      this.hold(sessionId, handle)
      return handle.agent
    } catch (error: unknown) {
      if (error instanceof ApiSessionStartedSinceObserved) return this.createMinted(request.cwd, composition)
      if (!(error instanceof Error) || error.name !== 'SessionAlreadyOwnedError') throw error
      // Another resume in this process may hold the writer for the Agent it published.
      return this.ctx.agents.get(sessionId) === undefined
        ? this.createMinted(request.cwd, composition)
        : this.claim(sessionId, request)
    }
  }

  /** @returns the live blank Session under the requested preset, or undefined when it cannot be reused. */
  private async reuseLive(
    live: Agent,
    request: ApiSessionCreateRequest,
    composition: ApiSessionComposition,
  ): Promise<Agent | undefined> {
    if (!request.reusable(live.id) || !this.isBlank(live.session)) {
      if (request.reusable(live.id)) {
        this.assertBiliChangeAllowed(live.id, !this.isBlank(live.session), this.ctx.get('biliContext')?.selectionOf(live.session), request.biliContext)
      }
      return undefined
    }
    this.assertPresetApplicable(live.id, request.agentPreset)
    const current = this.presetForSession(live.session)
    const presets = this.ctx.get('agentPresets')
    // A bili-only write (preset omitted, biliContext present) must keep the
    // preset the blank Session already runs; resolving the default here
    // would silently reset the user's chosen preset on a toggle.
    const biliOnlyWrite = request.agentPreset === undefined && request.biliContext !== undefined
    const target = biliOnlyWrite ? current : composition.agentPreset
    if (presets !== undefined && target !== undefined && target !== current) {
      try {
        await presets.select(live, target)
      } catch (error: unknown) {
        if (remoteErrorOf(error)?.code !== 'agent-preset/locked') throw error
        return undefined
      }
    }
    this.applyBili(live, request.biliContext)
    return live
  }

  /** Setup that re-checks blankness under the acquired writer, then records a preset change before publication. */
  private reuseSetup(composition: ApiSessionComposition, keepCurrentPreset = false): AgentSetup {
    return async (agentCtx, agent) => {
      if (!this.isBlank(agent.session)) throw new ApiSessionStartedSinceObserved()
      const commit = await composition.setup(agentCtx, agent)
      // A bili-only write keeps the preset this Session already recorded
      // (mirrors reuseLive); the resolved default must not overwrite it.
      const target = keepCurrentPreset ? this.presetForSession(agent.session) : composition.agentPreset
      if (target !== undefined && this.presetForSession(agent.session) !== target) {
        agent.session.append('agent-preset/selected', { agentPreset: target })
      }
      this.applyBili(agent, composition.biliContext)
      return commit
    }
  }

  /** Whether no turn has started, by the predicate the preset registry's `select` enforces. */
  private isBlank(session: Session): boolean {
    const boundary = this.ctx.agents.turnBoundaryOf(session)
    return boundary.openTurnStartSeq === null && boundary.lastTurn === 0
  }

  /** Without a roster, reuse cannot apply a named preset. */
  private assertPresetApplicable(sessionId: SessionId, requested: string | undefined): void {
    if (requested === undefined || this.ctx.get('agentPresets') !== undefined) return
    throw new ApiSessionPresetConflict(sessionId, requested)
  }

  private created(agent: Agent): ApiSessionCreated {
    return {
      agent,
      agentPreset: this.presetForSession(agent.session),
      biliContext: this.ctx.get('biliContext')?.enabledFor(agent.session),
    }
  }

  private createMinted(cwd: string, composition: ApiSessionComposition): Promise<Agent> {
    return this.createAgent(brandString<SessionId>(`session-${randomUUID()}`), cwd, composition)
  }

  private async createAgent(sessionId: SessionId, cwd: string, composition: ApiSessionComposition): Promise<Agent> {
    try {
      await mkdir(cwd, { recursive: true })
    } catch (error: unknown) {
      throw new Error(`failed to ensure project directory "${cwd}": ${String(error)}`, { cause: error })
    }
    const handle = await this.ctx.agents.create({
      sessionId,
      agentOptions: this.agentOptions(),
      meta: {
        cwd,
        ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
      },
      setup: composition.biliContext === undefined
        ? composition.setup
        : async (agentCtx, agent) => {
          const commit = await composition.setup(agentCtx, agent)
          this.applyBili(agent, composition.biliContext)
          return commit
        },
    })
    this.hold(sessionId, handle)
    return handle.agent
  }

  /**
   * Record the requested bili selection on a blank Session during create setup.
   * @param agent - unpublished or live blank Agent receiving the selection.
   * @param requested - selection to record; no-op when omitted or already recorded.
   * @throws ApiSessionBiliUnavailable when no bili-session service is composed.
   * @throws ApiSessionBiliLocked when the Session has already started.
   */
  private applyBili(agent: Agent, requested: boolean | undefined): void {
    if (requested === undefined) return
    const bili = this.ctx.get('biliContext')
    if (bili === undefined) throw new ApiSessionBiliUnavailable(agent.id)
    if (bili.selectionOf(agent.session) === requested) return
    try {
      bili.select(agent.session, requested)
    } catch {
      throw new ApiSessionBiliLocked(agent.id, requested)
    }
  }

  /**
   * Reject changing a recorded bili selection on a Session that has started.
   * @param sessionId - Session named by the create request.
   * @param started - whether any turn has started in the Session.
   * @param recorded - recorded selection, or undefined when none exists.
   * @param requested - selection the request asked for.
   * @throws ApiSessionBiliLocked when the request would mutate a locked selection.
   */
  private assertBiliChangeAllowed(
    sessionId: SessionId,
    started: boolean,
    recorded: boolean | undefined,
    requested: boolean | undefined,
  ): void {
    if (started && requested !== undefined && recorded !== undefined && recorded !== requested) {
      throw new ApiSessionBiliLocked(sessionId, requested)
    }
  }

  private agentOptions(): AgentOptions {
    const defaults = this.ctx.agentDefaultModel
    // A Session that records no selection or request follows default changes.
    return {
      get provider() { return defaults.currentSelection().provider },
      get model() { return defaults.currentSelection().model },
      get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
    }
  }

  /**
   * Read the current Agent preset from an all-projections observation.
   * @param observation - exact Session observation carrying its projection snapshot.
   * @returns the current preset, or undefined when the capability is absent.
   */
  presetForObservation(observation: SessionObservation): string | undefined {
    if (observation.projections === undefined) {
      throw new Error('api-session: Agent activation requires a projected Session observation')
    }
    return observation.projections.values.agentPreset ?? undefined
  }

  /** Record a newly created/resumed handle and touch its activity. */
  hold(sessionId: SessionId, handle: { agent: Agent; dispose(): Promise<void> }): void {
    this.held.set(sessionId, { handle, lastUsed: Date.now() })
    this.touch(sessionId)
    void this.evictIdle()
  }

  /** Mark one resident agent as recently used. */
  touch(sessionId: SessionId): void {
    const held = this.held.get(sessionId)
    if (held !== undefined) held.lastUsed = Date.now()
  }

  /** Whether one identity is currently resident. */
  isHeld(sessionId: SessionId): boolean {
    return this.held.has(sessionId)
  }

  /** Number of resident agents currently held. */
  get activeAgentCount(): number {
    return this.held.size
  }

  /** Dispose one resident agent by identity. */
  async disposeAgent(sessionId: SessionId): Promise<void> {
    const held = this.held.get(sessionId)
    if (held === undefined) return
    await this.evictOne(sessionId, held)
  }

  /** Whether one agent is currently running or has pending work (must not be evicted). */
  private isEvictable(agent: Agent): boolean {
    try {
      if ((agent as { status?: string }).status === 'running') return false
    } catch {
      return false
    }
    try {
      if (this.hasPendingInboxWork(agent)) return false
    } catch (_inboxProbeFailed) {
      // An unreadable inbox means no queued work is discoverable; eviction may proceed.
    }
    try {
      if (this.hasOpenTurnBoundary(agent)) return false
    } catch (_turnBoundaryProbeFailed) {
      // An unreadable boundary yields no open turn; eviction may proceed.
    }
    // Unfinished background jobs owned by this session.
    try {
      if (this.hasRunningJobs(agent)) return false
    } catch (_jobsProbeFailed) {
      // Service absent or query failed: do not block eviction on a missing service.
    }
    // Live subagent children (resident in the subagent manager).
    try {
      if (this.hasActiveSubagentWork(agent)) return false
    } catch (_subagentsProbeFailed) {
      // Without the subagent manager no live children are tracked; eviction may proceed.
    }
    // Active user-question waits (projection active set).
    try {
      if (this.hasPendingUserQuestion(agent)) return false
    } catch (_userQuestionsProbeFailed) {
      // Without the user-questions service no active question is known; eviction may proceed.
    }
    return true
  }

  /** Whether one agent's inbox holds queued turn or step work. */
  private hasPendingInboxWork(agent: Agent): boolean {
    const inbox = (agent as { inbox?: { nextTurn?: readonly unknown[]; nextStep?: readonly unknown[] } }).inbox
    return inbox !== undefined
      && ((inbox.nextTurn?.length ?? 0) > 0 || (inbox.nextStep?.length ?? 0) > 0)
  }

  /** Whether one agent's session has an open turn boundary. */
  private hasOpenTurnBoundary(agent: Agent): boolean {
    return this.ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null
  }

  /** Whether background jobs owned by this agent's session are still running. */
  private hasRunningJobs(agent: Agent): boolean {
    const jobs = this.ctx.get('jobs') as
      { list(caller?: SessionId): readonly { status: string }[] } | undefined
    return jobs?.list(agent.session.id).some(j => j.status === 'running' || j.status === 'stopping') ?? false
  }

  /** Whether live subagent children are resident for this agent. */
  private hasActiveSubagentWork(agent: Agent): boolean {
    const subagents = this.ctx.get('subagents') as
      { hasActiveWork?(root: Agent): boolean } | undefined
    return subagents?.hasActiveWork?.(agent) ?? false
  }

  /** Whether an active user question waits on this agent. */
  private hasPendingUserQuestion(agent: Agent): boolean {
    const uq = this.ctx.get('userQuestions') as
      { hasActiveQuestion?(agent: Agent): boolean } | undefined
    return uq?.hasActiveQuestion?.(agent) ?? false
  }

  /**
   * Evict idle non-running agents that are past the idle TTL or above the LRU cap.
   * Running agents and agents with pending work are never evicted. Returns the number evicted.
   */
  async evictIdle(now: number = Date.now()): Promise<number> {
    let evicted = 0
    // TTL pass.
    for (const [sessionId, held] of [...this.held.entries()]) {
      if (now - held.lastUsed < this.idleTtlMs) continue
      if (!this.isEvictable(held.handle.agent)) continue
      if (this.resumes.has(sessionId) || this.claims.has(sessionId)) continue
      if (this.disposing.has(sessionId)) continue
      await this.evictOne(sessionId, held)
      evicted++
    }
    // LRU cap pass.
    while (this.held.size > this.maxActiveAgents) {
      const candidate = this.leastRecentlyUsedEvictable()
      if (candidate === undefined) break
      const held = this.held.get(candidate)
      if (held === undefined) break
      await this.evictOne(candidate, held)
      evicted++
    }
    return evicted
  }

  private leastRecentlyUsedEvictable(): SessionId | undefined {
    let oldest: { id: SessionId; lastUsed: number } | undefined
    for (const [id, held] of this.held) {
      if (!this.isEvictable(held.handle.agent)) continue
      if (this.resumes.has(id) || this.claims.has(id)) continue
      if (this.disposing.has(id)) continue
      if (oldest === undefined || held.lastUsed < oldest.lastUsed) {
        oldest = { id, lastUsed: held.lastUsed }
      }
    }
    return oldest?.id
  }

  private async evictOne(sessionId: SessionId, held: HeldAgent): Promise<void> {
    const existing = this.disposing.get(sessionId)
    if (existing !== undefined) {
      await existing.catch(() => {})
      return
    }
    const disposal = (async () => {
      this.held.delete(sessionId)
      try {
        await held.handle.dispose()
      } catch (_disposeFailed) {
        // Disposal is best-effort; the in-memory entry is already dropped.
      }
    })()
    this.disposing.set(sessionId, disposal)
    try {
      await disposal
    } finally {
      this.disposing.delete(sessionId)
    }
  }

  /** Stop the background eviction sweep and dispose all held agents. */
  async dispose(): Promise<void> {
    if (this.sweepTimer !== undefined) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = undefined
    }
    for (const [id] of [...this.held.entries()]) {
      const held = this.held.get(id)
      if (held === undefined) continue
      await this.evictOne(id, held)
    }
  }
}

/**
 * The last recorded bili selection in an observed log, when one exists.
 * @param events - observed Session events in log order.
 * @returns the last-selected value, or undefined before any selection event.
 */
function observedSelection(events: readonly SessionEvent[]): boolean | undefined {
  let selected: boolean | undefined
  for (const event of events) {
    if (event.type === 'bili-context/selected') selected = event.data.enabled
  }
  return selected
}
