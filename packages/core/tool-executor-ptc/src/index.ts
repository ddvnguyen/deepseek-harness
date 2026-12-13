/** PTC execution plugin for the mounting Agent, preset, or deployment scope. @module */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { RUN_CODE_NAME, ToolNotFoundError, projectToolSchema } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolExecutor, ToolModelInput, ToolPromptSection, ToolBatchInput, ToolBatchResult } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline, executeToolBatch, toolErrorMessage } from '@deepseek-ai/dsh-tools/pipeline'
import { createRunCodeTransport, requirePtcRuntime } from './ptc.ts'
import { renderToolsSdk } from './ts-types.ts'
import { Config } from './config.ts'
import { PtcCalls } from './ptc-calls.ts'
import { CodeResetFailedError } from './errors.ts'
import { CODEMODE_DISCOVERY_FOOTER, CODEMODE_ONLY_INSTRUCTION, codemodeSdkEntries, resolveNativeTools } from './codemode.ts'

const PTC_ONLY_INSTRUCTION = `\`${RUN_CODE_NAME}\` is the only tool you can call directly — a tool call naming any other tool fails. Reach every tool the SDK declares below from inside the program.`

/** Runs programs whose nested tool calls use the shared guarded invocation pipeline. */
export class PtcExecutor implements ToolExecutor {
  readonly sections: readonly ToolPromptSection[]
  private readonly pipeline: ToolExecutionPipeline
  private readonly config: Config
  private ptcTransport: ToolDefinition | undefined
  private readonly calls: PtcCalls

  constructor(private readonly ctx: Context, config: Partial<Config> = {}, private readonly maxParallel: () => number = () => 10) {
    this.config = Config(config)
    this.calls = new PtcCalls(ctx)
    const tools = ctx.tools
    const nativeNames = new Set(this.config.nativeTools)
    this.sections = [
      { name: 'tools:ptc-only', order: ctx.systemPrompt.getSectionOrder('PTC_ONLY'), text: tools => this.onlyInstruction(tools), interpolate: false },
      { name: 'tools:sdk', order: ctx.systemPrompt.getSectionOrder('TOOLS_SDK'), text: tools => this.renderSdk(tools), interpolate: false },
    ]
    this.pipeline = new ToolExecutionPipeline(ctx, {
      get: (name, scope, toolSet) => name === RUN_CODE_NAME ? this.requirePtcTransport() : tools.executable(name, scope, toolSet),
      reject: (name, nested) => !nested && name !== RUN_CODE_NAME && !nativeNames.has(name)
        ? new ToolNotFoundError(name, this.directCallError(name))
        : undefined,
    })
  }

  describe(tools: readonly ToolDefinition[]): ToolModelInput {
    const native = resolveNativeTools(tools, this.config.nativeTools)
    return {
      schemas: [projectToolSchema(this.requirePtcTransport(), false), ...native.map(definition => projectToolSchema(definition, false))],
      knownNames: [RUN_CODE_NAME, ...native.map(definition => definition.name)],
    }
  }

  /**
   * Model-facing refusal naming every directly callable tool. Without
   * `nativeTools` this is the long-standing `run_code`-only refusal.
   * @param name - the rejected directly-called tool name.
   * @returns the refusal text pointing the model at the `run_code` route.
   */
  private directCallError(name: string): string {
    if (this.config.nativeTools.length === 0) {
      return `only \`${RUN_CODE_NAME}\` is callable directly — call \`${name}\` from inside a \`${RUN_CODE_NAME}\` program instead`
    }
    const direct = [RUN_CODE_NAME, ...this.config.nativeTools].map(tool => `\`${tool}\``).join(', ')
    return `only ${direct} are callable directly — call \`${name}\` from inside a \`${RUN_CODE_NAME}\` program instead`
  }

