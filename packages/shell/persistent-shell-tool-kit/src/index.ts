/**
 * Shared parameterized runtime for owner-scoped persistent shell tools over
 * `ctx.terminals`. Owns the session registry, polling loop, scrollback
 * retention, and reset contract; each thin plugin supplies only its shell
 * dialect (quoting, wrapping, marker prefixes, timeout codes, echo stripping,
 * init command, and messages).
 * @module @deepseek-ai/dsh-persistent-shell-tool-kit
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { truncateWithoutSplittingSurrogatePair } from '@deepseek-ai/dsh-output-retention'
import { TerminalError } from '@deepseek-ai/dsh-terminal'
import type { TerminalReadResult, TerminalSessionId } from '@deepseek-ai/dsh-terminal'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'

const LOST_PREFIX_MESSAGE = '<response clipped><NOTE>The beginning of this command output was dropped by the terminal scrollback limit. The following text is the earliest retained output.</NOTE>\n'
// One page is enough to find a just-emitted completion marker; the full
// scrollback is assembled only when a command settles or needs partial output.
const SCROLLBACK_PAGE_LINES = 1_000
const POLL_INTERVAL_MS = 25

/** Configuration shared by persistent shell tool plugins. */
export interface PersistentShellToolConfig {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}

/** Common Schemastery config fields shared by persistent shell tools. */
export const PERSISTENT_SHELL_CONFIG_FIELDS = {
  backendType: z.string().default('shell'),
  timeoutMs: z.number().default(300_000),
  maxOutputChars: z.number().default(16_000),
}

/**
 * Build the Schemastery config schema with a dialect's default description.
 * @param defaultDescription - dialect-specific default tool description.
 * @returns the shared persistent shell tool config schema.
 */
export function createPersistentShellToolConfigSchema(defaultDescription: string): z<PersistentShellToolConfig> {
  return z.object({
    backendType: z.string().default('shell'),
    timeoutMs: z.number().default(300_000),
    maxOutputChars: z.number().default(16_000),
    description: z.string().default(defaultDescription),
  })
}

/** Marker pair wrapping one command execution. */
export interface CommandMarkers {
  start: string
  end: string
}

/** Dialect contract differentiating persistent `bash` and `pwsh` tools. */
export interface PersistentShellDialect {
  pluginName: string
  toolName: string
  shellLabel: string
  defaultDescription: string
  commandDescription: string
  truncatedMessage: string
  shellResetMessage: string
  timeoutCode: string
  timeoutStatusMarker?: string
  markerStartPrefix: string
  markerEndPrefix: string
  wrapCommand: (command: string, marker: CommandMarkers) => string
  statusRegex: RegExp
  trimTrailingNewline: (text: string) => string
  stripEcho: (text: string, wrapper: string) => string
  formatExitMarker: (exitCode: number) => string | undefined
  initCommand?: string
}

interface ResolvedConfig {
  backendType: string
  timeoutMs: number
  maxOutputChars: number
  description: string
}

interface RetainedOutput {
  text: string
  truncated: boolean
}

interface CapturedOutput {
  text: string
  incomplete: boolean
  exitCode?: number
}

interface PersistentShells {
  get(owner: Agent, signal: AbortSignal): Promise<TerminalSessionId>
  reset(owner: Agent, reason: string): Promise<void>
}

function maybeTruncate(content: string, maxOutputChars: number, truncatedMessage: string, incomplete = false): string {
  if (content.length <= maxOutputChars && !incomplete) return content
  return content.length <= maxOutputChars
    ? content + truncatedMessage
    : truncateWithoutSplittingSurrogatePair(content, maxOutputChars) + truncatedMessage
}

function createMarkers(dialect: PersistentShellDialect): CommandMarkers {
  const nonce = randomUUID()
  return {
    start: `${dialect.markerStartPrefix}${nonce}__`,
    end: `${dialect.markerEndPrefix}${nonce}:`,
  }
}

function commandOutput(
  snapshot: RetainedOutput,
  marker: CommandMarkers,
  wrapper: string,
  dialect: PersistentShellDialect,
): CapturedOutput | undefined {
  const text = snapshot.text
  const end = text.lastIndexOf(marker.end)
  const status = dialect.statusRegex.exec(text.slice(end + marker.end.length))?.[1]
  if (status === undefined) return undefined
  const startMarker = text.lastIndexOf(marker.start, end)
  const start = startMarker < 0 ? 0 : startMarker + marker.start.length
  const captured = dialect.stripEcho(text.slice(start, end), wrapper)
  return {
    text: dialect.trimTrailingNewline(captured.replace(/^\r?\n/, '')),
    incomplete: startMarker < 0,
    exitCode: Number(status),
  }
}

