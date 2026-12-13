/** Per-Session Obscura supervisor: owns one engine, one MCP bridge, and their teardown. @module */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** Command-line selection resolved from the provider configuration. */
interface SupervisorOptions {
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
interface ReadyInfo {
  host: string
  port: number
  websocket_path: string
}

const READY_TIMEOUT_MS = 20_000
const READY_POLL_MS = 50
const STOP_GRACE_MS = 3_000

/**
 * Read one option value, rejecting a missing operand.
 * @param flag - option name for the error message.
 * @param value - following argument.
 * @returns The operand.
 */
function operand(flag: string, value: string | undefined): string {
  if (value === undefined || value.length === 0) throw new Error(`${flag} requires a value`)
  return value
}

/**
 * Parse the provider-supplied arguments.
 * @param argv - arguments after the script path.
 * @returns The resolved selection.
 */
function parseArgs(argv: string[]): SupervisorOptions {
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
        if (bridge !== 'playwright' && bridge !== 'native') throw new Error(`--bridge must be playwright or native, got ${bridge}`)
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
        throw new Error(`unknown supervisor option ${String(flag)}`)
    }
  }
  if (options.bridge === 'playwright' && options.playwrightMcp === undefined) {
    throw new Error('the playwright bridge requires --playwright-mcp')
  }
  return options
}

/**
 * Build the engine flags shared by `serve` and `mcp`.
 * @param options - resolved selection.
 * @returns Engine flags.
 */
function engineFlags(options: SupervisorOptions): string[] {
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
function isReadyInfo(value: unknown): value is ReadyInfo {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.host === 'string' && record.host.length > 0
    && typeof record.port === 'number' && Number.isInteger(record.port) && record.port > 0
    && typeof record.websocket_path === 'string' && record.websocket_path.startsWith('/')
}

/**
 * Read the engine's readiness file, treating a missing or partial file as "not yet".
 * @param path - readiness file the engine writes.
 * @returns The parsed payload, or `undefined` while the file is absent or incomplete.
 */
function readReadyFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (_notPublishedYet) {
    // The engine publishes the file atomically once; a missing or partial read means "not yet".
    return undefined
  }
}

/**
 * Await the engine's atomically published readiness file.
 * @param path - readiness file the engine writes.
 * @returns The published address.
 * @throws when the engine does not publish within the startup budget.
 */
async function waitReady(path: string): Promise<ReadyInfo> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    const parsed = readReadyFile(path)
    if (isReadyInfo(parsed)) return parsed
    await new Promise<void>(resolve => setTimeout(resolve, READY_POLL_MS))
  }
  throw new Error(`obscura did not publish a ready file at ${path} within ${READY_TIMEOUT_MS} ms`)
}

/**
 * Signal one owned process group.
 * @param pid - leader PID of the detached group.
 * @param signal - termination signal.
 * @returns Whether the group received the signal.
 */
function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal)
  } catch (_groupGone) {
    // The process group is already gone or the child was never detached; signal the child directly.
    return false
  }
  return true
}

/**
 * Signal one owned process group, falling back to the direct child.
 * @param child - owned process, if any.
 * @param signal - termination signal.
 */
function stop(child: ChildProcess | undefined, signal: NodeJS.Signals): void {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return
  if (child.pid !== undefined && signalGroup(child.pid, signal)) return
  try {
    child.kill(signal)
  } catch (_exitRacedSignal) {
    // The child exited between the liveness check and the signal; nothing is left to stop.
  }
}

/**
 * Wait for one child to exit, or for the grace budget to expire.
 * @param child - owned process, if any.
 * @param timeoutMs - maximum wait.
 */
async function exited(child: ChildProcess | undefined, timeoutMs: number): Promise<void> {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return
  await Promise.race([
    new Promise<void>(resolve => child.once('exit', () => { resolve() })),
    new Promise<void>(resolve => setTimeout(resolve, timeoutMs)),
  ])
}

/**
 * Run the supervisor until the MCP bridge exits or the host stops it.
 * Standard input, output, and error stay with the bridge, so MCP traffic never
 * passes through this process; only diagnostics use the shared stderr.
 * @returns Process exit code.
 */
async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2))
  const work = mkdtempSync(join(options.tempDir, '.dsh-obscura-'))
  const readyFile = join(work, 'ready.json')
  let engine: ChildProcess | undefined
  let bridge: ChildProcess | undefined
  let stopping = false

  const cleanup = (): void => {
    rmSync(work, { recursive: true, force: true })
  }
  const killAll = (signal: NodeJS.Signals): void => {
    stop(bridge, signal)
    stop(engine, signal)
  }
  const shutdown = async (code: number): Promise<number> => {
    if (stopping) return code
    stopping = true
    killAll('SIGTERM')
    await exited(bridge, STOP_GRACE_MS)
    await exited(engine, STOP_GRACE_MS)
    killAll('SIGKILL')
    cleanup()
    return code
  }
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      void shutdown(0).then(code => process.exit(code))
    })
  }

  try {
    if (options.bridge === 'native') {
      bridge = spawn(options.executable, ['mcp', ...engineFlags(options)], { stdio: 'inherit' })
      const code = await new Promise<number>((resolve, reject) => {
        bridge?.once('error', reject)
        bridge?.once('exit', (exitCode) => { resolve(exitCode ?? 1) })
      })
      return await shutdown(code)
    }

    engine = spawn(options.executable, [
      'serve',
      '--port', '0',
      '--host', '127.0.0.1',
      '--ready-file', readyFile,
      ...engineFlags(options),
    ], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] })
    console.error(`obscura supervisor: engine pid ${String(engine.pid)}`)
    const engineExit = new Promise<number>((resolve, reject) => {
      engine?.once('error', reject)
      engine?.once('exit', (exitCode) => { resolve(exitCode ?? 1) })
    })
    const ready = await Promise.race([
      waitReady(readyFile),
      engineExit.then((code) => {
        throw new Error(`obscura serve exited with code ${String(code)} before publishing a ready file`)
      }),
    ])
    const endpoint = `ws://${ready.host}:${String(ready.port)}${ready.websocket_path}`
    console.error(`obscura supervisor: cdp ${endpoint}`)
    bridge = spawn(options.mcpNode, [
      options.playwrightMcp ?? '',
      '--browser', 'chromium',
      '--cdp-endpoint', endpoint,
    ], { stdio: 'inherit' })
    const code = await new Promise<number>((resolve, reject) => {
      bridge?.once('error', reject)
      bridge?.once('exit', (exitCode) => { resolve(exitCode ?? 1) })
    })
    return await shutdown(code)
  } catch (error) {
    killAll('SIGKILL')
    cleanup()
    throw error
  }
}

/**
 * Start the supervisor and record its exit code without a module-scope await.
 */
async function start(): Promise<void> {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error('obscura supervisor failed:', error)
    process.exitCode = 1
  }
}

void start()
