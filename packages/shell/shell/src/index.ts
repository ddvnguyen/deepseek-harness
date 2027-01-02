/**
 * Service Definition for the `ctx.shell` capability seam, covering foreground commands and background process
 * handles. Job ids, ownership, polling, and notices belong to
 * `@deepseek-ai/dsh-jobs`, keeping executors independent of sessions.
 * @module @deepseek-ai/dsh-shell
 */

import z from '@deepseek-ai/schemastery'
import { ShellExecutor } from './service.ts'
import { DEFAULT_GRACE_MS, DEFAULT_MAX_SPILL_BYTES } from './local.ts'

/** Common Schemastery config fields shared by `bash-local` and `pwsh-local`. */
export const LOCAL_SHELL_CONFIG_FIELDS = {
  cwd: z.string().volatile(),
  timeoutMs: z.number().default(120_000).volatile(),
  maxTimeoutMs: z.number().default(600_000).volatile(),
  maxOutputBytes: z.number().default(64_000).volatile(),
  maxSpillBytes: z.number().default(DEFAULT_MAX_SPILL_BYTES).volatile(),
  graceMs: z.number().default(DEFAULT_GRACE_MS).volatile(),
}

export { ShellExecutor } from './service.ts'
export { DSH_ENV_PREFIX } from './types.ts'
export type {
  ShellExecRequest,
  ShellExecSpec,
  ShellExecution,
  ShellExpiryPolicy,
  ShellProcess,
  ShellProcessRead,
  ShellProcessStatus,
  ShellProgram,
  ShellRunResult,
  ShellSandboxInfo,
  CollectedOutput,
  DshEnvironment,
  DshEnvironmentKey,
} from './types.ts'
export { parseExitStatus } from './render.ts'
export type { ParsedExitStatus } from './render.ts'
export {
  DEFAULT_GRACE_MS,
  DEFAULT_MAX_SPILL_BYTES,
  LocalShellExecutor,
  assertServiceableLocalShellConfig,
  localShellConfigFields,
} from './local.ts'
export type { LocalShellConfig } from './local.ts'
export { SandboxShellHelper, createSandboxShellExecutor, decorateShellResult } from './sandbox.ts'
export type { ExecuteArgvFn } from './sandbox.ts'

export default ShellExecutor