function partialOutput(
  snapshot: RetainedOutput,
  marker: CommandMarkers,
  wrapper: string,
  fallback: string,
  dialect: PersistentShellDialect,
  fallbackTruncated = false,
): CapturedOutput {
  const startMarker = snapshot.text.lastIndexOf(marker.start)
  if (startMarker >= 0) {
    return {
      text: dialect.trimTrailingNewline(
        dialect.stripEcho(snapshot.text.slice(startMarker + marker.start.length).replace(/^\r?\n/, ''), wrapper),
      ),
      incomplete: false,
    }
  }
  const fallbackStart = fallback.lastIndexOf(marker.start)
  const afterStart = fallbackStart < 0
    ? fallback
    : fallback.slice(fallbackStart + marker.start.length).replace(/^\r?\n/, '')
  const fallbackEnd = afterStart.lastIndexOf(marker.end)
  const beforeEnd = fallbackEnd < 0 ? afterStart : afterStart.slice(0, fallbackEnd)
  return {
    text: dialect.trimTrailingNewline(dialect.stripEcho(beforeEnd, wrapper)),
    incomplete: fallbackTruncated || fallbackStart < 0,
  }
}

async function pause(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
}

function nextScrollbackOffset(page: TerminalReadResult, offset: number): number | undefined {
  if (page.text.length === 0 || page.lineEnd <= offset) return undefined
  return page.lineEnd
}

function retainedScrollback(
  ctx: Context,
  owner: Agent,
  id: TerminalSessionId,
  latest = ctx.terminals.read(owner, id, { offset: 0, count: SCROLLBACK_PAGE_LINES }),
): RetainedOutput {
  const pages: string[] = latest.text.length === 0 ? [] : [latest.text]
  let offset = latest.lineEnd
  let truncated = latest.truncated
  while (true) {
    if (offset >= latest.totalLines) break
    const page = ctx.terminals.read(owner, id, { offset, count: SCROLLBACK_PAGE_LINES })
    truncated ||= page.truncated
    if (page.text.length > 0) pages.unshift(page.text)
    const next = nextScrollbackOffset(page, offset)
    if (next === undefined || next >= page.totalLines) break
    offset = next
  }
  return { text: pages.join('\n'), truncated }
}

function appendStatusMarker(content: string, marker: string | undefined): string {
  if (marker === undefined) return content
  return content.length === 0 ? marker : `${content}\n${marker}`
}

function renderCaptured(output: CapturedOutput, maxOutputChars: number, dialect: PersistentShellDialect): string {
  const rendered = maybeTruncate(output.text, maxOutputChars, dialect.truncatedMessage, output.incomplete)
  const withPrefix = output.incomplete && output.text.length > 0
    ? LOST_PREFIX_MESSAGE + rendered
    : rendered
  const marker = output.exitCode !== undefined
    ? dialect.formatExitMarker(output.exitCode)
    : undefined
  return appendStatusMarker(withPrefix, marker)
}

function renderShellExitStatus(
  content: string,
  exitCode: number | null,
  signal: NodeJS.Signals | null,
): string {
  const marker = signal !== null
    ? `[shell killed by signal: ${signal}]`
    : exitCode !== null
      ? `[shell exited: code ${exitCode}]`
      : '[shell exited]'
  return appendStatusMarker(content, marker)
}

async function respondToSessionExit(
  ctx: Context,
  shells: PersistentShells,
  owner: Agent,
  id: TerminalSessionId,
  status: { exitCode: number | null; signal: NodeJS.Signals | null },
  marker: CommandMarkers,
  wrapped: string,
  fallback: string,
  fallbackTruncated: boolean,
  config: ResolvedConfig,
  dialect: PersistentShellDialect,
): Promise<string> {
  const snapshot = retainedScrollback(ctx, owner, id)
  await shells.reset(owner, `${dialect.shellLabel} shell exited`)
  return [
    renderShellExitStatus(
      renderCaptured(
        partialOutput(snapshot, marker, wrapped, fallback, dialect, fallbackTruncated),
        config.maxOutputChars,
        dialect,
      ),
      status.exitCode,
      status.signal,
    ),
    dialect.shellResetMessage,
  ].filter(part => part.length > 0).join('\n')
}

