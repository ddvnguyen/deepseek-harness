import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionInput, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunRequest, PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import ToolRuntime, { RUN_CODE_NAME, defineTool } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session as SessionInterface, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { createScope } from '@deepseek-ai/dsh-scope'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import type { Scope } from '@deepseek-ai/dsh-scope'
import { PtcToolRegistry, Config } from '../src/index.ts'
import {
  CODEMODE_SEARCH_MAX_LIMIT,
  DEFAULT_CORE_TOOLS,
  DEFAULT_NATIVE_TOOLS,
  codemodeCatalog,
  codemodeSdkEntries,
  createCodemodeBindings,
  renderCodemodeDeclaration,
  resolveNativeTools,
  searchCodemodeCatalog,
  toolNamespace,
  type CodemodeToolEntry,
} from '../src/codemode.ts'

const testToolSignal = new AbortController().signal

/**
 * Codemode presentation tier: the `codemode` presentation option over PTC, the
 * on-demand discovery namespace, and the compact skill/tool catalog contracts.
 * Assembly assertions reuse the tip harness shape (an in-repo fake runtime).
 */

/** A scriptable in-repo PtcRuntime: each test sets `behavior` to drive the bindings however it needs. */
class FakeRuntime extends PtcRuntime {
  resolve(request: import('@deepseek-ai/dsh-ptc-runtime').PtcRunRequest): import('@deepseek-ai/dsh-ptc-runtime').PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 } }

  readonly language = 'typescript'
  readonly isolation = 'fake'
  behavior: (request: PtcRunRequest) => Promise<PtcRunResult> = () => Promise.resolve({ output: [] })
  lastRequest?: PtcRunRequest

  run(request: PtcRunRequest): Promise<PtcRunResult> {
    this.lastRequest = request
    return this.behavior(request)
  }
}

/** Output from a program that explicitly prints a selected JSON value. */
function printed(value: unknown): PtcRunResult {
  return { output: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] }
}

interface SetupOptions {
  presentation?: 'ptc' | 'codemode'
  coreTools?: string[]
  nativeTools?: string[]
  runtime?: false
}

async function setup(options: SetupOptions = {}) {
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const executor = new PtcToolRegistry(ctx, { name: RUN_CODE_NAME, config: {
    ...options.presentation !== undefined ? { presentation: options.presentation } : {},
    ...options.coreTools !== undefined ? { coreTools: options.coreTools } : {},
    ...options.nativeTools !== undefined ? { nativeTools: options.nativeTools } : {},
  } })
  executor.mountRoot()
  let runtime: FakeRuntime | undefined
  if (options.runtime !== false) {
    await ctx.plugin(FakeRuntime)
    runtime = ctx.ptcRuntime as FakeRuntime
  }
  return { ctx, executor, systemPrompt: ctx.systemPrompt, runtime: runtime! }
}

/** Register one trivial tool; returns the calls it received. */
function registerTool(ctx: Context, name: string, description: string): unknown[] {
  const calls: unknown[] = []
  ctx.tools.register(defineTool({
    name,
    description,
    parameters: { value: { type: 'string', required: true } },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute(args) {
      calls.push(args)
      return Promise.resolve(`${name}:${args.value}`)
    },
  }))
  return calls
}

/** Invoke one raw call through the selected model executor. */
async function executeCall(ctx: Context, input: ToolExecutionInput): Promise<ToolExecutionResult> {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: input.callId, name: input.name, arguments: JSON.stringify(input.arguments) }],
    signal: input.signal,
    ...input.agent === undefined ? {} : { agent: input.agent },
  })
  return batch.results[0]!.result
}

/** Dispatch run_code through a single-call batch. */
async function runCode(
  ctx: Context,
  code: string,
  extras: { agent?: Agent } = {},
): Promise<ToolExecutionResult> {
  return executeCall(ctx, {
    signal: testToolSignal,
    callId: brandString<ToolCallId>('call-1'),
    name: RUN_CODE_NAME,
    arguments: { code, description: 'Run the test program' },
    ...extras.agent ? { agent: extras.agent } : {},
  })
}

