/** Connection plugin configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'
import type { ConnectionRecoveryConfig } from './recovery-config.ts'

/** Browser authentication, request limits, and connection recovery configuration. */
export interface ConnectionConfig {
  /** Browser recovery timing; the browser receives it through its synced Config and reads it once when the plugin activates. */
  recovery?: Volatile<ConnectionRecoveryConfig>
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The fence accepts loopback and the
   * listener's own bind IP independently; other remote authorities require
   * an entry here. A non-canonical or non-bare authority fails plugin load.
   */
  trustedHosts?: string[]
  /** Maximum buffered JSON body for every `/api` request. Default: 300 MiB. */
  maxRequestBodyBytes?: number
  /**
   * dsh#02 fork opt-ins; absent or false is stock behavior.
   * @see ForkConnectionConfig
   */
  fork?: ForkConnectionConfig
}

/**
 * Switches that only the dsh#02 fork patch series adds. Every one defaults to
 * the stock upstream behavior, so a deployment must name it in its own config
 * for the fork to differ from upstream.
 */
export interface ForkConnectionConfig {
  /**
   * Serve the index and admit `/api` without a launch token or browser cookie.
   * A request is still admitted only when its Host passes the Host/Origin fence
   * (loopback, the listener's bind address, or `trustedHosts`); an untrusted
   * Host gets 403 and never reaches the owner Peer. For a deployment whose
   * perimeter (for example Cloudflare Access) already authenticates every
   * browser; PROD never sets it. @default false
   */
  noAuth?: boolean
}
