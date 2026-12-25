/** Supervisor command-line and readiness contract, kept free of process side effects. @module */

/** Command-line selection resolved from the provider configuration. */
export interface SupervisorOptions {
  /** Obscura executable. */
  executable: string
  /** MCP server exposed to the harness. */
  bridge: 'playwright' | 'native'
  /** Node executable that runs the pinned Playwright MCP entry. */
  mcpNode: string
  /** Pinned Playwright MCP CLI, required by the `playwright` bridge. */
  playwrightMcp?: string
  /** Enable the engine's stealth identity. */
  stealth: boolean
  /** Permit browser fetches to loopback and private addresses. */
  allowPrivateNetwork: boolean
  /** Directory that receives the readiness file; the Session working directory by default. */
  tempDir: string
}

/** Bound address the engine publishes once V8 is ready. */
export interface ReadyInfo {
  host: string
  port: number
  websocket_path: string
}

/**
 * Read one option value, rejecting a missing operand.
 * @param flag - option name for the error message.
 * @param value - following argument.
 * @returns The operand.
 */
function operand(flag: string, value: string | undefined): string {
  if (value === undefined || value.length === 0) throw /* plain-error: command-line argument error. */ new Error(`${flag} requires a value`)
  return value
}

/**
 * Parse the provider-supplied arguments.
 * @param argv - arguments after the script path.
 * @returns The resolved selection.
 */
export function parseArgs(argv: string[]): SupervisorOptions {
  const options: SupervisorOptions = {
    executable: 'obscura',
    bridge: 'playwright',
    mcpNode: process.execPath,
    stealth: false,
    allowPrivateNetwork: false,
    tempDir: process.cwd(),
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    switch (flag) {
      case '--executable':
        options.executable = operand(flag, value)
        index += 1
        break
      case '--bridge': {
        const bridge = operand(flag, value)
        if (bridge !== 'playwright' && bridge !== 'native') throw /* plain-error: command-line argument error. */ new Error(`--bridge must be playwright or native, got ${bridge}`)
        options.bridge = bridge
        index += 1
        break
      }
      case '--mcp-node':
        options.mcpNode = operand(flag, value)
        index += 1
        break
      case '--playwright-mcp':
        options.playwrightMcp = operand(flag, value)
        index += 1
        break
      case '--stealth':
        options.stealth = true
        break
      case '--allow-private-network':
        options.allowPrivateNetwork = true
        break
      case '--temp-dir':
        options.tempDir = operand(flag, value)
        index += 1
        break
      default:
        throw /* plain-error: command-line argument error. */ new Error(`unknown supervisor option ${String(flag)}`)
    }
  }
  if (options.bridge === 'playwright' && options.playwrightMcp === undefined) {
    throw /* plain-error: command-line argument error. */ new Error('the playwright bridge requires --playwright-mcp')
  }
  return options
}

/**
 * Build the engine flags shared by `serve` and `mcp`.
 * @param options - resolved selection.
 * @returns Engine flags.
 */
export function engineFlags(options: SupervisorOptions): string[] {
  const flags: string[] = []
  if (options.stealth) flags.push('--stealth')
  if (options.allowPrivateNetwork) flags.push('--allow-private-network')
  return flags
}

/**
 * Narrow a parsed readiness payload.
 * @param value - parsed JSON value.
 * @returns Whether the payload names a usable bound address.
 */
export function isReadyInfo(value: unknown): value is ReadyInfo {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.host === 'string' && record.host.length > 0
    && typeof record.port === 'number' && Number.isInteger(record.port) && record.port > 0
    && typeof record.websocket_path === 'string' && record.websocket_path.startsWith('/')
}
