/**
 * Shared parameterized registration for one-shot shell tools (`tool-bash` and
 * `tool-pwsh`).
 *
 * @module @deepseek-ai/dsh-shell-tool-kit/tool
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import { FiberState } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, TOOL_ABORTED, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type {
  GenericCallView,
  TerminalCallView,
  ToolExecution,
  ToolHostTarget,
  ToolResult,
  ToolResultView,
} from '@deepseek-ai/dsh-tools'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { JobId, JobKind, JobRegistry, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { EscalationHost, SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { ESCALATION_TARGETS, approveEscalation, sandboxPermissionsDescription, validateEscalationArgs } from '@deepseek-ai/dsh-sandbox'
import { subprocessSpawnFailure } from '@deepseek-ai/dsh-subprocess'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import { processJob, processOutcome, processSources, ringDelta } from './background.ts'
import type { ProcessJobHooks } from './background.ts'
import { renderJobRead, renderPromoted, renderResult } from './render.ts'
import type { RenderableShellResult } from './render.ts'

/** Configuration shared by one-shot shell tool plugins. */
export interface ShellToolConfig {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * `true`). Off disables both the background parameter and automatic
   * foreground-timeout promotion.
   */
  enableRunInBackground?: boolean
  /**
   * While a job registry is composed and backgrounding is enabled, run
   * foreground calls as jobs that outlive their timeout wait and return the
   * job id instead of being killed (default `true`).
   */
  promoteOnTimeout?: boolean
}

/** Runtime configuration schema shared by one-shot shell tool plugins. */
export const ShellToolConfigSchema: z<ShellToolConfig> = z.object({
  enableRunInBackground: z.boolean().default(true),
  promoteOnTimeout: z.boolean().default(true),
})

/** Parsed tool args; execute validates value constraints absent from ParameterSchemaSpec. */
export interface ShellToolArgs {
  command: string
  description?: string | undefined
  timeoutMs?: number | undefined
  workdir?: string | undefined
  run_in_background?: boolean | undefined
  sandbox_permissions?: string | undefined
  justification?: string | undefined
}

/** Plain JSON foreground result shape shared by bash and pwsh tools. */
export interface ShellForegroundResult {
  kind: 'foreground'
  cwd: string
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  aborted: boolean
  stopped?: string
  timeoutMs: number
  stdout: { text: string; truncated: boolean; spillPath?: string }
  stderr: { text: string; truncated: boolean; spillPath?: string }
  sandbox?: { mode: string; denied: boolean; enforcement?: string; runnerFailed?: boolean; remote?: boolean }
}

/** Canonical background-handle properties shared by shell tool output unions. */
export const BACKGROUND_OUTPUT_PROPERTIES = {
  kind: { type: 'string', required: true, const: 'background' },
  jobId: { type: 'string', required: true },
  cwd: { type: 'string', required: true },
} as const

/** The failure of a background call in a composition without a job registry. */
export const BACKGROUND_UNAVAILABLE = 'background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs'

/**
 * Build the cancellation error matching ToolRuntime's ABORTED contract.
 * @returns the aborted tool-call error.
 */
export function toolAborted(): HarnessError {
  const error = new HarnessError('tool call aborted', TOOL_ABORTED)
  error.name = 'AbortError'
  return error
}

/**
 * Turn a launch failure into a tool error, leaving cancellation untouched so
 * it keeps its own identity.
 * @param error - launch failure thrown while starting the command.
 * @param signal - execution abort signal that may own the failure.
 * @param toolName - model-facing tool name used in the spawn-failure message.
 * @returns the original abort reason or a subprocess spawn failure.
 */
export function shellLaunchFailure(error: unknown, signal: AbortSignal, toolName: string): unknown {
  return signal.aborted && error === signal.reason ? error : subprocessSpawnFailure(error, toolName)
}

/**
 * Detach the executor DTO from readonly Service Definition types into plain JSON data.
 * @param result - foreground run result returned by the shell executor.
 * @param cwd - resolved working directory reported on the tool result.
 * @returns a plain-JSON foreground shell result.
 */
export function canonicalShellResult(result: ShellRunResult, cwd: string): ShellForegroundResult {
  const output = (stream: ShellRunResult['stdout']) => ({
    text: stream.text,
    truncated: stream.truncated,
    ...stream.spillPath !== undefined ? { spillPath: stream.spillPath } : {},
  })
  return {
    kind: 'foreground',
    cwd,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    aborted: result.aborted,
    timeoutMs: result.timeoutMs,
    stdout: output(result.stdout),
    stderr: output(result.stderr),
    ...result.sandbox !== undefined ? {
      sandbox: {
        mode: result.sandbox.mode,
        denied: result.sandbox.denied,
        ...result.sandbox.enforcement !== undefined ? { enforcement: result.sandbox.enforcement } : {},
        ...result.sandbox.runnerFailed !== undefined ? { runnerFailed: result.sandbox.runnerFailed } : {},
      },
    } : {},
  }
}