function persistentShells(
  ctx: Context,
  config: ResolvedConfig,
  dialect: PersistentShellDialect,
): PersistentShells {
  const pending = new WeakMap<Agent, Promise<TerminalSessionId>>()
  const live = new Map<Agent, TerminalSessionId>()
  const creating = new Set<Promise<TerminalSessionId>>()
  const ownerCleanupInstalled = new WeakSet<Agent>()
  const lifecycle = new AbortController()

  const close = async (owner: Agent, id: TerminalSessionId, reason: string): Promise<void> => {
    if (!ctx.terminals.list(owner).some(snapshot => snapshot.sessionId === id)) return
    await ctx.terminals.kill(owner, id, reason)
  }

  ctx.effect(() => async () => {
    lifecycle.abort(new Error(`${dialect.pluginName} disposed during shell creation`))
    await Promise.allSettled([...creating])
    const closing = [...live].map(async ([owner, id]) => { await close(owner, id, `${dialect.pluginName} disposed`) })
    await Promise.all(closing)
    live.clear()
  }, `${dialect.pluginName} shell cleanup`)

  const reset = async (owner: Agent, reason: string): Promise<void> => {
    pending.delete(owner)
    const id = live.get(owner)
    live.delete(owner)
    if (id !== undefined) await close(owner, id, reason)
  }

  const get = (owner: Agent, signal: AbortSignal): Promise<TerminalSessionId> => {
    const existing = pending.get(owner)
    if (existing !== undefined) return existing
    const combinedSignal = AbortSignal.any([signal, lifecycle.signal])
    const creation = (async () => {
      try {
        const cwd = await ctx.workingDirectory.ensure(owner, combinedSignal)
        const spawned = await ctx.terminals.spawn(owner, {
          type: config.backendType,
          cwd,
        }, combinedSignal)
        live.set(owner, spawned.sessionId)
        if (!ownerCleanupInstalled.has(owner)) {
          ownerCleanupInstalled.add(owner)
          owner.ctx.effect(() => () => {
            pending.delete(owner)
            live.delete(owner)
          }, `${dialect.pluginName} owner cache cleanup`)
        }
        if (dialect.initCommand !== undefined) {
          const setup = ctx.terminals.startSend(owner, spawned.sessionId, {
            text: dialect.initCommand,
            submit: true,
            signal: combinedSignal,
          })
          const result = await setup.done
          if (result.sessionStatus.kind === 'exited' || result.waitReason === 'timeout') {
            throw new TerminalError(`${dialect.shellLabel} shell did not accept initialization`, 'INIT_REJECTED')
          }
        }
        return spawned.sessionId
      } catch (error: unknown) {
        await reset(owner, `${dialect.shellLabel} initialization failed`)
        throw error
      }
    })()
    const tracked = creation.finally(() => {
      creating.delete(tracked)
    })
    creating.add(tracked)
    pending.set(owner, tracked)
    return tracked
  }

  return { get, reset }
}

