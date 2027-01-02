/**
 * Shared sandbox-wrapping mechanics for `ctx.shell` executors. Tracks
 * per-process confinement facts, wraps each invocation's argv through
 * `ctx.sandbox.confine`, decorates the foreground `result()` projection, and
 * stamps `proc.sandbox` before `done` settles.
 * @module @deepseek-ai/dsh-shell/sandbox
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  SandboxUnavailableError,
  classifyRunnerFailure,
  isRunnerSpawnFailure,
  matchesSignature,
} from '@deepseek-ai/dsh-sandbox'
import type {
  ConfinedArgv,
  ConfinedSandboxMode,
  RunnerFailureRule,
  SandboxEnforcement,
  SandboxExecutionPolicy,
} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { ShellExecSpec, ShellExecution, ShellProcess, ShellRunResult } from './types.ts'

/** Per-process confinement facts retained until settlement. */
interface SandboxProcessFacts {
  mode: ConfinedSandboxMode
  enforcement: SandboxEnforcement
  denialSignatures: readonly string[]
  runnerFailureRules: readonly RunnerFailureRule[]
  runnerProgram: string | undefined
  workdir: string
}

/** Callback matching {@link LocalShellExecutor.executeArgv}. */
export type ExecuteArgvFn = (
  spec: ShellExecSpec,
  argvOrPrepare: readonly string[] | ((signal: AbortSignal) => Promise<readonly string[]>),
  onStarted?: (process: ShellExecution) => void,
) => Promise<ShellExecution>

/**
 * Decorate a handle's foreground projection in place, memoized once. The
 * handle keeps its identity (never wrapped in a second object) because the
 * per-process facts and `onProcessDone` key on the exact instance.
 */
export function decorateShellResult(
  ex: ShellExecution,
  map: (result: ShellRunResult) => ShellRunResult,
  mapError?: (error: unknown) => never,
): ShellExecution {
  const base = ex.result.bind(ex)
  let decorated: Promise<ShellRunResult> | undefined
  ex.result = () => {
    decorated ??= base().then(map, mapError)
    return decorated
  }
  return ex
}

/**
 * Per-executor helper holding confinement facts and settlement logic so both
 * bash and pwsh sandbox executors inherit their local executor's `Config`
 * verbatim without duplicating confinement mechanics.
 */
export class SandboxShellHelper {
  /**
   * Per-process confinement facts retained until settlement. Providers may
   * vary enforcement and diagnostic dialect between overlapping calls, so a
   * shared latest-wrap value would classify a process against the wrong facts.
   * Unconfined processes have no entry.
   */
  readonly processFacts = new Map<ShellProcess, SandboxProcessFacts>()

  /**
   * Execute one spec under its resolved sandbox policy.
   * @param ctx - executor context carrying `ctx.sandbox`.
   * @param spec - resolved execution spec with `sandboxPolicy` stamped.
   * @param innerArgv - shell-specific inner invocation argv to confine.
   * @param executeUnconfined - fallback for `danger-full-access`.
   * @param executeArgv - local executor's protected `executeArgv` hook.
   * @returns the decorated execution handle.
   */
  async execute(
    ctx: Context,
    spec: ShellExecSpec,
    innerArgv: readonly string[],
    executeUnconfined: () => Promise<ShellExecution>,
    executeArgv: ExecuteArgvFn,
  ): Promise<ShellExecution> {
    const policy = spec.sandboxPolicy as SandboxExecutionPolicy
    const { mode } = policy
    if (mode === 'danger-full-access') {
      return decorateShellResult(
        await executeUnconfined(),
        result => ({ ...result, sandbox: { mode, denied: false } }),
      )
    }
    let confined: ConfinedArgv | undefined
    const ex = await executeArgv(spec, async (signal) => {
      const prepared = await ctx.sandbox.confine([...innerArgv], { ...policy, mode }, signal)
      signal.throwIfAborted()
      confined = prepared
      return prepared.argv
    }, (process) => {
      const facts = confined as ConfinedArgv
      this.processFacts.set(process, {
        mode,
        enforcement: facts.enforcement,
        denialSignatures: facts.denialSignatures,
        runnerFailureRules: facts.runnerFailureRules,
        runnerProgram: facts.argv[0],
        workdir: spec.workdir,
      })
    })
    return decorateShellResult(ex, (result) => {
      if (confined === undefined) return { ...result, sandbox: { mode, denied: false } }
      const { enforcement, denialSignatures, runnerFailureRules } = confined
      // Runner failure outranks denial because the command did not run. Carry
      // the matched fatal line, not an informational line that preceded it.
      const runnerFailure = classifyRunnerFailure(result.exitCode, result.stderr.text, runnerFailureRules)
      if (runnerFailure !== undefined) {
        throw new SandboxUnavailableError(mode, runnerFailure.detail)
      }
      return {
        ...result,
        sandbox: {
          mode,
          denied: matchesSignature(result.exitCode, result.stderr.text, denialSignatures),
          enforcement,
        },
      }
    }, (error) => {
      // An upstream abort remains cancellation even when it prevents spawn.
      if (spec.signal?.aborted === true) spec.signal.throwIfAborted()
      if (confined !== undefined && isRunnerSpawnFailure(error, confined.argv[0], spec.workdir)) {
        throw new SandboxUnavailableError(mode, String(error))
      }
      throw error
    })
  }