/**
 * Validate tool args against constraints absent from ParameterSchemaSpec.
 * @param args - parsed tool arguments.
 * @param effectiveMode - standing policy mode (when a confining executor is mounted).
 * @param options - composition capability flags.
 * @param allowSameEffectiveMode - when true, tolerate `sandbox_permissions === effectiveMode` and blank `justification` without escalation.
 */
export function validateShellArgs(
  args: ShellToolArgs,
  effectiveMode: SandboxMode | undefined,
  options: { escalation: boolean; background: boolean },
  allowSameEffectiveMode: boolean,
): void {
  if (!options.escalation && (args.sandbox_permissions !== undefined || (args.justification ?? '').trim() !== '')) {
    throw new ToolArgsError(['sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)'])
  }
  if (!options.background && args.run_in_background === true) {
    throw new ToolArgsError(['run_in_background is disabled for this deployment (enableRunInBackground: false)'])
  }
  if (args.command.trim().length === 0) {
    throw new ToolArgsError(['invalid command: expected a non-empty string'])
  }
  if (args.description?.trim().length === 0) {
    throw new ToolArgsError(['invalid description: expected a non-empty string'])
  }
  if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new ToolArgsError([`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`])
  }
  if (allowSameEffectiveMode) {
    if (args.sandbox_permissions !== undefined && args.sandbox_permissions === effectiveMode) return
    const justification = args.sandbox_permissions === undefined && args.justification?.trim() === ''
      ? undefined
      : args.justification
    validateEscalationArgs(args.sandbox_permissions, justification)
    return
  }
  validateEscalationArgs(args.sandbox_permissions, args.justification)
}

/**
 * Present foreground calls as terminals and background starts as generic cards.
 * @param args - parsed shell tool arguments.
 * @returns the call presentation view for the tool runtime.
 */
export function presentShellCall(args: ShellToolArgs): GenericCallView | TerminalCallView {
  if (args.run_in_background === true) {
    return {
      card: 'generic',
      title: args.command,
      kind: 'execute',
      rawInput: args.command,
      ...args.description !== undefined ? { content: [{ type: 'text' as const, text: args.description }] } : {},
    }
  }
  return {
    card: 'terminal',
    title: args.command,
    ...args.description !== undefined ? { description: args.description } : {},
    ...args.workdir !== undefined ? { cwd: args.workdir } : {},
  }
}

/**
 * Present completed foreground output as a terminal; background acknowledgements
 * and execution errors use generic fenced output without an exit-status pill.
 * @param args - raw model arguments passed to the tool call.
 * @param result - completed tool result to render.
 * @returns the result view, or undefined when the result has no single text block.
 */
export function presentShellResult(args: unknown, result: ToolResult): ToolResultView | undefined {
  const block = result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  const raw = block.text
  const isBackground = typeof args === 'object' && args !== null && (args as { run_in_background?: unknown }).run_in_background === true
  const isPromoted = (result as { value?: { kind?: unknown } }).value?.kind === 'promoted'
  if (isBackground || isPromoted || result.isError) {
    return { card: 'generic', content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }] }
  }
  const { body, ...exit } = parseExitStatus(raw)
  return { card: 'terminal', output: body, ...exit }
}

/** Helpers provided to an optional non-local execution-host callback. */
export interface ShellExecHostContext {
  jobs: JobRegistry | undefined
  escalationModes: readonly SandboxMode[]
  backgroundEnabled: boolean
  resolveSandboxPolicy: (exec: ToolExecution) => SandboxExecutionPolicy | undefined
  approveEscalation: (
    mode: string,
    justification: string,
    exec: ToolExecution,
    standingPolicy: SandboxExecutionPolicy | undefined,
    host?: EscalationHost,
  ) => Promise<SandboxMode>
  validateArgs: (args: ShellToolArgs, effectiveMode: SandboxMode | undefined) => void
  resolveWorkdir: (modelWorkdir: string | undefined, sessionCwd: string | undefined) => string | undefined
  jobIdentity: (args: ShellToolArgs, exec: ToolExecution) => Pick<JobSpec, 'kind' | 'label' | 'toolCall' | 'owner'>
}

