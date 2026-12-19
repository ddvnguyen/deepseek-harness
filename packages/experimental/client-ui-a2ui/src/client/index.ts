/** Browser entry for the experimental A2UI surface plugin. */
import type { Context } from '@deepseek-ai/cordis'
import { registerA2ui } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the A2UI fence layer and tool row.
 * @param ctx - Client runtime.
 */
export function apply(ctx: Context): void {
  registerA2ui(ctx)
}
