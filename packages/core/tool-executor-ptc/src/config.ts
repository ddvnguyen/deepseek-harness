/** Configuration shared by plugin mounting and direct executor construction. @module */
import z from '@deepseek-ai/schemastery'
import { DEFAULT_CORE_TOOLS } from './codemode.ts'

/** How the executor presents its tools to the model. */
export type PtcPresentation = 'ptc' | 'codemode'

/** Program execution limits. */
export interface Config {
  /** Nested tool-call attempts per minute of resolved runtime timeout, including failed calls. */
  maxSubCallsPerMinute: number
  /** Maximum overlapping concurrency-safe program subcalls. */
  maxParallelSubCalls: number
  /**
   * Model presentation. `ptc` sends only `run_code` plus a generated SDK for
   * every visible tool; `codemode` sends `run_code` plus a core-only SDK and
   * on-demand `codemode` discovery helpers inside the sandbox.
   */
  presentation: PtcPresentation
  /**
   * Core tool names that stay declared upfront under `codemode` presentation.
   * Only names present in the visible set are declared; absent names are
   * omitted. Ignored under `ptc`.
   */
  coreTools: string[]
}

/** Validated timeout-based call allowance and concurrency; parallelism of one makes subcalls serial. */
export const Config: z<Partial<Config>, Config> = z.object({
  maxSubCallsPerMinute: z.natural().min(1).default(1024),
  maxParallelSubCalls: z.natural().min(1).default(10),
  presentation: z.union(['ptc', 'codemode'] as const).default('ptc'),
  coreTools: z.array(z.string().min(1)).min(1).default([...DEFAULT_CORE_TOOLS]),
})
