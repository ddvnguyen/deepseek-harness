/** Bind-address policy for the webserver plugin; kept out of the plugin entry so the entry exports no extra values. */

/**
 * Switches that only the dsh#02 fork patch series adds. Every one defaults to
 * the stock upstream behavior, so a deployment must name it in its own config
 * for the fork to differ from upstream.
 */
export interface ForkConfig {
  /**
   * Accept the unspecified bind address (`0.0.0.0`, `::`) instead of rejecting
   * it at load. Binding every interface is safe only behind an external
   * perimeter and the connection plugin's `trustedHosts` Host fence; PROD never
   * sets it. @default false
   */
  allowWildcardHost?: boolean
}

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
    throw /* plain-error: wildcard bind address rejected by policy */ new Error(`webserver: host ${JSON.stringify(host)} is an unspecified (wildcard) address, which is not supported: binding every interface would expose remote code execution to the network; bind one concrete IPv4 or IPv6 address of a local interface instead`)
  }
}
