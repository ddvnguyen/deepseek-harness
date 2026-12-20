/** Host marker for the experimental A2UI surface plugin (browser half lives in `./client`). */

export { validateA2uiValue } from './types.ts'
export type {
  A2uiEnvelopeDiagnosis,
  A2uiUserAction,
  TrustedA2uiComponentName,
  ValidatedA2uiPayload,
} from './types.ts'

/** Host-side no-op: all behavior is provided by the client export. */
export function apply(): void {}
