/**
 * Codemode presentation over the PTC executor: a core-only upfront SDK with
 * Pi-style on-demand tool discovery inside the `run_code` sandbox.
 * @module
 */

import type { PtcBindingFunction, PtcBindingNamespace, PtcJsonValue } from '@deepseek-ai/dsh-ptc-runtime'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { jsonSchemaToTs, projectBindingSchema } from './ts-types.ts'
import type { ToolSdkSchema } from './ts-types.ts'

/** Locale-independent name order. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/**
 * The model-facing statement of the `codemode` collapse. Same enforcement as
 * `ptc` (only `run_code` is directly callable), plus the on-demand discovery
 * route: the upfront SDK declares core tools only, and every other tool is
 * reached through the `codemode` sandbox helpers.
 */
export const CODEMODE_ONLY_INSTRUCTION = '`run_code` is the only tool you can call directly — a tool call naming any other tool fails. The SDK below declares core tools only; reach every other tool from inside the program through the `codemode` helpers (`ALL_TOOLS`, `searchTools`, `describeTool`, `describeNamespace`, `api`).'

/**
 * Discovery-helper guidance appended to the `tools:sdk` section under codemode
 * only. It names the `codemode` sandbox namespace the `run_code` bridge
 * injects for codemode runs, so the model learns the on-demand route from the
 * same prefix-cached section that omits the non-core declarations. Discovery
 * results return through `run_code` tool results at the append-only
 * conversation tail — never into this section — so fetching a declaration
 * cannot shift the Layer 1 prompt prefix.
 */
export const CODEMODE_DISCOVERY_FOOTER = `

## On-demand tool discovery (codemode only)

The declarations above cover core tools only. Inside the program a \`codemode\` object exposes the omitted tools (each call takes one JSON argument):

- \`await codemode.ALL_TOOLS()\` — compact \`{ name, description, namespace }\` catalog of every tool bound in this run, including omitted non-core and \`mcp__*\` tools.
- \`await codemode.searchTools({ query, limit = 8, namespace? })\` — relevance-ranked tool names and descriptions for a free-text query, optionally restricted to one namespace.
- \`await codemode.describeTool({ name })\` — one tool's full description plus its TypeScript declaration.
- \`await codemode.describeNamespace({ namespace })\` — one namespace's server instructions plus its tool list.
- \`await codemode.api(arg)\` — unified lookup: a namespace name, a tool name, an array of tool names, or \`{ query, namespace?, limit? }\`.

Fetch a declaration before calling an omitted tool; the fetched text arrives as a tool result, not as a prompt change.`

/**
 * Core tools whose TypeScript declarations stay in the upfront `tools:sdk`
 * prompt section under codemode; every other visible tool is omitted from the
 * section and reached on demand through the `codemode` sandbox discovery
 * helpers. Defaults cover core filesystem/shell/interaction tools plus the
 * skill loader; deployments override them through the executor config.
 */
export const DEFAULT_CORE_TOOLS: readonly string[] = [
  'read',
  'edit',
  'write',
  'grep',
  'glob',
  'bash',
  'ask_user_question',
  'skill',
]

/**
 * Control-plane / session-lifecycle tools the codemode split keeps directly
 * callable beside `run_code`: human gates (`ask_user_question`,
 * `exit_plan_mode`) must terminate the turn outside a program, and tiny
 * session-state tools (`todo_write`, `skill`) cost less than a `run_code`
 * round-trip. Data, file, shell, and MCP tools stay program-only. Deployments
 * opt in through the executor `nativeTools` config; the default is empty.
 */
export const DEFAULT_NATIVE_TOOLS: readonly string[] = [
  'ask_user_question',
  'exit_plan_mode',
  'todo_write',
  'skill',
]

/** Default result cap for `codemode` query discovery (`searchTools`, `api`). */
export const CODEMODE_SEARCH_DEFAULT_LIMIT = 8

/** Hard result cap for `codemode` query discovery; bounds one discovery round-trip. */
export const CODEMODE_SEARCH_MAX_LIMIT = 50

/** One SDK catalog entry with its discovery namespace. */
export interface CodemodeToolEntry extends ToolSdkSchema {
  /** The MCP server infix for `mcp__<server>__` names, `local` for every other registered tool. */
  readonly namespace: string
}

