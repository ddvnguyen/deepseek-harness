/**
 * Model-facing Consumer of the `ctx.shell` capability seam. Delegates shared
 * tool registration, background adaptation, rendering, and escalation approval
 * to `@deepseek-ai/dsh-shell-tool-kit`.
 *
 * @module @deepseek-ai/dsh-tool-bash
 */

import { isAbsolute, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type z from '@deepseek-ai/schemastery'
import { ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { DSH_ENV_PREFIX } from '@deepseek-ai/dsh-shell'
import {
  BACKGROUND_UNAVAILABLE,
  ShellToolConfigSchema,
  applyShellTool,
  toolAborted,
} from '@deepseek-ai/dsh-shell-tool-kit'
import { execHostBashRunners, withEscalationHint } from './exec-host.ts'

export const name = 'tool-bash'
export const inject = ['tools', 'shell', 'systemPrompt', 'shellEnv', 'workingDirectory']

/** Configuration for the bash tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
}

/** Runtime configuration schema for the bash tool plugin. */
export const Config: z<Config> = ShellToolConfigSchema

function bashDescription(): string {
  return 'Execute a bash command (`bash -c`) and return its stdout/stderr. '
    + 'Each call runs in a fresh shell; pass `workdir` instead of using `cd`. '
    + `Managed \`$${DSH_ENV_PREFIX}*\` variables expose current harness environment facts. `
    + 'Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. '
    + 'Provide `description` before `command` in the arguments. '
    + 'Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked. '
    + 'An unset variable expands to an empty string, so guard variables in such paths with `${VAR:?}`. '
    + 'Commands may run under a file sandbox; a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]`, a policy denial: do not retry another way.'
}

/** Resolve a relative per-call override against the Session's current directory. */
function resolveWorkdir(modelWorkdir: string | undefined, sessionCwd: string | undefined): string | undefined {
  if (modelWorkdir === undefined) return sessionCwd
  if (sessionCwd !== undefined && !isAbsolute(modelWorkdir)) {
    return `${sessionCwd}${sep}${modelWorkdir}`
  }
  return modelWorkdir
}

export function apply(ctx: Context, config: Config = {}): void {
  applyShellTool(ctx, config, {
    toolName: 'bash',
    jobKind: 'bash',
    description: () => bashDescription(),
    descriptionParamDescription: 'Clear, concise description of what this command does in active voice, '
      + '5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; '
      + '"git status" → "Show working tree status"; "npm install" → "Install package dependencies".',
    commandParamDescription: 'The bash command to execute.',
    systemPrompt: {
      name: 'tool:bash',
      orderKey: 'TOOL_BASH',
      text: 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.',
      retirement: 'The bash tool is no longer available. Its guidance no longer applies.',
    },
    missingSandboxPolicyMessage: 'tool-bash: the mounted bash executor confines but ctx.sandboxPolicy is missing',
    resolveWorkdir,
    allowSameEffectiveModeEscalation: true,
    includeRemoteSandboxField: true,
    hostBound: true,
    createExecHostRunner: (pluginCtx, escalationModes) => {
      const execHostBash = execHostBashRunners(pluginCtx, escalationModes)
      return async (args, exec, target, helpers) => {
        const standingPolicy = helpers.resolveSandboxPolicy(exec)
        helpers.validateArgs(args, standingPolicy?.mode)
        const approvedMode = args.sandbox_permissions !== undefined && args.justification !== undefined
          ? await helpers.approveEscalation(
            args.sandbox_permissions, args.justification, exec, standingPolicy,
            await execHostBash.escalationHost(target, exec.signal),
          )
          : undefined
        const resolved = approvedMode === undefined
          ? standingPolicy
          : { ...(standingPolicy as SandboxExecutionPolicy), mode: approvedMode }
        if (args.run_in_background === true) {
          if (helpers.jobs === undefined) throw new ToolContextUnavailableError(BACKGROUND_UNAVAILABLE)
          if (exec.signal.aborted) throw toolAborted()
          const { stdoutMaxBytes } = pluginCtx.shell.resolve({ command: args.command, onExpiry: 'none' })
          const job = execHostBash.start(target, {
            command: args.command, workdir: args.workdir, maxBytes: stdoutMaxBytes, sandboxPolicy: resolved,
          })
          return { kind: 'background' as const, jobId: helpers.jobs.start({ ...helpers.jobIdentity(args, exec), run: job.run }), cwd: job.cwd }
        }
        const spec = pluginCtx.shell.resolve({
          command: args.command,
          ...args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {},
        })
        try {
          const request = {
            command: args.command, workdir: args.workdir, timeoutMs: spec.timeoutMs, maxBytes: spec.stdoutMaxBytes,
            sandboxPolicy: resolved,
          }
          return await execHostBash.run(target, exec.signal, request)
        } catch (error) {
          if (exec.signal.aborted) throw toolAborted()
          throw withEscalationHint(error, escalationModes)
        }
      }
    },
  })
}
