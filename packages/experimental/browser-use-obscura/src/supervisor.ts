/** Per-Session Obscura supervisor: owns one engine, one MCP bridge, and their teardown. @module */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { engineFlags, isReadyInfo, parseArgs, type ReadyInfo } from './args.ts'

const READY_TIMEOUT_MS = 20_000
const READY_POLL_MS = 50
const STOP_GRACE_MS = 3_000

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
  throw /* plain-error: supervisor process startup failure. */ new Error(`obscura did not publish a ready file at ${path} within ${READY_TIMEOUT_MS} ms`)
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
 * Resolve once one child exits, or reject if it cannot be started.
 * @param child - owned process whose exit the caller is waiting on.
 * @returns The child's exit code, treating a signal exit as failure.
 */
function awaitExit(child: ChildProcess): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (exitCode) => { resolve(exitCode ?? 1) })
  })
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
      return await shutdown(await awaitExit(bridge))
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
        throw /* plain-error: supervisor process startup failure. */ new Error(`obscura serve exited with code ${String(code)} before publishing a ready file`)
      }),
    ])
    const endpoint = `ws://${ready.host}:${String(ready.port)}${ready.websocket_path}`
    console.error(`obscura supervisor: cdp ${endpoint}`)
    bridge = spawn(options.mcpNode, [
      options.playwrightMcp ?? '',
      '--browser', 'chromium',
      '--cdp-endpoint', endpoint,
    ], { stdio: 'inherit' })
    return await shutdown(await awaitExit(bridge))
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
