/** Bind-address policy for the webserver plugin; kept out of the plugin entry so the entry exports no extra values. */
import type { ForkConfig } from './index.ts'

/**
 * The wildcard rejection is stock behavior; only the dsh#02 fork opt-in lifts
 * it. It runs at plugin load (the constructor) because it needs `host` and
 * `fork` together, which a per-field schema transform cannot see.
 * @param host - the configured bind address, a concrete IPv4 or IPv6 literal.
 * @param isWildcard - whether `host` parses to the unspecified address in any spelling.
 * @param fork - the fork opt-ins; `allowWildcardHost: true` lifts the wildcard rejection.
 * @throws when `isWildcard` is true and the fork opt-in is absent.
 */
export function assertBindHost(host: string, isWildcard: boolean, fork?: ForkConfig): void {
  if (isWildcard && fork?.allowWildcardHost !== true) {
    throw new Error(`webserver: host ${JSON.stringify(host)} is an unspecified (wildcard) address, which is not supported: binding every interface would expose remote code execution to the network; bind one concrete IPv4 or IPv6 address of a local interface instead`)
  }
}
