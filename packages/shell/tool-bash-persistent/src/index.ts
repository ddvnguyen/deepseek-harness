/**
 * Model-facing persistent `bash` tool over the owner-scoped PTY seam.
 * Delegates shared session registry, polling loop, scrollback retention, and
 * reset contract to `@deepseek-ai/dsh-persistent-shell-tool-kit`.
 * @module @deepseek-ai/dsh-tool-bash-persistent
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  PERSISTENT_SHELL_CONFIG_FIELDS,
  applyPersistentShellTool,
} from '@deepseek-ai/dsh-persistent-shell-tool-kit'

// TODO: Replace the file-search advice; arbitrary command output need not come from a searchable file.
const TRUNCATED_MESSAGE = '<response clipped><NOTE>To save on context only part of this file has been shown to you. You should retry this tool after you have searched inside the file with `grep -n` in order to find the line numbers of what you are looking for.</NOTE>'
const SHELL_RESET_MESSAGE = 'The persistent bash shell was reset; the next bash call starts from the workspace with a fresh current directory and environment.'
// Status trailer for a command that never reported an exit code; settled
// commands append `[Command finished with exit code N]` instead.
const TIMEOUT_STATUS_MARKER = '[Command timed out or OOM]'
const DEFAULT_DESCRIPTION = 'Run commands in a persistent bash shell. State, including the current directory and exported environment variables, persists across calls for this agent.'

function quoteForBash(value: string): string {
  return `$'${value
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')}'`
}

export const name = 'tool-bash-persistent'
export const inject = ['tools', 'terminals', 'workingDirectory']

/** Configuration for the persistent Bash tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}

/** Runtime configuration schema for the persistent Bash tool. */
export const Config: z<Config> = z.object({
  ...PERSISTENT_SHELL_CONFIG_FIELDS,
  description: z.string().default(DEFAULT_DESCRIPTION),
})

/** Register one owner-scoped persistent `bash` tool. */
export function apply(ctx: Context, config: Config): void {
  applyPersistentShellTool(ctx, config, {
    pluginName: 'tool-bash-persistent',
    toolName: 'bash',
    shellLabel: 'persistent bash',
    defaultDescription: DEFAULT_DESCRIPTION,
    commandDescription: 'The bash command to run. Relative path is preferred in the command.',
    truncatedMessage: TRUNCATED_MESSAGE,
    shellResetMessage: SHELL_RESET_MESSAGE,
    timeoutCode: 'PERSISTENT_BASH_TIMEOUT',
    timeoutStatusMarker: TIMEOUT_STATUS_MARKER,
    markerStartPrefix: '__DSH_PERSISTENT_BASH_START_',
    markerEndPrefix: '__DSH_PERSISTENT_BASH_END_',
    wrapCommand: (command, marker) =>
      // Keep the wrapper on one physical line. An interactive bash prints PS2 for
      // embedded newlines before executing the buffer, which would leak terminal
      // prompts and marker source text into the model-facing result.
      `printf '%s\\n' ${quoteForBash(marker.start)}; eval -- ${quoteForBash(command)}; __dsh_persistent_bash_status=$?; printf '%s%s\\n' ${quoteForBash(marker.end)} "$__dsh_persistent_bash_status"`,
    statusRegex: /^(\d+)\r?\n/,
    trimTrailingNewline: text => text.replace(/(?:\r?\n)+$/, ''),
    stripEcho: text => text,
    formatExitMarker: exitCode => `[Command finished with exit code ${exitCode}]`,
    // Suppress input echo and history expansion, which would otherwise
    // rewrite `!` sequences or discard the whole wrapper line before bash
    // parses it. The prompt stays the backend's own, so the backend's
    // prompt-based readiness detection keeps working.
    initCommand: 'stty -echo; set +H',
  })
}