/** Dialect configuration passed by each thin shell tool plugin. */
export interface ShellToolDialect {
  toolName: string
  jobKind: JobKind
  description: (hasEscalation: boolean) => string
  descriptionParamDescription: string
  commandParamDescription: string
  systemPrompt: {
    name: string
    orderKey: 'TOOL_BASH' | 'TOOL_PWSH'
    text: string
    retirement: string
  }
  missingSandboxPolicyMessage: string
  resolveWorkdir: (modelWorkdir: string | undefined, sessionCwd: string | undefined) => string | undefined
  allowSameEffectiveModeEscalation?: boolean
  includeRemoteSandboxField?: boolean
  hostBound?: boolean
  createExecHostRunner?: (
    ctx: Context,
    escalationModes: readonly SandboxMode[],
  ) => (args: ShellToolArgs, exec: ToolExecution, target: ToolHostTarget, helpers: ShellExecHostContext) => Promise<unknown>
}

/** A registered command: its id, the process once the starter spawned it, and the reason an outside kill gave. */
interface StartedJob {
  readonly id: JobId
  readonly process: () => ShellExecution | undefined
  readonly stopped: () => string | undefined
  readonly failure: () => { error: unknown } | undefined
}

/**
 * Register a parameterized one-shot shell tool plugin over `ctx.shell`,
 * `ctx.tools`, `ctx.systemPrompt`, `ctx.shellEnv`, and `ctx.workingDirectory`.
 * @param ctx - Cordis context receiving the tool and system prompt section.
 * @param config - validated tool plugin configuration.
 * @param dialect - shell-specific names, descriptions, and workdir resolution.
 */