async function executeCommand(
  ctx: Context,
  shells: PersistentShells,
  owner: Agent,
  command: string,
  config: ResolvedConfig,
  dialect: PersistentShellDialect,
  upstream: AbortSignal,
): Promise<string> {
  using commandDeadline = deadline(upstream, config.timeoutMs, dialect.timeoutCode)
  let id: TerminalSessionId
  try {
    id = await shells.get(owner, commandDeadline.signal)
  } catch (error: unknown) {
    if (upstream.aborted && error === upstream.reason) return ''
    throw error
  }
  const marker = createMarkers(dialect)
  const wrapped = dialect.wrapCommand(command, marker)
  let first = true
  let fallback = ''
  let fallbackTruncated = false

  while (true) {
    const status = ctx.terminals.list(owner).find(session => session.sessionId === id)?.status
    if (status?.kind === 'exited') {
      return await respondToSessionExit(
        ctx, shells, owner, id, status, marker, wrapped, fallback, fallbackTruncated, config, dialect,
      )
    }
    let operation
    let result
    try {
      operation = ctx.terminals.startSend(owner, id, {
        text: first ? wrapped : '',
        submit: first,
        signal: commandDeadline.signal,
      })
      first = false
      result = await operation.done
    } catch (error: unknown) {
      await shells.reset(owner, `${dialect.shellLabel} send failed`)
      throw error
    }
    const incremental = operation.readOutput()
    fallback = incremental.delta.length > 0 ? fallback + incremental.delta : result.viewport
    fallbackTruncated ||= incremental.truncated || result.truncated
    const latest = ctx.terminals.read(owner, id, { offset: 0, count: SCROLLBACK_PAGE_LINES })
    const timedOut = timeoutOf(commandDeadline.signal, dialect.timeoutCode)
    if (timedOut !== undefined) {
      const snapshot = retainedScrollback(ctx, owner, id, latest)
      const partial = renderCaptured(
        partialOutput(snapshot, marker, wrapped, fallback, dialect, fallbackTruncated),
        config.maxOutputChars,
        dialect,
      )
      await shells.reset(owner, `${dialect.shellLabel} command timed out`)
      return [
        // TODO: Report a timeout only; this signal does not establish an OOM.
        `Your command timed out after ${Math.round(timedOut.timeoutMs / 1000)} seconds or experienced an OOM error. Below is partial output:`,
        appendStatusMarker(partial, dialect.timeoutStatusMarker),
        dialect.shellResetMessage,
      ].join('\n')
    }
    if (commandDeadline.signal.aborted) {
      await shells.reset(owner, `${dialect.shellLabel} command aborted`)
      return ''
    }
    if (latest.text.includes(marker.end)) {
      const complete = commandOutput(retainedScrollback(ctx, owner, id, latest), marker, wrapped, dialect)
      if (complete !== undefined) return renderCaptured(complete, config.maxOutputChars, dialect)
    }
    if (result.sessionStatus.kind === 'exited') {
      return await respondToSessionExit(
        ctx, shells, owner, id, result.sessionStatus, marker, wrapped, fallback, fallbackTruncated, config, dialect,
      )
    }
    if (result.waitReason === 'stdin_read') {
      const snapshot = retainedScrollback(ctx, owner, id, latest)
      return renderCaptured(
        partialOutput(snapshot, marker, wrapped, fallback, dialect, fallbackTruncated),
        config.maxOutputChars,
        dialect,
      )
    }
    await pause()
  }
}

/**
 * Validate config and register one owner-scoped persistent shell tool.
 * @param ctx - plugin context carrying tools, terminals, and workingDirectory.
 * @param config - plugin configuration.
 * @param dialect - shell-dialect hooks and messages.
 */
export function applyPersistentShellTool(
  ctx: Context,
  config: PersistentShellToolConfig,
  dialect: PersistentShellDialect,
): void {
  const resolved: ResolvedConfig = {
    backendType: config.backendType ?? 'shell',
    timeoutMs: config.timeoutMs ?? 300_000,
    maxOutputChars: config.maxOutputChars ?? 16_000,
    description: config.description ?? dialect.defaultDescription,
  }
  if (resolved.backendType.trim().length === 0) {
    throw new Error(`${dialect.pluginName}: backendType must be non-empty`)
  }
  if (!Number.isSafeInteger(resolved.timeoutMs) || resolved.timeoutMs <= 0) {
    throw new Error(`${dialect.pluginName}: timeoutMs must be a positive safe integer`)
  }
  if (!Number.isSafeInteger(resolved.maxOutputChars) || resolved.maxOutputChars <= 0) {
    throw new Error(`${dialect.pluginName}: maxOutputChars must be a positive safe integer`)
  }
  if (resolved.description.trim().length === 0) {
    throw new Error(`${dialect.pluginName}: description must be non-empty`)
  }

  const shells = persistentShells(ctx, resolved, dialect)
  const queues = new WeakMap<Agent, Promise<void>>()

  const serialized = async <T>(owner: Agent, operation: () => Promise<T>): Promise<T> => {
    const prior = queues.get(owner) ?? Promise.resolve()
    const run = prior.then(operation, operation)
    const tail = run.then(() => undefined, () => undefined)
    queues.set(owner, tail)
    try {
      return await run
    } finally {
      if (queues.get(owner) === tail) queues.delete(owner)
    }
  }

  ctx.tools.register(defineTool({
    name: dialect.toolName,
    description: resolved.description,
    parameters: {
      command: {
        type: 'string',
        required: true,
        description: dialect.commandDescription,
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      if (args.command.trim().length === 0) throw new ToolArgsError(['command must be a non-empty string'])
      const owner = exec.agent
      if (owner === undefined) throw new ToolContextUnavailableError(`${dialect.toolName} requires an owning agent session`)
      return serialized(owner, async () => {
        if (exec.signal.aborted) return ''
        return executeCommand(ctx, shells, owner, args.command, resolved, dialect, exec.signal)
      })
    },
    presentCall: args => ({ card: 'terminal', title: args.command }),
  }))
}
