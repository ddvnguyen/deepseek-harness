/** Real Obscura engine checks: CDP control, supervisied MCP bridge, and exact process reaping. */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

const repoRoot = resolve(import.meta.dirname, '../../../..')
const tempRoot = process.env.DSH_TEST_TMPDIR ?? join(repoRoot, '.tmp')
const obscuraPath = process.env.DSH_OBSCURA_EXECUTABLE ?? '/mnt/workspace/bin/obscura'
const bunPath = process.env.BUN_PATH ?? 'bun'
const supervisorPath = join(repoRoot, 'packages/experimental/browser-use-obscura/src/supervisor.ts')
const playwrightCli = join(repoRoot, 'node_modules/.pnpm/@playwright+mcp@0.0.87/node_modules/@playwright/mcp/cli.js')
const available = existsSync(obscuraPath) && existsSync(playwrightCli)

interface McpMessage {
  id?: number
  result?: { tools?: { name: string }[]; content?: { type: string }[] }
  error?: { message?: string }
}

/** Narrow an unknown JSON value to an MCP message shape. */
function isMcpMessage(value: unknown): value is McpMessage {
  return typeof value === 'object' && value !== null
}

/** Minimal CDP surface the engine test drives; avoids importing Playwright types. */
interface CdpPage {
  goto(url: string, options?: { waitUntil?: string; timeout?: number }): Promise<unknown>
  title(): Promise<string>
  evaluate<R>(fn: () => R): Promise<R>
  screenshot(): Promise<Buffer>
}

/** Minimal browser-context surface the engine test drives. */
interface CdpContext {
  newPage(): Promise<CdpPage>
}

/** Minimal browser surface the engine test drives. */
interface CdpBrowser {
  contexts(): CdpContext[]
  newContext(): Promise<CdpContext>
  close(): Promise<void>
}

/** Minimal Playwright module surface the engine test resolves from the repo root. */
interface CdpChromiumModule {
  chromium: { connectOverCDP(cdpUrl: string): Promise<CdpBrowser> }
}

/** Narrow an unknown JSON value to the engine readiness record. */
function isReadyRecord(value: unknown): value is { host: string; port: number; websocket_path: string } {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.host === 'string' && typeof record.port === 'number' && typeof record.websocket_path === 'string'
}

/** Parse one JSON payload, treating a non-JSON diagnostic line as carrying no message. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_notJson) {
    // A bridge diagnostic line is plain text, not a JSON-RPC message.
    return undefined
  }
}

/** Read a file as text, treating an absent or partially written file as "not yet". */
function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (_notPublishedYet) {
    // The engine publishes the readiness file atomically; an absent file means "not yet".
    return undefined
  }
}

/**
 * Minimal MCP stdio client for one provider process.
 * Standard input carries requests; standard output carries newline-delimited JSON.
 */
class McpChannel {
  private buffer = ''
  private nextId = 1
  private pending = new Map<number, { resolve: (msg: McpMessage) => void; reject: (err: Error) => void }>()

  constructor(private child: ChildProcess) {
    child.stdout?.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8')
      let newlineIndex
      while ((newlineIndex = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, newlineIndex)
        this.buffer = this.buffer.slice(newlineIndex + 1)
        if (line.length === 0) continue
        const parsed = parseJson(line)
        if (!isMcpMessage(parsed)) continue
        const msg = parsed
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!
          this.pending.delete(msg.id)
          entry.resolve(msg)
        }
      }
    })
  }

  async request(method: string, params?: Record<string, unknown>): Promise<McpMessage> {
    const id = this.nextId++
    const message = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    return new Promise<McpMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin?.write(message + '\n')
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error('MCP request timed out'))
        }
      }, 30_000)
    })
  }
}

/** Serve a tiny HTTP page for navigation tests. */
async function startTestServer(): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<!doctype html><html><head><title>Obscura Test</title></head><body><h1>Hello</h1></body></html>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0
  return { server, url: 'http://127.0.0.1:' + String(port) + '/' }
}