export function applyShellTool(ctx: Context, config: ShellToolConfig, dialect: ShellToolDialect): void {
  const backgroundEnabled = config.enableRunInBackground ?? true
  const defaultMode = ctx.shell.sandboxMode
  const escalationModes: readonly SandboxMode[] = defaultMode === undefined ? [] : ESCALATION_TARGETS
  const sandboxPolicy: SandboxPolicyService | undefined = defaultMode === undefined ? undefined : ctx.get('sandboxPolicy')
  if (defaultMode !== undefined && sandboxPolicy === undefined) {
    throw new Error(dialect.missingSandboxPolicyMessage)
  }

  const resolveSandboxPolicy = (exec: ToolExecution): SandboxExecutionPolicy | undefined =>
    sandboxPolicy?.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })

  const approveShellEscalation = (
    mode: string,
    justification: string,
    exec: ToolExecution,
    standingPolicy: SandboxExecutionPolicy | undefined,
    host?: EscalationHost,
  ): Promise<SandboxMode> => {
    const effectiveMode = (standingPolicy as SandboxExecutionPolicy).mode
    return approveEscalation(
      { requestedMode: mode, justification, effectiveMode, subject: 'command', ...host === undefined ? {} : { host } },
      {
        approver: ctx.get('approval'),
        agent: exec.agent,
        callId: exec.callId,
        toolName: dialect.toolName,
        signal: exec.signal,
      },
    )
  }

  const validateArgs = (args: ShellToolArgs, effectiveMode: SandboxMode | undefined): void => {
    validateShellArgs(
      args,
      effectiveMode,
      { escalation: escalationModes.length > 0, background: backgroundEnabled },
      dialect.allowSameEffectiveModeEscalation === true,
    )
  }

  const launchFailure = (error: unknown, signal: AbortSignal): unknown =>
    shellLaunchFailure(error, signal, dialect.toolName)

  const jobIdentity = (args: ShellToolArgs, exec: ToolExecution): Pick<JobSpec, 'kind' | 'label' | 'toolCall' | 'owner'> => ({
    kind: dialect.jobKind,
    label: args.command,
    toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
    ...exec.agent ? { owner: exec.agent.id } : {},
  })

  ctx.systemPrompt.section({
    name: dialect.systemPrompt.name,
    order: ctx.systemPrompt.getSectionOrder(dialect.systemPrompt.orderKey),
    text: dialect.systemPrompt.text,
    retirement: dialect.systemPrompt.retirement,
  })

  const execHostRunner = dialect.createExecHostRunner?.(ctx, escalationModes)

  const shellTool = (jobs: JobRegistry | undefined) => {
    const background = jobs !== undefined
    const promote = background && (config.promoteOnTimeout ?? true)
    const startJob = (registry: JobRegistry, args: ShellToolArgs, exec: ToolExecution, spec: ShellExecSpec): StartedJob => {
      let proc: ShellExecution | undefined
      let stopped: string | undefined
      let hooks: ProcessJobHooks | undefined
      const id = registry.start({
        ...jobIdentity(args, exec),
        output: processSources(() => proc),
        run: () => {
          const job = processJob(
            async (signal) => {
              proc = await ctx.shell.execute({ ...spec, signal })
              return proc
            },
            started => processOutcome(started, escalationModes),
          )
          hooks = job
          return {
            done: job.done,
            cancel: (reason) => {
              stopped = reason
              job.cancel(reason)
            },
          }
        },
      })
      return { id, process: () => proc, stopped: () => stopped, failure: () => hooks?.failure() }
    }

    const waitOnJob = async (registry: JobRegistry, attached: StartedJob, exec: ToolExecution, spec: ShellExecSpec) => {
      const owner = exec.agent?.id
      const timeoutMs = spec.timeoutMs
      const stop = async (reason: string): Promise<JobView> => {
        registry.kill(attached.id, owner, reason)
        const settled = await registry.wait(attached.id, timeoutMs, owner)
        if (settled.status !== 'running' && settled.status !== 'stopping') registry.remove(attached.id, owner)
        return settled
      }
      let view: JobView
      try {
        view = await registry.wait(attached.id, timeoutMs, owner, exec.signal)
      } catch {
        await stop('tool call aborted')
        throw toolAborted()
      }
      if ((view.status === 'running' || view.status === 'stopping') && attached.process() === undefined) {
        await stop('timed out during preparation')
        return {
          kind: 'foreground' as const,
          cwd: spec.workdir,
          exitCode: null,
          signal: null,
          timedOut: true,
          aborted: false,
          timeoutMs,
          stdout: { text: '', truncated: false },
          stderr: { text: '', truncated: false },
          ...spec.sandboxPolicy !== undefined ? { sandbox: { mode: spec.sandboxPolicy.mode, denied: false } } : {},
        }
      }
      if (view.status === 'running' || view.status === 'stopping') {
        const read = registry.read(attached.id, owner)
        return {
          kind: 'promoted' as const,
          cwd: spec.workdir,
          jobId: attached.id,
          timeoutMs,
          output: renderJobRead(
            ringDelta(read.chunks), read.lossy, read.job.output.spillPaths ?? [], attached.process()?.sandbox, escalationModes,
          ),
        }
      }
      registry.remove(attached.id, owner)
      const process = attached.process()
      if (process === undefined) {
        const failure = attached.failure()
        throw failure === undefined ? new Error(view.detail) : launchFailure(failure.error, exec.signal)
      }
      const result = await process.result().catch((error: unknown) => { throw launchFailure(error, exec.signal) })
      const stopped = attached.stopped()
      return { ...canonicalShellResult(result, spec.workdir), ...stopped !== undefined ? { stopped } : {} }
    }

    const tool = defineTool({
      name: dialect.toolName,
      description: dialect.description(escalationModes.length > 0),
      parameters: {
        description: {
          type: 'string',
          description: dialect.descriptionParamDescription,
        },
        command: { type: 'string', required: true, description: dialect.commandParamDescription },
        timeoutMs: {
          type: 'number',
          description: promote
            ? 'Timeout in milliseconds. The executor applies its configured default and cap; on expiry the command moves to the background as a job instead of being killed.'
            : 'Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.',
        },
        workdir: { type: 'string', description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against it.' },
        ...background ? {
          run_in_background: { type: 'boolean' as const, description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies.' },
        } : {},
        ...escalationModes.length > 0 ? {
          sandbox_permissions: {
            type: 'string' as const,
            enum: [...escalationModes],
            description: sandboxPermissionsDescription('command'),
          },
          justification: {
            type: 'string' as const,
            description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. '
              + 'Use the language of the user’s current request.',
          },
        } : {},
      },
      output: {
        schema: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: BACKGROUND_OUTPUT_PROPERTIES,
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true, const: 'promoted' },
                cwd: { type: 'string', required: true },
                jobId: { type: 'string', required: true },
                timeoutMs: { type: 'number', required: true },
                output: { type: 'string', required: true },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true, const: 'foreground' },
                cwd: { type: 'string', required: true },
                exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
                signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
                timedOut: { type: 'boolean', required: true },
                aborted: { type: 'boolean', required: true },
                stopped: { type: 'string' },
                timeoutMs: { type: 'number', required: true },
                stdout: {
                  type: 'object',
                  additionalProperties: false,
                  required: true,
                  properties: {
                    text: { type: 'string', required: true },
                    truncated: { type: 'boolean', required: true },
                    spillPath: { type: 'string' },
                  },
                },
                stderr: {
                  type: 'object',
                  additionalProperties: false,
                  required: true,
                  properties: {
                    text: { type: 'string', required: true },
                    truncated: { type: 'boolean', required: true },
                    spillPath: { type: 'string' },
                  },
                },
                sandbox: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    mode: { type: 'string', required: true },
                    denied: { type: 'boolean', required: true },
                    enforcement: { type: 'string' },
                    runnerFailed: { type: 'boolean' },
                    ...dialect.includeRemoteSandboxField ? { remote: { type: 'boolean' as const } } : {},
                  },
                },
              },
            },
          ],
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.kind === 'background'
            ? `started background job ${value.jobId}`
            : value.kind === 'promoted'
              ? renderPromoted(value)
              : renderResult(value as RenderableShellResult, escalationModes),
        }],
        presentationMeta: (_args, value) => ({ cwd: value.cwd }),
      },
      ...dialect.hostBound ? { host: 'bound' as const } : {},
      async execute(args: ShellToolArgs, exec) {
        if (exec.host !== undefined && execHostRunner !== undefined) {
          return execHostRunner(args, exec, exec.host, {
            jobs,
            escalationModes,
            backgroundEnabled,
            resolveSandboxPolicy,
            approveEscalation: approveShellEscalation,
            validateArgs,
            resolveWorkdir: dialect.resolveWorkdir,
            jobIdentity,
          }) as Promise<ShellForegroundResult>
        }
        const standingPolicy = resolveSandboxPolicy(exec)
        validateArgs(args, standingPolicy?.mode)
        const approvedMode = args.sandbox_permissions !== undefined && args.justification !== undefined
          ? await approveShellEscalation(args.sandbox_permissions, args.justification, exec, standingPolicy)
          : undefined
        const policy = approvedMode === undefined
          ? standingPolicy
          : { ...(standingPolicy as SandboxExecutionPolicy), mode: approvedMode }
        const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        const workdir = dialect.resolveWorkdir(args.workdir, cwd)
        const dshEnv = ctx.shellEnv.collect(exec)
        const request: ShellExecRequest = {
          command: args.command,
          ...workdir !== undefined ? { workdir } : {},
          ...args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {},
          dshEnv,
          ...policy !== undefined ? { sandboxPolicy: policy } : {},
        }
        if (args.run_in_background === true) {
          if (jobs === undefined) throw new ToolContextUnavailableError(BACKGROUND_UNAVAILABLE)
          if (exec.signal.aborted) throw toolAborted()
          const spec = ctx.shell.resolve({ ...request, onExpiry: 'none' })
          return { kind: 'background' as const, jobId: startJob(jobs, args, exec, spec).id, cwd: spec.workdir }
        }
        if (jobs !== undefined && promote) {
          const spec = ctx.shell.resolve({ ...request, onExpiry: 'none' })
          let attached: StartedJob | undefined
          try {
            attached = startJob(jobs, args, exec, spec)
          } catch (error) {
            ctx.logger.warn(`${dialect.toolName}: job registration refused, running in the foreground with the timeout kill instead: ${String(error)}`)
          }
          if (attached !== undefined) return waitOnJob(jobs, attached, exec, spec)
        }
        const spec = ctx.shell.resolve({ ...request, signal: exec.signal })
        let result: ShellRunResult
        try {
          result = await (await ctx.shell.execute(spec)).result()
        } catch (error) {
          throw launchFailure(error, exec.signal)
        }
        if (result.aborted) throw toolAborted()
        return canonicalShellResult(result, spec.workdir)
      },
      presentCall: presentShellCall,
      presentResult: presentShellResult,
    })
    return { ...tool, parameters: { ...tool.parameters, required: ['description', 'command'] } }
  }

  if (!backgroundEnabled) {
    ctx.tools.register(shellTool(undefined))
    return
  }
  let foregroundOnly = ctx.get('jobs') === undefined ? ctx.tools.register(shellTool(undefined)) : undefined
  ctx.inject(['jobs'], (jobCtx) => {
    foregroundOnly?.()
    foregroundOnly = undefined
    const unregister = ctx.tools.register(shellTool(jobCtx.jobs))
    jobCtx.effect(() => () => {
      unregister()
      if (ctx.fiber.state === FiberState.ACTIVE) foregroundOnly = ctx.tools.register(shellTool(undefined))
    })
  })
}
