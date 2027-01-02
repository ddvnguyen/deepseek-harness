/**
 * Shared non-plugin runtime kit for one-shot shell tools (`dsh-tool-bash` and
 * `dsh-tool-pwsh`).
 * @module @deepseek-ai/dsh-shell-tool-kit
 */

import z from '@deepseek-ai/schemastery'
import type { ShellToolConfig } from './tool.ts'

/** Runtime configuration schema shared by one-shot shell tool plugins. */
export const ShellToolConfigSchema: z<ShellToolConfig> = z.object({
  enableRunInBackground: z.boolean().default(true),
  promoteOnTimeout: z.boolean().default(true),
})

export { processJob, processOutcome, processSources, ringDelta } from './background.ts'
export type { ProcessJobHooks } from './background.ts'
export { parseExitStatus, renderJobRead, renderPromoted, renderResult } from './render.ts'
export type { ParsedExitStatus, RenderableShellResult } from './render.ts'
export {
  BACKGROUND_OUTPUT_PROPERTIES,
  BACKGROUND_UNAVAILABLE,
  applyShellTool,
  canonicalShellResult,
  presentShellCall,
  presentShellResult,
  shellLaunchFailure,
  toolAborted,
  validateShellArgs,
} from './tool.ts'
export type {
  ShellExecHostContext,
  ShellForegroundResult,
  ShellToolArgs,
  ShellToolConfig,
  ShellToolDialect,
} from './tool.ts'