/** Compact discovery catalog entry: the `ALL_TOOLS` row shape. */
export type CodemodeCatalogEntry = {
  readonly name: string
  readonly description: string
  readonly namespace: string
}

/** MCP tool-name prefix; the server namespace is the infix (`mcp__<server>__<tool>`). */
const MCP_TOOL_PREFIX = 'mcp__'

/**
 * Resolve one tool's discovery namespace: the MCP server infix for `mcp__<server>__` names, `local` for every other registered tool.
 * @param name - the registered tool name.
 * @returns the namespace the tool is discovered under.
 */
export function toolNamespace(name: string): string {
  if (name.startsWith(MCP_TOOL_PREFIX)) {
    const infix = name.slice(MCP_TOOL_PREFIX.length).split('__')[0]
    if (infix !== undefined && infix.length > 0) return infix
  }
  return 'local'
}

/**
 * Project visible definitions onto the codemode discovery catalog: the full
 * SDK projection plus each entry's namespace. The transport resolves these
 * per execution from the same definitions the SDK section renders, so a
 * fetched declaration can never disagree with a declared one.
 * @param definitions - the calling execution's visible capability definitions.
 * @param confine - whether the active runtime supports confinement (omitting inner escalation fields).
 * @returns one catalog entry per definition, excluding the reserved transport.
 */
export function codemodeCatalog(definitions: readonly ToolDefinition[], confine = false): CodemodeToolEntry[] {
  return definitions
    .filter(definition => definition.name !== 'run_code')
    .map(definition => ({
      ...projectBindingSchema(definition, true, confine),
      output: definition.output.schema,
      namespace: toolNamespace(definition.name),
    }))
}

/**
 * Project the codemode upfront SDK: only the configured core tool names
 * present in the visible definitions, in stable SDK order. Core names absent
 * from the visible set are omitted — a deployment without that tool simply
 * declares less — so minimal compositions assemble without listing tools
 * they never registered.
 * @param definitions - the calling scope's visible capability definitions.
 * @param coreTools - the configured core tool names.
 * @param confine - whether the active runtime supports confinement (omitting inner escalation fields).
 * @returns the core-only SDK entries.
 */
export function codemodeSdkEntries(
  definitions: readonly ToolDefinition[],
  coreTools: readonly string[],
  confine = false,
): ToolSdkSchema[] {
  const byName = new Map<string, ToolSdkSchema>()
  for (const definition of definitions) {
    if (definition.name === 'run_code') continue
    byName.set(definition.name, {
      ...projectBindingSchema(definition, true, confine),
      output: definition.output.schema,
    })
  }
  return coreTools
    .map(name => byName.get(name))
    .filter((entry): entry is ToolSdkSchema => entry !== undefined)
}

/**
 * Resolve the configured directly-callable tool names against the visible
 * definitions: configured order, duplicates collapsed, absent names omitted.
 * A deployment naming a tool it never registered simply declares less.
 * @param definitions - the calling scope's visible capability definitions.
 * @param nativeTools - the configured directly-callable tool names.
 * @returns the visible definitions staying directly callable, in configured order.
 */
export function resolveNativeTools(definitions: readonly ToolDefinition[], nativeTools: readonly string[]): ToolDefinition[] {
  const byName = new Map<string, ToolDefinition>()
  for (const definition of definitions) byName.set(definition.name, definition)
  return [...new Set(nativeTools)].flatMap((name) => {
    const definition = byName.get(name)
    return definition === undefined ? [] : [definition]
  })
}

/** Split free text into lowercase alphanumeric query tokens. */
function tokenize(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/g).filter(token => token.length > 0)
}

/**
 * Score one catalog entry against query terms: exact token hits weigh name
 * (3) over namespace (2) over description (1), with a half-weight substring
 * fallback so prefixes and compounds still match. Deterministic for a fixed
 * catalog and query; ties break by name in the caller.
 * @param entry - the catalog entry, with pre-tokenized fields.
 * @param terms - the deduplicated query tokens.
 * @returns the relevance score (0 when nothing matches).
 */
function scoreCatalogEntry(
  entry: { name: string; description: string; namespace: string },
  terms: readonly string[],
): number {
  const nameTokens = new Set(tokenize(entry.name))
  const namespaceTokens = new Set(tokenize(entry.namespace))
  const descriptionTokens = new Set(tokenize(entry.description))
  const name = entry.name.toLowerCase()
  const description = entry.description.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (nameTokens.has(term)) score += 3
    else if (name.includes(term)) score += 1.5
    if (namespaceTokens.has(term)) score += 2
    if (descriptionTokens.has(term)) score += 1
    else if (description.includes(term)) score += 0.5
  }
  return score
}