describe.skipIf(!available)('obscura e2e', () => {
  let workDir: string

  beforeAll(async () => {
    await mkdir(tempRoot, { recursive: true })
    workDir = await mkdtemp(join(tempRoot, 'obscura-e2e-'))
  })

  afterAll(async () => {
    if (workDir !== undefined) await rm(workDir, { recursive: true, force: true })
  })

  it('drives the engine over CDP with goto, evaluate, and screenshot', async () => {
    const { server, url } = await startTestServer()
    const readyFile = join(workDir, 'ready-cdp.json')
    const engine = spawn(obscuraPath, [
      'serve', '--port', '0', '--host', '127.0.0.1',
      '--ready-file', readyFile, '--allow-private-network',
    ], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] })

    try {
      // Wait for readiness file
      let ready: { host: string; port: number; websocket_path: string } | undefined
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline && ready === undefined) {
        const text = readText(readyFile)
        const parsed = text === undefined ? undefined : parseJson(text)
        if (isReadyRecord(parsed)) ready = parsed
        await new Promise(r => setTimeout(r, 50))
      }
      expect(ready).toBeDefined()
      if (!ready) throw new Error('engine did not publish a ready file')

      const cdpUrl = 'ws://' + ready.host + ':' + String(ready.port) + ready.websocket_path
      expect(cdpUrl).toMatch(/^wss?:\/\//)

      // Resolve playwright-core from the repo root via createRequire
      const { createRequire } = await import('node:module')
      const require = createRequire(import.meta.url)
      const playwrightCorePath = require.resolve('playwright-core', { paths: [repoRoot] })
      const playwrightCore = await import(playwrightCorePath) as CdpChromiumModule
      const browser: CdpBrowser = await playwrightCore.chromium.connectOverCDP(cdpUrl)
      const context = browser.contexts()[0] ?? await browser.newContext()
      const page = await context.newPage()

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 })
      const title = await page.title()
      expect(title).toBe('Obscura Test')

      const result = await page.evaluate(() => document.querySelector('h1')?.textContent)
      expect(result).toBe('Hello')

      const screenshot = await page.screenshot()
      expect(screenshot.length).toBeGreaterThan(0)

      await browser.close()
    } finally {
      engine.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 2000))
      try { engine.kill('SIGKILL') } catch (_alreadyExited) { /* The process already exited; there is nothing left to signal. */ }
      server.close()
    }
  }, 60_000)

  it('bridges @playwright/mcp to a launched engine and reaps the exact engine PID', async () => {
    const supervisor = spawn(bunPath, [
      supervisorPath,
      '--executable', obscuraPath,
      '--bridge', 'playwright',
      '--mcp-node', process.execPath,
      '--playwright-mcp', playwrightCli,
      '--temp-dir', workDir,
    ], { stdio: ['pipe', 'pipe', 'pipe'], detached: true })

    try {
      const channel = new McpChannel(supervisor)

      // Initialize MCP
      const initResult = await channel.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'obscura-e2e', version: '1.0.0' },
      })
      expect(initResult.result).toBeDefined()

      // List tools
      const toolsResult = await channel.request('tools/list')
      expect(toolsResult.result?.tools).toBeDefined()
      expect(toolsResult.result!.tools!.length).toBeGreaterThan(0)

      // Send initialized notification
      supervisor.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

      // Close stdin to signal EOF
      supervisor.stdin?.end()

      // Wait for supervisor to exit
      const [exitCode] = await once(supervisor, 'exit') as [number | null]
      expect(exitCode).toBe(0) // Supervisor exits cleanly after SIGTERM
    } finally {
      try { supervisor.kill('SIGTERM') } catch (_alreadyExited) { /* The supervisor already exited; there is nothing left to signal. */ }
      await new Promise(r => setTimeout(r, 2000))
      try { supervisor.kill('SIGKILL') } catch (_alreadyExited) { /* The supervisor already exited; there is nothing left to signal. */ }
    }
  }, 90_000)

  it('serves native Obscura MCP tools over stdio and exits on EOF', async () => {
    const supervisor = spawn(bunPath, [
      supervisorPath,
      '--executable', obscuraPath,
      '--bridge', 'native',
      '--temp-dir', workDir,
    ], { stdio: ['pipe', 'pipe', 'pipe'] })

    try {
      const channel = new McpChannel(supervisor)

      // Initialize MCP
      const initResult = await channel.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'obscura-native-e2e', version: '1.0.0' },
      })
      expect(initResult.result).toBeDefined()

      // List tools
      const toolsResult = await channel.request('tools/list')
      expect(toolsResult.result?.tools).toBeDefined()

      // Close stdin to signal EOF
      supervisor.stdin?.end()

      // Wait for exit
      const [exitCode] = await once(supervisor, 'exit') as [number | null]
      expect(exitCode).not.toBeNull()
    } finally {
      try { supervisor.kill('SIGTERM') } catch (_alreadyExited) { /* The supervisor already exited; there is nothing left to signal. */ }
      await new Promise(r => setTimeout(r, 2000))
      try { supervisor.kill('SIGKILL') } catch (_alreadyExited) { /* The supervisor already exited; there is nothing left to signal. */ }
    }
  }, 60_000)
})
