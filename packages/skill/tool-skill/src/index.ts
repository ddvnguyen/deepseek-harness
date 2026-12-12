/**
 * Durable session skill catalog and model-facing `skill` loader tool.
 *
 * @module @deepseek-ai/dsh-tool-skill
 */

import type {} from '@deepseek-ai/dsh-working-directory'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type UserMessage } from '@deepseek-ai/dsh-session'
import {
  escapeText,
  isModelInvocable,
  isSkillName,
  isUserInvocable,
  renderSkillContent,
  SkillError,
  type SkillInvocationSource,
  type SkillSummary,
} from '@deepseek-ai/dsh-skill'

export const name = 'tool-skill'
export const inject = ['agents', 'tools', 'skills', 'workingDirectory']

const DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH = 500
/** Default description cap for `compact` catalog mode: one short line per skill. */
const COMPACT_CATALOG_DESCRIPTION_MAX_LENGTH = 120
/** Default result cap for `skill({ query })` discovery. */
const DEFAULT_CATALOG_SEARCH_LIMIT = 8
/** Hard result cap for `skill({ query })` discovery; bounds one discovery round-trip. */
const CATALOG_SEARCH_MAX_LIMIT = 50

/** Model-facing skill catalog presentation mode (see {@link Config.catalogMode}). */
export type SkillCatalogMode = 'full' | 'compact' | 'names-only'
/**
 * Durable provider and item records for one published session skill catalog. The catalog is a
 * `catalog`-form context, so it records the entries it published beside the
 * model-facing prose: a consumer presenting the list must not re-parse the
 * `<available_skills>` block, whose framing exists for the model.
 */
export interface SkillCatalogSource {
  readonly kind: 'skill-catalog'
  readonly form: 'catalog'
  /** Marks a replacement catalog rather than this session's first publication. */
  readonly update?: true
  /** Some discovery failed; entries contain only skills found in this observation. Absence means complete. */
  readonly incomplete?: true
  /** Exactly the entries this message published, in catalog order. */
  readonly entries: readonly { readonly name: string; readonly description: string }[]
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'skill-catalog': SkillCatalogSource
  }
}

/** Durable entry list mirroring the rendered catalog lines, for non-model consumers. */
function catalogSourceEntries(
  skills: SkillSummary[],
  descriptionMaxLength: number,
): SkillCatalogSource['entries'] {
  return skills.map(skill => ({
    name: skill.name,
    description: catalogDescription(skill.description, descriptionMaxLength),
  }))
}

/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /**
   * Catalog presentation: `full` (default) renders every model-invocable
   * skill with its description; `compact` truncates each description to
   * {@link Config.catalogCompactMaxLength}; `names-only` renders names alone
   * and points the model at `skill({ query })` for descriptions. Compact
   * modes keep the durable entry contract (`SkillCatalogSource.entries`)
   * unchanged — only the rendered lengths shrink.
   */
  catalogMode?: SkillCatalogMode
  /** Maximum normalized description length rendered in `compact` catalog mode; minimum 3. */
  catalogCompactMaxLength?: number
  /** Maximum results returned by `skill({ query })` discovery; an integer between 1 and 50. */
  catalogSearchLimit?: number
}

/** Validate and default the model-facing skill catalog configuration. */
export const Config: z<Config> = z.object({
  catalogDescriptionMaxLength: z.number().default(DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH),
  catalogMode: z.union(['full', 'compact', 'names-only'] as const).default('full'),
  catalogCompactMaxLength: z.number().default(COMPACT_CATALOG_DESCRIPTION_MAX_LENGTH),
  catalogSearchLimit: z.number().default(DEFAULT_CATALOG_SEARCH_LIMIT),
})

/** Split free text into lowercase alphanumeric query tokens. */
function tokenize(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/g).filter(token => token.length > 0)
}

/**
 * Rank skill summaries against a free-text query: exact name-token matches
 * weigh 3, description-token matches weigh 1, with a half-weight substring
 * fallback so prefixes and compounds still match. Zero-score entries never
 * return; ties break by name so repeated queries are stable.
 * @param skills - the model-invocable skill summaries to rank.
 * @param query - the free-text query; blank queries return no results.
 * @param limit - the maximum results; defaults to {@link DEFAULT_CATALOG_SEARCH_LIMIT}.
 * @returns ranked `{ name, description }` rows, at most `limit`.
 */