/**
 * Rank one SDK catalog against a free-text query, optionally restricted to
 * one namespace. Zero-score entries never return; ties break by name so
 * repeated queries are stable.
 * @param catalog - the full SDK projection snapshot for this run.
 * @param query - the free-text query; blank queries return no results.
 * @param options - result cap (`limit`, default
 *   {@link CODEMODE_SEARCH_DEFAULT_LIMIT}, clamped to
 *   {@link CODEMODE_SEARCH_MAX_LIMIT}) and optional namespace filter.
 * @returns ranked compact entries, at most `limit`.
 */
export function searchCodemodeCatalog(
  catalog: readonly CodemodeToolEntry[],
  query: string,
  options: { limit?: number; namespace?: string } = {},
): CodemodeCatalogEntry[] {
  const limit = options.limit ?? CODEMODE_SEARCH_DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > CODEMODE_SEARCH_MAX_LIMIT) {
    throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`searchTools limit must be an integer between 1 and ${CODEMODE_SEARCH_MAX_LIMIT}`)
  }
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0) return []
  const namespace = options.namespace
  if (namespace !== undefined && (typeof namespace !== 'string' || namespace.length === 0)) {
    throw /* plain-error: discovery helper argument error returned to the program. */ new Error('searchTools namespace must be a non-empty string when given')
  }
  return catalog
    .filter(entry => namespace === undefined || entry.namespace === namespace)
    .map(entry => ({
      entry: {
        name: entry.name,
        description: entry.description,
        namespace: entry.namespace,
      } satisfies CodemodeCatalogEntry,
      score: scoreCatalogEntry(entry, terms),
    }))
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score || compareCodeUnits(a.entry.name, b.entry.name))
    .slice(0, limit)
    .map(candidate => candidate.entry)
}

/**
 * Render one catalog entry's full TypeScript declaration for `describeTool`:
 * the same `jsonSchemaToTs` projection the `tools:sdk` section renders.
 * @param entry - the SDK catalog entry to describe.
 * @returns the declaration text for the tool's arguments and output value.
 */
export function renderCodemodeDeclaration(entry: ToolSdkSchema): string {
  return [
    `/** ${entry.description.replaceAll(/\s+/g, ' ').trim()} */`,
    `declare function ${JSON.stringify(entry.name)}(args: ${jsonSchemaToTs(entry.parameters)}): Promise<${jsonSchemaToTs(entry.output)}>;`,
  ].join('\n')
}

/** Whether a program-supplied discovery argument is a JSON record (arrays excluded). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Normalize a discovery-call argument that accepts either a bare non-empty string or a single-field object. */
function asNamedArg(args: unknown, field: string, fn: string): string {
  if (typeof args === 'string' && args.length > 0) return args
  if (isRecord(args)) {
    const value = args[field]
    if (typeof value === 'string' && value.length > 0) return value
  }
  throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`${fn} expects a non-empty name string or { ${field}: string }`)
}

/** Normalize a `searchTools`/`api`-query argument: a bare string or `{ query, limit?, namespace? }`. */
function asQueryArg(args: unknown, fn: string): { query: string; limit?: number; namespace?: string } {
  if (typeof args === 'string') return { query: args }
  if (isRecord(args)) {
    const { query, limit, namespace } = args
    if (typeof query !== 'string') {
      throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`${fn} expects { query: string, limit?: number, namespace?: string } or a query string`)
    }
    if (limit !== undefined && typeof limit !== 'number') {
      throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`${fn} limit must be a number between 1 and ${CODEMODE_SEARCH_MAX_LIMIT}`)
    }
    if (namespace !== undefined && (typeof namespace !== 'string' || namespace.length === 0)) {
      throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`${fn} namespace must be a non-empty string when given`)
    }
    return {
      query,
      ...(typeof limit === 'number' ? { limit } : {}),
      ...(typeof namespace === 'string' ? { namespace } : {}),
    }
  }
  throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`${fn} expects { query: string, limit?: number, namespace?: string } or a query string`)
}

