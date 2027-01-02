/**
 * Model-facing result rendering for the pwsh tool (re-exported from
 * `@deepseek-ai/dsh-shell-tool-kit`).
 *
 * @module @deepseek-ai/dsh-tool-pwsh/render
 */

export {
  renderJobRead as renderPwshJobRead,
  renderPromoted as renderPwshPromoted,
  renderResult as renderPwshResult,
} from '@deepseek-ai/dsh-shell-tool-kit'
export type { RenderableShellResult as RenderablePwshResult } from '@deepseek-ai/dsh-shell-tool-kit'