export function searchSkillCatalog(
  skills: readonly Pick<SkillSummary, 'name' | 'description'>[],
  query: string,
  limit: number = DEFAULT_CATALOG_SEARCH_LIMIT,
): { name: string; description: string }[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > CATALOG_SEARCH_MAX_LIMIT) {
    throw new Error(`skill search limit must be an integer between 1 and ${CATALOG_SEARCH_MAX_LIMIT}`)
  }
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0) return []
  return skills
    .map((skill) => {
      const nameTokens = new Set(tokenize(skill.name))
      const descriptionTokens = new Set(tokenize(skill.description))
      const name = skill.name.toLowerCase()
      const description = skill.description.toLowerCase()
      let score = 0
      for (const term of terms) {
        if (nameTokens.has(term)) score += 3
        else if (name.includes(term)) score += 1.5
        if (descriptionTokens.has(term)) score += 1
        else if (description.includes(term)) score += 0.5
      }
      return { skill, score }
    })
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score || (a.skill.name < b.skill.name ? -1 : a.skill.name > b.skill.name ? 1 : 0))
    .slice(0, limit)
    .map(candidate => ({ name: candidate.skill.name, description: candidate.skill.description }))
}

/**
 * Register the model-facing skill loader and its visibility-matched
 * durable session catalog. The catalog is emitted only when the calling agent
 * resolves this plugin's exact tool registration; a restriction or scoped
 * same-name shadow therefore removes both the schema and its call guidance.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const catalogDescriptionMaxLength = config.catalogDescriptionMaxLength ?? DEFAULT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogDescriptionMaxLength', catalogDescriptionMaxLength, 3)
  const catalogMode = config.catalogMode ?? 'full'
  const catalogCompactMaxLength = config.catalogCompactMaxLength ?? COMPACT_CATALOG_DESCRIPTION_MAX_LENGTH
  assertPositiveInteger('catalogCompactMaxLength', catalogCompactMaxLength, 3)
  const catalogSearchLimit = config.catalogSearchLimit ?? DEFAULT_CATALOG_SEARCH_LIMIT
  if (!Number.isInteger(catalogSearchLimit) || catalogSearchLimit < 1 || catalogSearchLimit > CATALOG_SEARCH_MAX_LIMIT) {
    throw new Error(`tool-skill: catalogSearchLimit must be an integer between 1 and ${CATALOG_SEARCH_MAX_LIMIT}`)
  }
  const catalogEntryMaxLength = catalogMode === 'compact' ? catalogCompactMaxLength : catalogDescriptionMaxLength

  const skillTool = defineTool({
    name: 'skill',
    description: 'Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog. Pass { query } to search the catalog when the catalog lists names only.',
    parameters: {
      name: { type: 'string', description: 'The exact skill name from the available skills list. Provide either name or query.' },
      query: { type: 'string', description: 'Free-text search over skill names and descriptions; returns matching names without loading bodies.' },
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string', required: true },
              provider: { type: 'string', required: true },
              resourceBase: {
                oneOf: [
                  {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true, const: 'directory' },
                      path: { type: 'string', required: true },
                    },
                  },
                  {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true, const: 'url' },
                      url: { type: 'string', required: true },
                    },
                  },
                  {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true, const: 'opaque' },
                      description: { type: 'string', required: true },
                    },
                  },
                ],
              },
              content: { type: 'string', required: true },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              results: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    name: { type: 'string', required: true },
                    description: { type: 'string', required: true },
                  },
                },
              },
            },
          },
        ],
      },
      render: (_args, value) => {
        if (typeof value === 'object' && 'results' in value) {
          const results = value.results
          if (results.length === 0) {
            return [{ type: 'text', text: 'No skills match that query. Try different terms or list the session skill catalog.' }]
          }
          return [{
            type: 'text',
            text: [
              'Matching skills (summaries only — call the `skill` tool with the exact name to load one):',
              ...results.map(result => `- \`${result.name}\`: ${result.description}`),
            ].join('\n'),
          }]
        }
        return [{ type: 'text', text: renderSkillContent(value) }]
      },
    },
    async execute(args, exec) {
      if (args.query !== undefined) {
        if (typeof args.query !== 'string' || args.query.trim().length === 0) {
          throw new ToolArgsError(['skill query must be a non-empty string'])
        }
        if (args.name !== undefined) {
          throw new ToolArgsError(['skill accepts either "name" or "query", not both'])
        }
        const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        const lookup = { cwd, signal: exec.signal, scope: exec.agent }
        const summaries = (await ctx.skills.list(lookup)).filter(isModelInvocable)
        return { results: searchSkillCatalog(summaries, args.query, catalogSearchLimit) }
      }
      if (typeof args.name !== 'string' || !isSkillName(args.name)) {
        throw new ToolArgsError([`invalid skill name "${String(args.name)}"`])
      }
      // The agent is its own scope key, so the lookup resolves the layered
      // registry exactly as this agent's composition sees it.
      const cwd = exec.agent === undefined ? undefined : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const lookup = { cwd, signal: exec.signal, scope: exec.agent }
      const summary = (await ctx.skills.list(lookup)).find(skill => skill.name === args.name)
      if (!summary) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(summary)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      const skill = await ctx.skills.get(args.name, lookup)
      if (!skill) {
        throw new SkillError(`skill "${args.name}" is unknown or no longer available`, 'SKILL_NOT_FOUND')
      }
      if (!isModelInvocable(skill)) {
        throw new SkillError(`skill "${args.name}" is not available for model invocation`, 'SKILL_NOT_MODEL_INVOCABLE')
      }
      return {
        name: skill.name,
        provider: skill.provider,
        ...skill.resourceBase !== undefined ? {
          resourceBase: { ...skill.resourceBase },
        } : {},
        content: skill.content,
      }
    },
    presentCall(args) {
      if (args.query !== undefined) {
        return { card: 'generic', title: `Search skills for "${args.query}"`, kind: 'read', rawInput: args.query }
      }
      return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read', rawInput: args.name }
    },
  })
  ctx.tools.register(skillTool)

  // User-explicit skill invocation: a claimed user message whose first line
  // starts with `/<name>` naming a user-invocable skill is a deterministic
  // load gesture. The rendered body enters this step as injected
  // instructions context appended after every other injection — background
  // first (workspace rules, runtime policy, the catalog), the material the
  // model must act on last, closest to its answer. Registration order makes
  // that placement deterministic: this listener registers before the catalog
  // listener, so the waterfall hands it the catalog-bearing list to extend.
  // Only `source.kind === 'user'` messages are scanned — external text
  // cannot forge the gesture — and a token naming no user-invocable skill
  // stays ordinary prose (the command registry is a different closed
  // namespace, resolved client-side before a line ever becomes a prompt).
  // This is the only entry point for `disable-model-invocation` skills; the
  // catalog and the `skill` tool below never see them.
  ctx.on('agent/pre-step', async (
    { agent, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const names = invokedSkillNames(messages)
    if (names.length === 0) return decision
    signal.throwIfAborted()
    const lookup = { cwd: await ctx.workingDirectory.ensure(agent, signal), signal, scope: agent }
    const injections: UserMessage[] = []
    for (const name of names) {
      const skill = await ctx.skills.get(name, lookup)
      signal.throwIfAborted()
      // Unknown names and user-disabled skills stay plain prose: the
      // gesture was never a claim this boundary recognizes. The check sits
      // on the loaded definition — the single lookup that produces what is
      // actually injected.
      if (skill === undefined || !isUserInvocable(skill)) continue
      const source: SkillInvocationSource = { kind: 'skill-invocation', name, form: 'instructions' }
      injections.push(createUserMessage({
        content: [{ type: 'text', text: renderSkillContent(skill) }],
        source,
      }))
    }
    if (injections.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...injections] }
  })

  // Register after the tool so reverse teardown removes guidance first. Exact definition
  // identity prevents a scoped shadow merely named `skill` from inheriting this catalog.
  //
  // The comparison is against the definition this plugin registered, not against
  // a lookup of its own name: `register()` files into the CALLING context's
  // scope, so a plugin mounted inside an agent preset registers for that agent
  // alone and an unscoped lookup correctly finds nothing.
  ctx.on('agent/pre-step', async (
    { agent, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    signal.throwIfAborted()
    const toolVisible = ctx.tools.get(skillTool.name, agent) === skillTool
    const snapshot = toolVisible
      ? await ctx.skills.snapshot({ cwd: await ctx.workingDirectory.ensure(agent, signal), signal, scope: agent })
      : { skills: [], complete: true }
    signal.throwIfAborted()
    const skills = snapshot.skills.filter(isModelInvocable)
    const entries = catalogMode === 'names-only'
      ? skills.map(skill => ({ name: skill.name, description: '' }))
      : catalogSourceEntries(skills, catalogEntryMaxLength)
    const incomplete = !snapshot.complete
    const digest = digestCatalogEntries(entries, incomplete)
    const history = catalogHistory(agent)
    const existing = catalogMessage(decision.messages)
    if (history.visibleDigest === digest) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    if (existing !== undefined && digestCatalogEntries(existing.entries, existing.incomplete) === digest) return decision
    if (!history.published && skills.length === 0 && !incomplete) {
      return existing === undefined
        ? decision
        : { ...decision, messages: decision.messages.filter(message => message.id !== existing.message.id) }
    }
    const catalog = history.published
      ? renderCatalogUpdate(entries, incomplete, catalogMode)
      : renderCatalogMessage(entries, incomplete, catalogMode)
    return {
      ...decision,
      messages: existing === undefined
        ? [...decision.messages, catalog]
        : decision.messages.map(message => message.id === existing.message.id ? catalog : message),
    }
  })
}

function renderCatalogMessage(entries: SkillCatalogSource['entries'], incomplete: boolean, mode: SkillCatalogMode): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        entries.length === 0
          ? 'No skills could be confirmed in this discovery attempt.'
          : mode === 'names-only'
            ? 'A skill is a reusable set of task-specific instructions. The following skill names are available in this session:'
            : 'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries, mode),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        ...catalogGuidance(entries.length, mode),
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      entries,
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function renderCatalogUpdate(entries: SkillCatalogSource['entries'], incomplete: boolean, mode: SkillCatalogMode): UserMessage {
  const availability = entries.length === 0
    ? [
      incomplete
        ? 'No skills could be confirmed in this discovery attempt. Do not use names from earlier skill catalogs.'
        : 'No skills are currently available through the `skill` tool. Do not use names from earlier skill catalogs.',
      'A user may still invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool for it.',
    ]
    : mode === 'names-only'
      ? [
        'Use only names in this replacement catalog. The catalog lists names only: call the `skill` tool with `{ query }` to match by description, then with the exact name to load it.',
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
      ]
      : [
        'Use only names in this replacement catalog. If the user names a listed skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.',
        'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
      ]
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        incomplete
          ? 'Skill discovery is incomplete. This catalog of currently available skills replaces every earlier available-skills list in this session:'
          : 'The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:',
        '',
        '<available_skills>',
        ...renderCatalogEntries(entries, mode),
        '</available_skills>',
        '',
        ...incomplete ? [incompleteCatalogNotice(), ''] : [],
        ...availability,
        '</system-reminder>',
      ].join('\n'),
    }],
    source: {
      kind: 'skill-catalog',
      form: 'catalog',
      update: true,
      entries,
      ...incomplete ? { incomplete: true } : {},
    },
  })
}

function incompleteCatalogNotice(): string {
  return 'Some skills could not be checked. Only confirmed skills are listed; a lower-priority definition of the same name may be selected when a preferred source is unavailable. Discovery will be retried on the next request.'
}

/**
 * Model-facing catalog usage guidance per presentation mode and catalog size.
 * `names-only` catalogs route description matching through `skill({ query })`
 * instead of the upfront list; `full` and `compact` keep the
 * name-or-description rule. The `full`-mode texts are byte-stable with the
 * pre-compact catalog contract.
 */
