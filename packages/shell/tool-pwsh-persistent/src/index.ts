/**
 * Model-facing persistent `pwsh` tool over the owner-scoped PTY seam.
 * Delegates shared session registry, polling loop, scrollback retention, and
 * reset contract to `@deepseek-ai/dsh-persistent-shell-tool-kit`.
 * @module @deepseek-ai/dsh-tool-pwsh-persistent
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  PERSISTENT_SHELL_CONFIG_FIELDS,
  applyPersistentShellTool,
} from '@deepseek-ai/dsh-persistent-shell-tool-kit'

// TODO: Replace the file-search advice; arbitrary command output need not come from a searchable file.
const TRUNCATED_MESSAGE = '<response clipped><NOTE>To save on context only part of this file has been shown to you. You should retry this tool after you have searched inside the file with Select-String in order to find the line numbers of what you are looking for.</NOTE>'
const SHELL_RESET_MESSAGE = 'The persistent pwsh shell was reset; the next pwsh call starts from the workspace with a fresh current directory and environment.'
const DEFAULT_DESCRIPTION = 'Run commands in a persistent PowerShell shell. State, including the current directory and exported environment variables, persists across calls for this agent.'

/**
 * Escape a command body for embedding in the wrapper's double-quoted string.
 * Backtick escapes keep every character literal: backtick first so the
 * escapes this function inserts are never re-escaped, `$` so no expansion
 * happens at wrapper construction, and `\r\n`/ESC so multi-line commands and
 * raw control bytes ride one physical input line without PSReadLine mangling.
 * @param value - the model's PowerShell command text.
 * @returns the escaped double-quoted-string body.
 */
function quoteForPwsh(value: string): string {
  return value
    .replaceAll('`', '``')
    .replaceAll('"', '`"')
    .replaceAll('$', '`$')
    .replaceAll('\r', '')
    .replaceAll('\n', '`n')
    .replaceAll('\x1b', '`e')
}

/** Configuration for the persistent pwsh tool. */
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

/** Runtime configuration schema for the persistent pwsh tool. */
export const Config: z<Config> = z.object({
  ...PERSISTENT_SHELL_CONFIG_FIELDS,
  description: z.string().default(DEFAULT_DESCRIPTION),
})

export const name = 'tool-pwsh-persistent'
export const inject = ['tools', 'terminals', 'workingDirectory']

/** Register one owner-scoped persistent `pwsh` tool. */
export function apply(ctx: Context, config: Config): void {
  applyPersistentShellTool(ctx, config, {
    pluginName: 'tool-pwsh-persistent',
    toolName: 'pwsh',
    shellLabel: 'persistent pwsh',
    defaultDescription: DEFAULT_DESCRIPTION,
    commandDescription: 'The PowerShell command to run. Relative path is preferred in the command.',
    truncatedMessage: TRUNCATED_MESSAGE,
    shellResetMessage: SHELL_RESET_MESSAGE,
    timeoutCode: 'PERSISTENT_PWSH_TIMEOUT',
    markerStartPrefix: '__DSH_PERSISTENT_PWSH_START_',
    markerEndPrefix: '__DSH_PERSISTENT_PWSH_END_',
    wrapCommand: (command, marker) => {
      // Keep the wrapper on one physical line: PSReadLine renders the echoed
      // input, and a wrapped line would split the echo the extraction strips.
      // The echoed END nonce can never fabricate completion because the status
      // regex needs digits immediately after it and the echo continues with
      // quote characters.
      const body = quoteForPwsh(command)
      return `Write-Output '${marker.start}'; $LASTEXITCODE = $null; $__s = 1; try { Invoke-Expression "${body}"; $__ok = $? } catch { $__ok = $false }; if ($null -ne $LASTEXITCODE) { $__s = [int]$LASTEXITCODE } else { $__s = if ($__ok) { 0 } else { 1 } }; Write-Output ('${marker.end}' + $__s)`
    },
    // Terminal padding belongs to the status line, not to captured command output.
    statusRegex: /^(\d+) *\r?\n/,
    trimTrailingNewline: text => text.replace(/\r?\n$/, ''),
    // The PSReadLine echo carries the wrapper source (including both marker
    // nonces) before the real markers; stripping the wrapper covers the rare
    // case where the real START scrolled out and extraction fell back to the
    // echoed copy.
    stripEcho: (text, wrapper) => text.replaceAll(wrapper, ''),
    formatExitMarker: exitCode => (exitCode !== 0 ? `[exit code: ${exitCode}]` : undefined),
  })
}