/**
 * Build the `codemode` sandbox namespace for one `run_code` execution: the
 * on-demand discovery surface over the run's full tool catalog. Every helper
 * returns lossless JSON through the normal tool-result path, so fetched
 * declarations land at the append-only conversation tail and the Layer 1
 * prompt prefix stays byte-stable.
 * @param catalog - the full SDK projection snapshot for this run.
 * @param resolveInstructions - best-effort MCP server instructions by namespace.
 * @returns the `codemode` binding namespace for the run's binding list.
 */
export function createCodemodeBindings(
  catalog: readonly CodemodeToolEntry[],
  resolveInstructions: (server: string) => Promise<string>,
): PtcBindingNamespace {
  const compact = (): CodemodeCatalogEntry[] => catalog.map(entry => ({
    name: entry.name,
    description: entry.description,
    namespace: entry.namespace,
  }))
  const namespaces = (): string[] => [...new Set(compact().map(entry => entry.namespace))].sort()
  const describe = (name: string): PtcJsonValue => {
    const entry = catalog.find(candidate => candidate.name === name)
    if (entry === undefined) {
      throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`unknown tool ${JSON.stringify(name)}; search with codemode.searchTools({ query }) or list with codemode.ALL_TOOLS()`)
    }
    return {
      name: entry.name,
      description: entry.description,
      namespace: entry.namespace,
      declaration: renderCodemodeDeclaration(entry),
    }
  }
  const describeNs = async (namespace: string): Promise<PtcJsonValue> => {
    const tools = compact().filter(entry => entry.namespace === namespace)
    if (tools.length === 0) {
      throw /* plain-error: discovery helper argument error returned to the program. */ new Error(`unknown namespace ${JSON.stringify(namespace)}; known namespaces: ${namespaces().join(', ') || '(none)'}`)
    }
    return {
      namespace,
      instructions: namespace === 'local' ? '' : await resolveInstructions(namespace),
      tools,
    }
  }
  const functions: Record<string, PtcBindingFunction> = {
    ALL_TOOLS: () => Promise.resolve(compact()),
    searchTools: (args: unknown) => Promise.resolve().then(() => {
      const { query, limit, namespace } = asQueryArg(args, 'searchTools')
      return searchCodemodeCatalog(catalog, query, {
        ...limit !== undefined ? { limit } : {},
        ...namespace !== undefined ? { namespace } : {},
      })
    }),
    describeTool: (args: unknown) => Promise.resolve().then(() => describe(asNamedArg(args, 'name', 'describeTool'))),
    describeNamespace: (args: unknown) => Promise.resolve().then(() => describeNs(asNamedArg(args, 'namespace', 'describeNamespace'))),
    api: async (args: unknown) => {
      if (typeof args === 'string') {
        if (catalog.some(entry => entry.name === args)) return describe(args)
        if (namespaces().includes(args)) return describeNs(args)
        return searchCodemodeCatalog(catalog, args)
      }
      if (Array.isArray(args)) {
        const names: string[] = []
        for (const item of args) {
          if (typeof item !== 'string') {
            throw /* plain-error: discovery helper argument error returned to the program. */ new Error('api expects a namespace name, a tool name, an array of tool names, or { query, namespace?, limit? }')
          }
          names.push(item)
        }
        return names.map(name => describe(name))
      }
      if (isRecord(args)) {
        if (typeof args.query === 'string') {
          const { query, limit, namespace } = asQueryArg(args, 'api')
          return searchCodemodeCatalog(catalog, query, {
            ...limit !== undefined ? { limit } : {},
            ...namespace !== undefined ? { namespace } : {},
          })
        }
        if (typeof args.namespace === 'string') return describeNs(args.namespace)
        if (typeof args.name === 'string') return describe(args.name)
        const list = args.tools ?? args.names
        if (Array.isArray(list)) {
          const names: string[] = []
          for (const item of list) {
            if (typeof item !== 'string') {
              throw /* plain-error: discovery helper argument error returned to the program. */ new Error('api expects a namespace name, a tool name, an array of tool names, or { query, namespace?, limit? }')
            }
            names.push(item)
          }
          return names.map(name => describe(name))
        }
      }
      throw /* plain-error: discovery helper argument error returned to the program. */ new Error('api expects a namespace name, a tool name, an array of tool names, or { query, namespace?, limit? }')
    },
  }
  return { global: 'codemode', functions }
}
