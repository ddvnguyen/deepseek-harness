/** Stealth Chromium browser tools through an Obscura engine and Playwright MCP. @module */

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { mountSessionMcp } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Cordis identity for the Obscura browser provider. */
export const name = 'experimental-browser-use-obscura'

/** Services required for scoped MCP startup and prompt readiness checks. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']

/** MCP server that exposes the engine's browser to the model. */
export type ObscuraBridge = 'playwright' | 'native'

/** Engine and bridge settings shared by both browser modes. */
interface ObscuraCommonConfig {
  /** MCP bridge; `playwright` drives a launched engine through `@playwright/mcp`. */
  bridge?: ObscuraBridge
  /** Enable the engine's stealth identity. */
  stealth?: boolean
  /** Permit browser fetches to loopback and private addresses; off by default. */
  allowPrivateNetwork?: boolean
  /** Obscura executable; omission searches `OBSCURA_PATH`, then `PATH`. */
  executablePath?: string
  /** Bun executable that runs the per-Session supervisor; omission searches `BUN_PATH`, then `PATH`. */
  bunPath?: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
}

/** Launch one Obscura engine per live Session and bridge it to MCP. */
export interface ObscuraLaunchConfig extends ObscuraCommonConfig {
  /** Launch a new isolated engine for each live Session. */
  mode: 'launch'
}

/** Attach one live Session to an externally owned Obscura browser. */
export interface ObscuraAttachConfig extends Omit<ObscuraCommonConfig, 'bridge' | 'stealth' | 'allowPrivateNetwork' | 'executablePath'> {
  /** Exclusively attach one live Session to an existing browser. */
  mode: 'attach'
  /** HTTP(S) debugging URL or WS(S) browser debugging endpoint. */
  endpoint: string
}

/** Fixed launch or attachment choice for the Obscura provider. */
export type Config = ObscuraLaunchConfig | ObscuraAttachConfig

/** Validate the browser mode before any Session reserves browser use. */
export const Config: Schema<ObscuraAttachConfig | (Omit<ObscuraLaunchConfig, 'bridge' | 'stealth' | 'allowPrivateNetwork'> & {
  bridge?: ObscuraBridge
  stealth?: boolean
  allowPrivateNetwork?: boolean
}), Config> = Schema.union([
  Schema.object({
    mode: Schema.const('launch').required(),
    bridge: Schema.union([Schema.const('playwright'), Schema.const('native')]).default('playwright'),
    stealth: Schema.boolean().default(false),
    allowPrivateNetwork: Schema.boolean().default(false),
    executablePath: Schema.string().pattern(/\S/u),
    bunPath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
  }),
  Schema.object({
    mode: Schema.const('attach').required(),
    endpoint: Schema.string().required(),
    bunPath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
  }),
])

/**
 * Reject an invalid mode/endpoint combination before acquiring browser resources.
 * @param config - schema-validated browser selection.
 * @throws when attachment lacks a usable debugging endpoint.
 */
export function validateConfig(config: Config): void {
  if (config.mode !== 'attach') return
  let endpoint: URL
  try {
    endpoint = new URL(config.endpoint)
  } catch (error) {
    throw new Error('browser endpoint must be a valid HTTP(S) or WS(S) URL', { cause: error })
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) || /\s/u.test(config.endpoint)) {
    throw new Error('browser endpoint must be a valid HTTP(S) or WS(S) URL without whitespace')
  }
}

/**
 * Resolve the pinned Playwright MCP entry that bridges the engine's CDP endpoint.
 * @returns Absolute path to the upstream CLI script.
 */
function playwrightCli(): string {
  return join(dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json'))), 'cli.js')
}

/**
 * Expose Obscura's stealth browser tools in each live Session's scope.
 * The supervisor owns one engine per Session; browser state is not persisted by DSH.
 * @param ctx - provider context supplying browser use, Agents, tools, prompt assembly, and working directories.
 * @param config - validated browser choice and engine settings.
 */
export function apply(ctx: Context, config: Config): void {
  validateConfig(config)
  const env = Object.fromEntries(Object.keys(process.env)
    .filter(key => key.toUpperCase().startsWith('PLAYWRIGHT_MCP_'))
    .map(key => [key, '']))
  if (config.mode === 'attach') {
    mountSessionMcp(ctx, {
      name: 'obscura',
      exclusive: true,
      command: process.execPath,
      args: [playwrightCli(), '--browser', 'chromium', '--cdp-endpoint', config.endpoint],
      env,
      ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
    })
    return
  }
  const supervisor = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-experimental-browser-use-obscura/supervisor'))
  const bridge = config.bridge ?? 'playwright'
  const args = [
    supervisor,
    '--executable', config.executablePath ?? process.env.OBSCURA_PATH ?? 'obscura',
    '--bridge', bridge,
    '--mcp-node', process.execPath,
  ]
  if (bridge === 'playwright') args.push('--playwright-mcp', playwrightCli())
  if (config.stealth === true) args.push('--stealth')
  if (config.allowPrivateNetwork === true) args.push('--allow-private-network')
  mountSessionMcp(ctx, {
    name: 'obscura',
    exclusive: false,
    command: config.bunPath ?? process.env.BUN_PATH ?? 'bun',
    args,
    env,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}