/** Mint an agent scope configured like production that can register scoped tool policy. */
async function mintAgentScope(ctx: Context, name = 'scoped'): Promise<{ scope: Scope; agent: Agent }> {
  const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(name) })
  const agent = { ctx, id: session.id, session: session as SessionInterface } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, {
    inject: ['tools', 'systemPrompt'],
  }))
  return { scope, agent }
}

/** Assemble one model step's prompt, where the program declarations render. */
async function assembleStep(ctx: Context) {
  const { agent } = await mintAgentScope(ctx, 'step-agent')
  return ctx.systemPrompt.assemble({ scope: agent, toolStep: ToolStep.capture(ctx.tools, agent) })
}

/** A structural fake of the owning agent: captures session appends. */
function fakeAgent(): { agent: Agent; events: { type: string; data: unknown }[] } {
  const events: { type: string; data: unknown }[] = []
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const agent = {
    ctx,
    session: {
      header: { cwd: '/workspace' },
      append: (type: string, data: unknown) => { events.push({ type, data }) },
    },
  } as Agent
  return { agent, events }
}

/** One SDK catalog entry for direct discovery-helper tests. */
function entry(name: string, description: string): CodemodeToolEntry {
  return {
    name,
    description,
    namespace: toolNamespace(name),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { value: { type: 'string', description: 'The value to echo.' } },
      required: ['value'],
    },
    output: { type: 'string' },
  }
}

const catalog: CodemodeToolEntry[] = [
  entry('read', 'Read a file from the workspace.'),
  entry('workflow', 'Run a multi-step deployment workflow.'),
  entry('mcp__srv__get', 'Fetch a resource from the srv MCP server.'),
]

