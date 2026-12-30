import { expect, it } from 'vitest'
import { engineFlags, isReadyInfo, parseArgs } from '../src/args.ts'

it('defaults to the playwright bridge with no engine flags', () => {
  const options = parseArgs(['--playwright-mcp', '/opt/mcp/cli.js'])
  expect(options).toEqual({
    executable: 'obscura',
    bridge: 'playwright',
    mcpNode: process.execPath,
    playwrightMcp: '/opt/mcp/cli.js',
    stealth: false,
    allowPrivateNetwork: false,
    tempDir: process.cwd(),
  })
  expect(engineFlags(options)).toEqual([])
})

it('reads every explicit option', () => {
  const options = parseArgs([
    '--executable', '/opt/obscura',
    '--bridge', 'native',
    '--mcp-node', '/opt/node',
    '--stealth',
    '--allow-private-network',
    '--temp-dir', '/work',
  ])
  expect(options).toMatchObject({
    executable: '/opt/obscura',
    bridge: 'native',
    mcpNode: '/opt/node',
    stealth: true,
    allowPrivateNetwork: true,
    tempDir: '/work',
  })
  expect(engineFlags(options)).toEqual(['--stealth', '--allow-private-network'])
})

it('rejects a flag without an operand', () => {
  expect(() => parseArgs(['--executable'])).toThrow('--executable requires a value')
  expect(() => parseArgs(['--executable', ''])).toThrow('--executable requires a value')
  expect(() => parseArgs(['--bridge'])).toThrow('--bridge requires a value')
  expect(() => parseArgs(['--mcp-node'])).toThrow('--mcp-node requires a value')
  expect(() => parseArgs(['--playwright-mcp'])).toThrow('--playwright-mcp requires a value')
  expect(() => parseArgs(['--temp-dir'])).toThrow('--temp-dir requires a value')
})

it('rejects an unknown bridge and an unknown option', () => {
  expect(() => parseArgs(['--bridge', 'cdp'])).toThrow('--bridge must be playwright or native, got cdp')
  expect(() => parseArgs(['--headless'])).toThrow('unknown supervisor option --headless')
})

it('requires the pinned Playwright MCP entry for the playwright bridge', () => {
  expect(() => parseArgs([])).toThrow('the playwright bridge requires --playwright-mcp')
})

it('accepts a readiness payload with a bound address', () => {
  expect(isReadyInfo({ host: '127.0.0.1', port: 9222, websocket_path: '/devtools/browser' })).toBe(true)
})

it('rejects readiness payloads that do not name a usable address', () => {
  expect(isReadyInfo(null)).toBe(false)
  expect(isReadyInfo('127.0.0.1:9222')).toBe(false)
  expect(isReadyInfo({})).toBe(false)
  expect(isReadyInfo({ host: '', port: 9222, websocket_path: '/devtools/browser' })).toBe(false)
  expect(isReadyInfo({ host: '127.0.0.1', port: 0, websocket_path: '/devtools/browser' })).toBe(false)
  expect(isReadyInfo({ host: '127.0.0.1', port: 1.5, websocket_path: '/devtools/browser' })).toBe(false)
  expect(isReadyInfo({ host: '127.0.0.1', port: '9222', websocket_path: '/devtools/browser' })).toBe(false)
  expect(isReadyInfo({ host: '127.0.0.1', port: 9222, websocket_path: 'devtools/browser' })).toBe(false)
  expect(isReadyInfo({ host: '127.0.0.1', port: 9222 })).toBe(false)
})