function catalogGuidance(entryCount: number, mode: SkillCatalogMode): string[] {
  if (entryCount === 0) {
    return [
      'Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  }
  if (mode === 'names-only') {
    return [
      'This catalog lists skill names only. To match by task, call the `skill` tool with `{ query }` describing the task, then call it again with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. Do not infer or follow a skill\'s instructions until it has been loaded.',
      'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    ]
  }
  return [
    "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.",
    'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
  ]
}

/**
 * Model-facing catalog lines, projected from the same entries the source records.
 * The pseudo-XML escaping belongs to this frame, not to the published fact, so it
 * is applied here and never stored. Names are `isSkillName`-validated and carry
 * no escapable character.
 */
function renderCatalogEntries(entries: SkillCatalogSource['entries'], mode: SkillCatalogMode): string[] {
  if (mode === 'names-only') {
    return entries.map(entry => `- \`${entry.name}\``)
  }
  return entries.map(entry => `- \`${entry.name}\`: ${escapeText(entry.description)}`)
}

/**
 * Catalog identity includes durable entries and completeness so recovery clears
 * a discovery warning even when the entries are unchanged.
 */
function digestCatalogEntries(entries: SkillCatalogSource['entries'], incomplete = false): string {
  // JSON per entry rather than a separator character: every separator is itself
  // a legal description character, so only quoting makes the boundary exact.
  const canonical = entries.map(entry => JSON.stringify([entry.name, entry.description])).join('\n')
  return createHash('sha256')
    .update(incomplete ? 'incomplete\n' : '')
    .update(canonical)
    .digest('hex')
}

/**
 * Entries of one durable catalog message, or undefined when the record is not a
 * usable catalog.
 *
 * `agent.session.snapshotEvents()` may contain a resumed, forked, or externally written seed,
 * and seed validation only guarantees a source object with a non-empty `kind`;
 * no per-kind field is checked there. An unreadable record is therefore treated
 * as "not this plugin's catalog" — the posture the replaced content digest had —
 * rather than throwing inside the step listener, which would fail every
 * subsequent turn of that session.
 */
function readCatalogEntries(source: unknown): SkillCatalogSource['entries'] | undefined {
  const entries = (source as { entries?: unknown }).entries
  if (!Array.isArray(entries)) return undefined
  const readable: { name: string; description: string }[] = []
  for (const entry of entries as readonly unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined
    const { name, description } = entry as { name?: unknown; description?: unknown }
    if (typeof name !== 'string' || name === '' || typeof description !== 'string') return undefined
    readable.push({ name, description })
  }
  return readable
}

function catalogHistory(agent: Agent): { visibleDigest?: string; published: boolean } {
  const visible = new Set(agent.session.surface.nodes)
  let published = false
  for (let index = agent.session.seq - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = agent.session.eventAt(SessionSeq(index))
    if (event === undefined) {
      throw new Error(`skill catalog cannot read seq ${String(index)} below the current Session length`)
    }
    if (event.type !== 'user/message' || event.data.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(event.data.source)
    if (entries === undefined) continue
    const digest = digestCatalogEntries(entries, event.data.source.incomplete === true)
    published = true
    if (visible.has(event.seq)) return { visibleDigest: digest, published }
  }
  return { published }
}

function catalogMessage(
  messages: readonly UserMessage[],
): { message: UserMessage; entries: SkillCatalogSource['entries']; incomplete: boolean } | undefined {
  for (const message of messages) {
    if (message.source.kind !== 'skill-catalog') continue
    const entries = readCatalogEntries(message.source)
    if (entries !== undefined) return { message, entries, incomplete: message.source.incomplete === true }
  }
  return undefined
}

function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength ? normalized : `${normalized.slice(0, maxLength - 3)}...`
}

function assertPositiveInteger(name: string, value: number, minimum = 1): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`tool-skill: ${name} must be an integer greater than or equal to ${minimum}`)
  }
}

/**
 * A whitespace-bounded `/name` token (the public skill-name grammar) anywhere
 * in the text — the same word-boundary shape the transcript chip decoration
 * uses, so a gesture reads as one wherever it sits in the sentence. A second
 * `/` or any non-boundary character breaks the match, which keeps file paths
 * (`/usr/bin`) and fractions (`5/8`) out.
 */
const SKILL_GESTURE = /(^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/g

/**
 * `/name` gesture tokens from the claimed user messages, deduplicated in
 * first-seen order. Every text block of direct user input is scanned; no
 * other source can forge a gesture.
 * @param messages - the step's claimed batch.
 * @returns candidate skill names, unvalidated against the registry.
 */
function invokedSkillNames(messages: readonly UserMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    if ((message.source as { kind?: unknown }).kind !== 'user') continue
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match[2]
        if (name !== undefined && !names.includes(name)) names.push(name)
      }
    }
  }
  return names
}