describe('codemode presentation', () => {
  it('ships core filesystem/shell/interaction tools plus the skill loader as defaults', () => {
    expect([...DEFAULT_CORE_TOOLS].sort()).toEqual(
      ['ask_user_question', 'bash', 'edit', 'glob', 'grep', 'read', 'skill', 'write'].sort(),
    )
  })

  it('defaults to ptc and validates presentation and core tools in configuration', () => {
    expect(Config({}).presentation).toBe('ptc')
    expect(Config({ presentation: 'codemode' }).presentation).toBe('codemode')
    expect(() => Config({ presentation: 'both' } as never)).toThrow()
    expect(() => Config({ coreTools: [] })).toThrow()
    expect(() => Config({ coreTools: ['read', 42 as never] })).toThrow()
  })

  it('recommends the control-plane native set and defaults to no native tools', () => {
    expect([...DEFAULT_NATIVE_TOOLS].sort()).toEqual(
      ['ask_user_question', 'exit_plan_mode', 'skill', 'todo_write'].sort(),
    )
    expect(Config({}).nativeTools).toEqual([])
  })

  it('validates native tools in configuration', () => {
    expect(Config({ nativeTools: ['skill'] }).nativeTools).toEqual(['skill'])
    expect(() => Config({ nativeTools: [''] })).toThrow()
    expect(() => Config({ nativeTools: ['skill', 42 as never] })).toThrow()
  })

  it("mode 'ptc' declares every tool and carries no discovery footer (non-regression)", async () => {
    const { ctx } = await setup({ presentation: 'ptc' })
    try {
      registerTool(ctx, 'read', 'Read a file from the workspace.')
      registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      const assembly = await assembleStep(ctx)
      expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
      expect(sdk?.text).toContain('tools.read:')
      expect(sdk?.text).toContain('tools.workflow:')
      expect(sdk?.text).not.toContain('On-demand tool discovery')
      const rule = assembly.sections.find(section => section.name === 'tools:ptc-only')
      expect(rule?.text).not.toContain('ALL_TOOLS')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('codemode contributes exactly [run_code] and states the codemode-only rule', async () => {
    const { ctx } = await setup({ presentation: 'codemode' })
    try {
      registerTool(ctx, 'read', 'Read a file.')
      const assembly = await assembleStep(ctx)
      expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
      const rule = assembly.sections.find(section => section.name === 'tools:ptc-only')
      expect(rule?.text).toContain(`\`${RUN_CODE_NAME}\` is the only tool you can call directly`)
      expect(rule?.text).toContain('core tools only')
      expect(rule?.text).toContain('ALL_TOOLS')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('codemode renders core declarations only, plus the discovery footer', async () => {
    const { ctx } = await setup({ presentation: 'codemode' })
    try {
      registerTool(ctx, 'read', 'Read a file from the workspace.')
      registerTool(ctx, 'edit', 'Edit a file in the workspace.')
      registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      registerTool(ctx, 'mcp__srv__get', 'Fetch a resource from the srv MCP server.')
      const assembly = await assembleStep(ctx)
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
      expect(sdk?.text).toContain('tools.read:')
      expect(sdk?.text).toContain('tools.edit:')
      expect(sdk?.text).not.toContain('tools.workflow:')
      expect(sdk?.text).not.toContain('tools.mcp__srv__get:')
      expect(sdk?.text).toContain('On-demand tool discovery')
      expect(sdk?.text).toContain('codemode.searchTools')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('omits core names that are not registered instead of failing the assembly', async () => {
    const { ctx } = await setup({ presentation: 'codemode', coreTools: ['does-not-exist', 'read'] })
    try {
      registerTool(ctx, 'read', 'Read a file.')
      const assembly = await assembleStep(ctx)
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
      expect(sdk?.text).toContain('tools.read:')
      expect(sdk?.text).toContain('On-demand tool discovery')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('denies a model-direct native-tool call under codemode as UNKNOWN_TOOL', async () => {
    const { ctx } = await setup({ presentation: 'codemode' })
    try {
      registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      const result = await executeCall(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>('call-1'),
        name: 'workflow',
        arguments: { value: 'hello' },
      })
      expect(result.isError).toBe(true)
      expect(result.error?.info?.code).toBe('UNKNOWN_TOOL')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('exposes a codemode discovery namespace beside tools, and omitted tools still dispatch', async () => {
    const { ctx, runtime } = await setup({ presentation: 'codemode' })
    try {
      const calls = registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      registerTool(ctx, 'read', 'Read a file from the workspace.')
      registerTool(ctx, 'mcp__srv__get', 'Fetch a resource from the srv MCP server.')
      const { agent } = fakeAgent()
      runtime.behavior = async (request) => {
        expect(request.bindings.map(binding => binding.global)).toEqual(['tools', 'codemode'])
        const codemode = request.bindings[1]!.functions
        expect(Object.keys(codemode).sort()).toEqual(
          ['ALL_TOOLS', 'api', 'describeNamespace', 'describeTool', 'searchTools'].sort(),
        )
        const catalogRows = await codemode.ALL_TOOLS!({}) as { name: string; namespace: string }[]
        expect(catalogRows.find(row => row.name === 'workflow')).toEqual({
          name: 'workflow',
          description: 'Run a multi-step deployment workflow.',
          namespace: 'local',
        })
        expect(catalogRows.find(row => row.name === 'mcp__srv__get')?.namespace).toBe('srv')
        const found = await codemode.searchTools!({ query: 'deployment workflow' }) as { name: string }[]
        expect(found.map(row => row.name)).toContain('workflow')
        const described = await codemode.describeTool!({ name: 'workflow' }) as { declaration: string }
        expect(described.declaration).toContain('declare function')
        // The omitted tool is still bound and dispatchable from the program.
        const value = await request.bindings[0]!.functions.workflow!({ value: 'run' })
        return printed(value)
      }
      const result = await runCode(ctx, 'discover then dispatch', { agent })
      expect(result.isError).toBe(false)
      expect(calls).toEqual([{ value: 'run' }])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('exposes no discovery namespace under ptc', async () => {
    const { ctx, runtime } = await setup({ presentation: 'ptc' })
    try {
      registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      runtime.behavior = async (request) => {
        expect(request.bindings.map(binding => binding.global)).toEqual(['tools'])
        return printed('done')
      }
      expect((await runCode(ctx, 'no discovery')).isError).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('resolves MCP namespace instructions from the mcp:<server> prompt section', async () => {
    const { ctx, runtime } = await setup({ presentation: 'codemode' })
    try {
      registerTool(ctx, 'mcp__srv__get', 'Fetch a resource from the srv MCP server.')
      registerTool(ctx, 'mcp__other__x', 'Another namespaced tool.')
      ctx.systemPrompt.section({
        name: 'mcp:srv',
        order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
        interpolate: false,
        text: 'srv server instructions',
      })
      const { agent } = await mintAgentScope(ctx)
      runtime.behavior = async (request) => {
        const codemode = request.bindings[1]!.functions
        const srv = await codemode.describeNamespace!({ namespace: 'srv' }) as { instructions: string; tools: unknown[] }
        expect(srv.instructions).toBe('srv server instructions')
        expect(srv.tools).toHaveLength(1)
        const other = await codemode.describeNamespace!({ namespace: 'other' }) as { instructions: string }
        expect(other.instructions).toBe('')
        return printed('done')
      }
      expect((await runCode(ctx, 'describe namespaces', { agent })).isError).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('contains an assembly failure inside describeNamespace as an empty instructions string', async () => {
    const { ctx, runtime } = await setup({ presentation: 'codemode' })
    try {
      registerTool(ctx, 'mcp__srv__get', 'Fetch a resource from the srv MCP server.')
      ctx.systemPrompt.section({
        name: 'mcp:boom',
        order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
        text: () => { throw new Error('section failure') },
      })
      runtime.behavior = async (request) => {
        const codemode = request.bindings[1]!.functions
        const srv = await codemode.describeNamespace!({ namespace: 'srv' }) as { instructions: string }
        expect(srv.instructions).toBe('')
        return printed('done')
      }
      expect((await runCode(ctx, 'contained instructions failure')).isError).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps control-plane tools directly callable under ptc with nativeTools', async () => {
    const { ctx } = await setup({ presentation: 'ptc', nativeTools: ['skill'] })
    try {
      const calls = registerTool(ctx, 'skill', 'Load the full instructions for a skill.')
      registerTool(ctx, 'read', 'Read a file from the workspace.')
      registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      const assembly = await assembleStep(ctx)
      expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME, 'skill'])
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
      expect(sdk?.text).toContain('tools.read:')
      expect(sdk?.text).not.toContain('tools.skill:')
      const rule = assembly.sections.find(section => section.name === 'tools:ptc-only')
      expect(rule?.text).toContain('`run_code`, `skill` are the only tools you can call directly')
      expect(rule?.text).toContain('declared as separate tool schemas')
      expect(rule?.text).not.toContain('ALL_TOOLS')
      const direct = await executeCall(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>('call-1'),
        name: 'skill',
        arguments: { value: 'hello' },
      })
      expect(direct.isError).toBe(false)
      expect(calls).toEqual([{ value: 'hello' }])
      const refused = await executeCall(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>('call-2'),
        name: 'workflow',
        arguments: { value: 'hello' },
      })
      expect(refused.isError).toBe(true)
      expect(refused.error?.info?.code).toBe('UNKNOWN_TOOL')
      expect(refused.error?.message).toContain('tools you can call directly: run_code, skill')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps control-plane tools directly callable under codemode with nativeTools', async () => {
    const { ctx } = await setup({ presentation: 'codemode', nativeTools: ['skill'] })
    try {
      const calls = registerTool(ctx, 'skill', 'Load the full instructions for a skill.')
      registerTool(ctx, 'read', 'Read a file from the workspace.')
      registerTool(ctx, 'workflow', 'Run a multi-step deployment workflow.')
      const assembly = await assembleStep(ctx)
      expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME, 'skill'])
      const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
      expect(sdk?.text).toContain('tools.read:')
      expect(sdk?.text).not.toContain('tools.skill:')
      expect(sdk?.text).toContain('On-demand tool discovery')
      const rule = assembly.sections.find(section => section.name === 'tools:ptc-only')
      expect(rule?.text).toContain('`run_code`, `skill` are the only tools you can call directly')
      expect(rule?.text).toContain('core tools only')
      expect(rule?.text).toContain('ALL_TOOLS')
      const direct = await executeCall(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>('call-1'),
        name: 'skill',
        arguments: { value: 'hello' },
      })
      expect(direct.isError).toBe(false)
      expect(calls).toEqual([{ value: 'hello' }])
      const refused = await executeCall(ctx, {
        signal: testToolSignal,
        callId: brandString<ToolCallId>('call-2'),
        name: 'workflow',
        arguments: { value: 'hello' },
      })
      expect(refused.isError).toBe(true)
      expect(refused.error?.info?.code).toBe('UNKNOWN_TOOL')
      expect(refused.error?.message).toContain('tools you can call directly: run_code, skill')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('omits native names that are not registered instead of declaring them', async () => {
    const { ctx } = await setup({ presentation: 'codemode', nativeTools: ['does-not-exist'] })
    try {
      registerTool(ctx, 'read', 'Read a file.')
      const assembly = await assembleStep(ctx)
      expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
      const rule = assembly.sections.find(section => section.name === 'tools:ptc-only')
      expect(rule?.text).toContain(`\`${RUN_CODE_NAME}\` is the only tool you can call directly`)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('codemodeSdkEntries', () => {
  it('omits the reserved transport and unknown core names from the upfront SDK', () => {
    const transport = defineTool({
      name: 'run_code',
      description: 'Reserved transport.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: () => Promise.resolve('transport'),
    })
    const read = defineTool({
      name: 'read',
      description: 'Read a file.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: () => Promise.resolve('read'),
    })
    expect(codemodeSdkEntries([transport, read], ['read', 'does-not-exist']).map(entry => entry.name)).toEqual(['read'])
    expect(codemodeCatalog([transport, read]).map(entry => entry.name)).toEqual(['read'])
  })
})

describe('resolveNativeTools', () => {
  it('keeps configured order, collapses duplicates, and omits absent names', () => {
    const read = defineTool({
      name: 'read',
      description: 'Read a file.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: () => Promise.resolve('read'),
    })
    const skill = defineTool({
      name: 'skill',
      description: 'Load a skill.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: () => Promise.resolve('skill'),
    })
    expect(resolveNativeTools([read, skill], []).map(definition => definition.name)).toEqual([])
    expect(resolveNativeTools([read, skill], ['skill', 'read', 'skill', 'does-not-exist']).map(definition => definition.name)).toEqual(['skill', 'read'])
  })
})

describe('toolNamespace', () => {
  it('resolves mcp__<server>__ names to the server infix and everything else to local', () => {
    expect(toolNamespace('mcp__srv__get')).toBe('srv')
    expect(toolNamespace('mcp__srv__nested__tool')).toBe('srv')
    expect(toolNamespace('read')).toBe('local')
    expect(toolNamespace('mcp__')).toBe('local')
    expect(toolNamespace('mcp_tool')).toBe('local')
  })
})

describe('searchCodemodeCatalog', () => {
  it('ranks name matches above description matches and breaks ties by name', () => {
    const rows = searchCodemodeCatalog(catalog, 'workflow')
    expect(rows.map(row => row.name)).toEqual(['workflow'])
    const both = searchCodemodeCatalog(
      [entry('b-tool', 'shared words here'), entry('a-tool', 'shared words here')],
      'shared',
    )
    expect(both.map(row => row.name)).toEqual(['a-tool', 'b-tool'])
  })

  it('matches substrings and namespaces when no exact token matches', () => {
    expect(searchCodemodeCatalog(catalog, 'workflo').map(row => row.name)).toEqual(['workflow'])
    expect(searchCodemodeCatalog(catalog, 'srv').map(row => row.name)).toEqual(['mcp__srv__get'])
    expect(searchCodemodeCatalog(catalog, 'eploy').map(row => row.name)).toEqual(['workflow'])
    expect(searchCodemodeCatalog(catalog, 'zzz')).toEqual([])
    expect(searchCodemodeCatalog(
      [entry('a-tool', 'shared words here'), entry('b-tool', 'shared words here')],
      'shared',
    ).map(row => row.name)).toEqual(['a-tool', 'b-tool'])
    expect(searchCodemodeCatalog(
      [entry('dup-tool', 'shared words here'), entry('dup-tool', 'shared words here')],
      'shared',
    ).map(row => row.name)).toEqual(['dup-tool', 'dup-tool'])
    expect(searchCodemodeCatalog(
      [entry('deploy', 'Deploys things.'), entry('other', 'Unrelated.')],
      'eploy',
    ).map(row => row.name)).toEqual(['deploy'])
  })

  it('returns no rows for a blank query and filters by namespace', () => {
    expect(searchCodemodeCatalog(catalog, '   ')).toEqual([])
    expect(searchCodemodeCatalog(catalog, 'resource', { namespace: 'srv' }).map(row => row.name)).toEqual(['mcp__srv__get'])
    expect(searchCodemodeCatalog(catalog, 'resource', { namespace: 'local' })).toEqual([])
  })

  it('rejects invalid limits and namespaces', () => {
    expect(() => searchCodemodeCatalog(catalog, 'read', { limit: 0 })).toThrow('between 1 and 50')
    expect(() => searchCodemodeCatalog(catalog, 'read', { limit: CODEMODE_SEARCH_MAX_LIMIT + 1 })).toThrow('between 1 and 50')
    expect(() => searchCodemodeCatalog(catalog, 'read', { limit: 1.5 })).toThrow('between 1 and 50')
    expect(() => searchCodemodeCatalog(catalog, 'read', { namespace: '' })).toThrow('non-empty string')
    expect(searchCodemodeCatalog(catalog, 'read', { limit: 1 })).toHaveLength(1)
  })
})

describe('renderCodemodeDeclaration', () => {
  it('renders the TypeScript declaration for one catalog entry', () => {
    const text = renderCodemodeDeclaration(entry('read', 'Read a file.'))
    expect(text).toContain('declare function "read"')
    expect(text).toContain('Promise<')
  })
})

describe('createCodemodeBindings', () => {
  const instructions = vi.fn(async (_server: string) => 'server instructions')

  it('lists the compact catalog through ALL_TOOLS', async () => {
    const codemode = createCodemodeBindings(catalog, instructions).functions
    expect(await codemode.ALL_TOOLS!({})).toEqual([
      { name: 'read', description: 'Read a file from the workspace.', namespace: 'local' },
      { name: 'workflow', description: 'Run a multi-step deployment workflow.', namespace: 'local' },
      { name: 'mcp__srv__get', description: 'Fetch a resource from the srv MCP server.', namespace: 'srv' },
    ])
  })

  it('searches by string or by object, with limit and namespace options', async () => {
    const codemode = createCodemodeBindings(catalog, instructions).functions
    expect((await codemode.searchTools!('deployment') as { name: string }[]).map(row => row.name)).toEqual(['workflow'])
    expect(await codemode.searchTools!({ query: 'deployment', limit: 1 })).toHaveLength(1)
    expect(await codemode.searchTools!({ query: 'resource', namespace: 'srv' })).toHaveLength(1)
    await expect(codemode.searchTools!(42)).rejects.toThrow('query string')
    await expect(codemode.searchTools!({})).rejects.toThrow('query string')
    await expect(codemode.searchTools!({ query: 42 })).rejects.toThrow('query string')
    await expect(codemode.searchTools!({ query: 'x', limit: '8' })).rejects.toThrow('must be a number')
    await expect(codemode.searchTools!({ query: 'x', limit: 0 })).rejects.toThrow('between 1 and 50')
    await expect(codemode.searchTools!({ query: 'x', namespace: '' })).rejects.toThrow('non-empty string')
    await expect(codemode.searchTools!({ query: 'x', namespace: 42 })).rejects.toThrow('non-empty string')
  })

  it('describes one tool by string or by object', async () => {
    const codemode = createCodemodeBindings(catalog, instructions).functions
    const byString = await codemode.describeTool!('read') as { name: string; namespace: string; declaration: string }
    expect(byString.name).toBe('read')
    expect(byString.namespace).toBe('local')
    expect(byString.declaration).toContain('declare function')
    const byObject = await codemode.describeTool!({ name: 'mcp__srv__get' }) as { namespace: string }
    expect(byObject.namespace).toBe('srv')
    await expect(codemode.describeTool!('missing')).rejects.toThrow('unknown tool "missing"')
    await expect(codemode.describeTool!(42)).rejects.toThrow('describeTool expects')
    await expect(codemode.describeTool!({})).rejects.toThrow('describeTool expects')
    await expect(codemode.describeTool!({ name: 42 })).rejects.toThrow('describeTool expects')
  })

  it('describes one namespace with its instructions and tool list', async () => {
    const codemode = createCodemodeBindings(catalog, instructions).functions
    const srv = await codemode.describeNamespace!({ namespace: 'srv' }) as { namespace: string; instructions: string; tools: { name: string }[] }
    expect(srv.namespace).toBe('srv')
    expect(srv.instructions).toBe('server instructions')
    expect(srv.tools.map(tool => tool.name)).toEqual(['mcp__srv__get'])
    const local = await codemode.describeNamespace!('local') as { instructions: string }
    expect(local.instructions).toBe('')
    expect(instructions).not.toHaveBeenCalledWith('local')
    await expect(codemode.describeNamespace!('missing')).rejects.toThrow('unknown namespace "missing"')
    await expect(codemode.describeNamespace!(42)).rejects.toThrow('describeNamespace expects')
    await expect(codemode.describeNamespace!({ namespace: '' })).rejects.toThrow('describeNamespace expects')
  })

  it('reports no known namespaces for an empty catalog', async () => {
    const codemode = createCodemodeBindings([], instructions).functions
    await expect(codemode.describeNamespace!('srv')).rejects.toThrow('(none)')
  })

  it('looks up tools, namespaces, lists, and queries through api', async () => {
    const codemode = createCodemodeBindings(catalog, instructions).functions
    expect((await codemode.api!('read') as { name: string }).name).toBe('read')
    expect((await codemode.api!('srv') as { namespace: string }).namespace).toBe('srv')
    expect((await codemode.api!('deployment') as { name: string }[]).map(row => row.name)).toEqual(['workflow'])
    expect((await codemode.api!(['read', 'workflow']) as { name: string }[]).map(row => row.name)).toEqual(['read', 'workflow'])
    expect((await codemode.api!({ query: 'deployment' }) as { name: string }[]).map(row => row.name)).toEqual(['workflow'])
    expect((await codemode.api!({ query: 'x', limit: 1, namespace: 'local' }) as unknown[])).toHaveLength(0)
    expect((await codemode.api!({ namespace: 'srv' }) as { namespace: string }).namespace).toBe('srv')
    expect((await codemode.api!({ name: 'read' }) as { name: string }).name).toBe('read')
    expect((await codemode.api!({ tools: ['read'] }) as { name: string }[]).map(row => row.name)).toEqual(['read'])
    expect((await codemode.api!({ names: ['read'] }) as { name: string }[]).map(row => row.name)).toEqual(['read'])
    await expect(codemode.api!(['read', 42])).rejects.toThrow('array of tool names')
    await expect(codemode.api!({ tools: ['read', 42] })).rejects.toThrow('array of tool names')
    await expect(codemode.api!({ tools: 'read' })).rejects.toThrow('array of tool names')
    await expect(codemode.api!({})).rejects.toThrow('array of tool names')
    await expect(codemode.api!(42)).rejects.toThrow('array of tool names')
  })
})
