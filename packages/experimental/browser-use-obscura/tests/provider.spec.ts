import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { mountSessionMcp } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import * as Provider from '../src/index.ts'

vi.mock('@deepseek-ai/dsh-experimental-browser-use-runtime/mcp', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-experimental-browser-use-runtime/mcp')>(),
  mountSessionMcp: vi.fn(),
}))
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

it('exports its Cordis identity', () => {
  expect(Provider.name).toBe('experimental-browser-use-obscura')
  expect(Provider.inject).toEqual(['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory'])
  expect('default' in Provider).toBe(false)
})

it('defaults a launch to the playwright bridge without stealth or private-network access', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch' }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options).toMatchObject({
    name: 'obscura',
    exclusive: false,
  })
  expect(options.command).toContain('bun')
  expect(options.args).toContain('--bridge')
  expect(options.args).toContain('playwright')
  expect(options.args).not.toContain('--stealth')
  expect(options.args).not.toContain('--allow-private-network')
})

it('keeps an explicit native bridge and engine settings', () => {
  Provider.apply(new Context(), Provider.Config({
    mode: 'launch',
    bridge: 'native',
    stealth: true,
    allowPrivateNetwork: true,
    executablePath: '/opt/obscura',
    bunPath: '/opt/bun',
  }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.args).toContain('--bridge')
  expect(options.args).toContain('native')
  expect(options.args).toContain('--stealth')
  expect(options.args).toContain('--allow-private-network')
  expect(options.args).toContain('/opt/obscura')
  expect(options.command).toBe('/opt/bun')
})

it('accepts an attach configuration with a browser endpoint', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint: 'ws://127.0.0.1:9222/devtools/browser' }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options).toMatchObject({
    name: 'obscura',
    exclusive: true,
    command: process.execPath,
  })
  expect(options.args).toContain('--cdp-endpoint')
  expect(options.args).toContain('ws://127.0.0.1:9222/devtools/browser')
})

it('rejects an attach configuration without a usable endpoint', () => {
  expect(() => {
    Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint: 'invalid-url' }))
  }).toThrow('browser endpoint')
  expect(mountSessionMcp).not.toHaveBeenCalled()

  expect(() => {
    Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint: 'ws://127.0.0.1:9222/dev tools/browser' }))
  }).toThrow('browser endpoint')
  expect(mountSessionMcp).not.toHaveBeenCalled()
})

it('rejects an unknown bridge name', () => {
  expect(() => {
    Provider.apply(new Context(), Provider.Config({ mode: 'launch', bridge: 'cdp' } as never))
  }).toThrow()
  expect(mountSessionMcp).not.toHaveBeenCalled()
})

it('falls back to the engine and Bun environment paths', () => {
  vi.stubEnv('OBSCURA_PATH', '/env/obscura')
  vi.stubEnv('BUN_PATH', '/env/bun')
  Provider.apply(new Context(), Provider.Config({ mode: 'launch' }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.command).toBe('/env/bun')
  expect(options.args).toContain('/env/obscura')
})

it('passes an explicit tool-call timeout through both modes', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', toolCallTimeoutMs: 2500 }))
  expect(vi.mocked(mountSessionMcp).mock.calls[0]![1].toolCallTimeoutMs).toBe(2500)
  Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint: 'http://127.0.0.1:9222', toolCallTimeoutMs: 3000 }))
  expect(vi.mocked(mountSessionMcp).mock.calls[1]![1].toolCallTimeoutMs).toBe(3000)
})

it('leaves the tool-call timeout unset when the configuration omits it', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch' }))
  expect(vi.mocked(mountSessionMcp).mock.calls[0]![1]).not.toHaveProperty('toolCallTimeoutMs')
})

it('withholds inherited Playwright MCP overrides from the connector environment', () => {
  vi.stubEnv('PLAYWRIGHT_MCP_TOKEN', 'secret')
  vi.stubEnv('playwright_mcp_lowercase', 'secret')
  vi.stubEnv('UNRELATED_SETTING', 'kept')
  Provider.apply(new Context(), Provider.Config({ mode: 'launch' }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.env).toStrictEqual({ PLAYWRIGHT_MCP_TOKEN: '', playwright_mcp_lowercase: '' })
})