  /**
   * Stamp per-process sandbox facts before `done` settles. Full-access
   * processes have no facts; signal deaths are not denials.
   */
  onProcessDone(proc: ShellProcess, stderr: string, providerRejected: boolean, providerError?: unknown): void {
    const facts = this.processFacts.get(proc)
    if (facts === undefined) return
    this.processFacts.delete(proc)
    // A provider rejection exposes no public failure stage. Attribute it to
    // the confinement runner only when the error independently names argv[0].
    // Otherwise settled runner failure outranks denial-like diagnostics.
    const runnerFailed = providerRejected
      ? isRunnerSpawnFailure(providerError, facts.runnerProgram, facts.workdir)
      : classifyRunnerFailure(proc.exitCode, stderr, facts.runnerFailureRules) !== undefined
    proc.sandbox = {
      mode: facts.mode,
      denied: !runnerFailed && matchesSignature(proc.exitCode, stderr, facts.denialSignatures),
      enforcement: facts.enforcement,
      ...(runnerFailed ? { runnerFailed } : {}),
    }
  }
}

/** Structural constraint for a local shell executor base class passed to {@link createSandboxShellExecutor}. */
export interface LocalShellExecutorBase {
  ctx: Context
  resolve(request: import('./types.ts').ShellExecRequest): ShellExecSpec
  execute(spec: ShellExecSpec): Promise<ShellExecution>
  protected?: never
}

/**
 * Create a sandbox-consuming subclass over a local shell executor class.
 * Keeps `Config` inherited verbatim for the config catalog while eliminating
 * duplicate `SandboxBashExecutor` / `SandboxPwshExecutor` class bodies.
 */
export function createSandboxShellExecutor<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  TBase extends abstract new (...args: any[]) => {
    resolve(request: import('./types.ts').ShellExecRequest): ShellExecSpec
    execute(spec: ShellExecSpec): Promise<ShellExecution>
  },
>(Base: TBase): TBase {
  abstract class SandboxedExecutor extends Base {
    static inject = ['subprocess', 'sandbox', 'sandboxPolicy']

    private readonly mode: import('@deepseek-ai/dsh-sandbox').SandboxMode
    private readonly sandboxHelper = new SandboxShellHelper()

    /** Exposed for unit/confinement tests verifying zero leaked entries after settlement. */
    protected get processFacts(): Map<ShellProcess, SandboxProcessFacts> {
      return this.sandboxHelper.processFacts
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(...args: any[]) {
      super(...args)
      this.mode = this.selfCtx.sandboxPolicy.defaultMode
    }

    private get selfCtx(): Context {
      return (this as unknown as { ctx: Context }).ctx
    }

    get sandboxMode(): import('@deepseek-ai/dsh-sandbox').SandboxMode {
      return this.mode
    }

    override resolve(request: import('./types.ts').ShellExecRequest): ShellExecSpec {
      return { ...super.resolve(request), sandboxPolicy: request.sandboxPolicy ?? this.selfCtx.sandboxPolicy.resolve() }
    }

    override async execute(spec: ShellExecSpec): Promise<ShellExecution> {
      const self = this as unknown as {
        argv(s: ShellExecSpec): string[]
        executeArgv: ExecuteArgvFn
      }
      return this.sandboxHelper.execute(
        this.selfCtx,
        spec,
        self.argv(spec),
        () => super.execute(spec),
        (s, argvOrPrepare, onStarted) => self.executeArgv(s, argvOrPrepare, onStarted),
      )
    }

    protected onProcessDone(proc: ShellProcess, stderr: string, providerRejected: boolean, providerError?: unknown): void {
      this.sandboxHelper.onProcessDone(proc, stderr, providerRejected, providerError)
      const superHook = (Base.prototype as {
        onProcessDone?: (p: ShellProcess, err: string, rej: boolean, e?: unknown) => void
      }).onProcessDone
      superHook?.call(this, proc, stderr, providerRejected, providerError)
    }
  }
  return SandboxedExecutor as unknown as TBase
}