  /**
   * Directly-callable rule for the `tools:ptc-only` section. Without resolved
   * native tools this is the static `ptc`/`codemode` rule; otherwise it names
   * the separately-declared tools and points every other tool at its route.
   * @param tools - the calling scope's visible capability definitions.
   * @returns the rule text for this assembly.
   */
  private onlyInstruction(tools: readonly ToolDefinition[]): string {
    const native = resolveNativeTools(tools, this.config.nativeTools)
    if (native.length === 0) return this.config.presentation === 'codemode' ? CODEMODE_ONLY_INSTRUCTION : PTC_ONLY_INSTRUCTION
    const direct = [RUN_CODE_NAME, ...native.map(definition => definition.name)].map(tool => `\`${tool}\``).join(', ')
    const declared = native.map(definition => `\`${definition.name}\``).join(', ')
    const route = this.config.presentation === 'codemode'
      ? `The SDK below declares core tools only, excluding ${declared}; reach every other tool from inside the program through the \`codemode\` helpers (\`ALL_TOOLS\`, \`searchTools\`, \`describeTool\`, \`describeNamespace\`, \`api\`).`
      : 'Reach every other tool the SDK declares below from inside the program.'
    return `${direct} are the only tools you can call directly — a tool call naming any other tool fails. ${declared} are declared as separate tool schemas. ${route}`
  }

  private renderSdk(tools: readonly ToolDefinition[]): string {
    const runtime = requirePtcRuntime(this.ctx)
    const native = new Set(resolveNativeTools(tools, this.config.nativeTools).map(definition => definition.name))
    const programOnly = tools.filter(definition => !native.has(definition.name))
    if (this.config.presentation !== 'codemode') {
      return renderToolsSdk(programOnly.map(definition => ({
        ...projectToolSchema(definition, false),
        output: definition.output.schema,
      })), runtime.programFormat)
    }
    return renderToolsSdk(codemodeSdkEntries(programOnly, this.config.coreTools), runtime.programFormat)
      + CODEMODE_DISCOVERY_FOOTER
  }

  execute(input: ToolBatchInput): Promise<ToolBatchResult> {
    return executeToolBatch(input, this.pipeline, this.maxParallel)
  }

  /**
   * Clear one Agent's retained environment without executing program code.
   * Cancellation or Agent disposal can discard the queued notice after state is cleared.
   * @param agent - Exact owner supplied to program executions.
   * @returns After process and nested-call cleanup and a queued model-visible state-loss notice.
   * @throws Error if no supported runtime is available, without changing admission.
   * @throws CodeResetFailedError if the runtime does not retain state, without changing admission;
   * or if cleanup or notice admission fails, blocking programs until a reset retry succeeds.
   */
  async reset(agent: Agent): Promise<void> {
    const runtime = requirePtcRuntime(this.ctx)
    if (!runtime.retainsState) throw new CodeResetFailedError('The PTC runtime does not retain an environment')
    try {
      await this.calls.reset(agent.session.id, () => runtime.release(agent), () => {
        agent.inject(createUserMessage({
          content: [{ type: 'text', text: 'Program environment reset; retained variables cleared. Completed tool effects remain.' }],
          source: { kind: 'ptc-mode' },
        }))
      })
    } catch (error) {
      throw new CodeResetFailedError(`Program environment reset failed: ${toolErrorMessage(error)}. State may not be cleared; retry the host reset before running more code.`)
    }
  }

  /** Keep the reserved transport outside registered capabilities and their restrictions. */
  private requirePtcTransport(): ToolDefinition {
    this.ptcTransport ??= createRunCodeTransport(this.ctx, this.pipeline, this.config, this.calls)
    return this.ptcTransport
  }
}

export { Config } from './config.ts'
export type { PtcPresentation } from './config.ts'
export { CodeRunFailedError, CodeResetFailedError } from './errors.ts'
export type { CodeRunErrorCode } from './errors.ts'
export type { PtcDispatchLog } from './runtime-types.ts'
export type { PtcDispatchStartEventData, PtcDispatchEventData } from './types.ts'
export { jsonSchemaToTs, renderToolsSdk, type ToolSdkSchema } from './ts-types.ts'
export {
  CODEMODE_DISCOVERY_FOOTER,
  CODEMODE_ONLY_INSTRUCTION,
  CODEMODE_SEARCH_DEFAULT_LIMIT,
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
  type CodemodeCatalogEntry,
  type CodemodeToolEntry,
} from './codemode.ts'

/** Cordis plugin name. */
export const name = 'ptc-tool-executor'
/** Activate the executor only while its registry, prompt service, and runtime are available. */
export const inject = ['tools', 'systemPrompt', 'ptcRuntime']

/**
 * Select PTC execution in the mounting scope.
 * Schema projection and execution reject unsupported runtime languages.
 * @param ctx - context owning this executor's selection and lifetime.
 * @param config - timeout-based subcall allowance, concurrency limits, and presentation.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.tools.setExecutor(new PtcExecutor(ctx, config))
}
