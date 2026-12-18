/** Host marker for the experimental A2UI surface plugin (browser half lives in `./client`). */
export * from './schema.ts'

/** Host-side no-op: all behavior is provided by the client export. */
export function apply(): void {}
