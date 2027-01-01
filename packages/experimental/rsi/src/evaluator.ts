/**
 * Isolated worktree evaluator for RSI SurfaceSpec evaluation.
 *
 * Creates git worktrees under `/mnt/workspace/tmp/rsi-eval` (never `/tmp`),
 * renders a SurfaceSpec as a top-level Cordis patch array
 * (`packages/boot/app-boot/src/index.ts` `parsePatchList`), spawns
 * `dsh --profile headless --json --patch <overlay>`, resolves the persisted
 * session log, runs the task grader, and extracts metrics.
 */

import type { EvaluateOptions, EvaluateResult, ReplayTask, SurfaceSpec, TelemetrySummary, ModelPin } from './types.js'
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execSync, spawn, spawnSync } from 'node:child_process'
import { validateSurfaceSpec, validateReplayTask } from './surface-spec.js'
import { extractTelemetry } from './telemetry.js'
import { buildRunScoreRecord } from './run-score-record.js'

/** Default scratch root for homes, worktrees, and task files. Never `/tmp`. */
export const RSI_DEFAULT_TMP_ROOT = '/mnt/workspace/tmp/rsi-eval'

/** Permission mode granting the eval sandbox full workspace access. */
export const RSI_PERMISSION_MODE = 'danger-full-access'

/** Session generations to probe, newest first. */
const SESSION_VERSIONS = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]

/**
 * Resolve the scratch root for default homes and worktrees.
 *
 * @param options - Evaluation options.
 * @returns Scratch root path.
 */
export function resolveTmpRoot(options: { tmpRoot?: string }): string {
  return options.tmpRoot ?? process.env.RSI_TMP_ROOT ?? RSI_DEFAULT_TMP_ROOT
}

/**
 * Create an isolated git worktree for evaluation.
 *
 * @param repoRoot - Root of the git repository
 * @param branchName - Name for the new branch
 * @param baseBranch - Base branch to create from
 * @param worktreeParent - Parent directory for worktrees
 * @returns Path to the created worktree
 */
function createWorktree(
  repoRoot: string,
  branchName: string,
  baseBranch: string,
  worktreeParent: string,
): string {
  const worktreePath = join(worktreeParent, `rsi-eval-${branchName}`)

  // Ensure parent directory exists
  if (!existsSync(worktreeParent)) {
    mkdirSync(worktreeParent, { recursive: true })
  }

  // Create worktree
  execSync(`git worktree add -b ${branchName} "${worktreePath}" ${baseBranch}`, {
    cwd: repoRoot,
    stdio: 'pipe',
  })

  return worktreePath
}

/**
 * Remove a git worktree and its branch.
 *
 * @param repoRoot - Root of the git repository
 * @param worktreePath - Path to the worktree to remove
 * @param branchName - Name of the branch to delete
 */
function removeWorktree(repoRoot: string, worktreePath: string, branchName: string): void {
  try {
    execSync(`git worktree remove --force "${worktreePath}"`, {
      cwd: repoRoot,
      stdio: 'pipe',
    })
  } catch (_removeWorktreeFailed) {
    // Best-effort cleanup: a missing worktree leaves the repository consistent.
  }
  try {
    execSync(`git branch -D ${branchName}`, {
      cwd: repoRoot,
      stdio: 'pipe',
    })
  } catch (_deleteBranchFailed) {
    // Best-effort cleanup: a missing branch leaves the repository consistent.
  }
}

/**
 * Apply task setup to a worktree.
 *
 * @param worktreePath - Path to the worktree
 * @param task - Task definition with setup configuration
 */
function applySetup(worktreePath: string, task: ReplayTask): void {
  // Create files
  if (task.setup.files) {
    for (const [filePath, content] of Object.entries(task.setup.files)) {
      const fullPath = join(worktreePath, filePath)
      const dir = fullPath.split('/').slice(0, -1).join('/')
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(fullPath, content, 'utf-8')
    }
  }

  // Run setup commands
  if (task.setup.commands) {
    for (const command of task.setup.commands) {
      execSync(command, {
        cwd: worktreePath,
        stdio: 'pipe',
      })
    }
  }
}

/**
 * Materialize `dsh_instructions.appendText` as a worktree-local instruction
 * overlay. The `agent-instructions` row has no free-text field, so extra
 * instruction text for one evaluation ships as `AGENTS.local.md`, which the
 * row loads after the base candidates by default.
 *
 * @param worktreePath - Path to the worktree
 * @param spec - SurfaceSpec with an optional instruction append
 */
function materializeInstructionAppend(worktreePath: string, spec: SurfaceSpec): void {
  const appendText = spec.surfaces.dsh_instructions?.appendText
  if (appendText === undefined || appendText.trim() === '') return
  writeFileSync(join(worktreePath, 'AGENTS.local.md'), `${appendText.trim()}\n`, 'utf-8')
}

/**
 * Extra credential wiring for {@link buildIsolatedEnv}.
 */
export interface IsolatedEnvOptions {
  /** Credential env-var names (e.g. the pin's `apiKeyEnv`) forwarded explicitly to the child. */
  credentialEnvs?: string[]
  /** Dotenv file (`~` allowed) supplying values missing from the process environment. */
  envFile?: string
}

/**
 * Expand a leading `~/` against the current home directory.
 *
 * @param path - Raw filesystem path.
 * @returns Expanded path.
 */
function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return path
}

/**
 * Parse a dotenv document into key/value pairs (`KEY=value`, optional `export `).
 *
 * @param path - Dotenv file path.
 * @returns Parsed entries.
 */
function parseEnvFile(path: string): Record<string, string> {
  const text = readFileSync(expandHome(path), 'utf-8')
  const values: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line)
    if (match === null) continue
    const key = match[1]
    let value = (match[2] ?? '').trim()
    if (value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    if (key !== undefined) values[key] = value
  }
  return values
}

/**
 * Build isolated environment variables for DSH.
 *
 * Passes the process environment through and overrides the isolation roots,
 * the eval permission grant, and launch-time credentials
 * (`packages/bundle/headless/cordis.patch.yml` disables the credential store,
 * so one-shot jobs resolve the key from the environment). Because the
 * evaluator isolates `DSH_HOME`, a route dotenv file (for example
 * `~/.dsh/.env`) can supply credentials the user-level `.env` would normally
 * provide, and any route `apiKeyEnv` is forwarded explicitly.
 *
 * @param dshHome - Root directory for DSH_HOME isolation
 * @param dshAgentsHome - Root directory for DSH_AGENTS_HOME isolation
 * @param options - Extra credential wiring for the model pin
 * @returns Environment variables object, usable directly as spawn env
 */
export function buildIsolatedEnv(
  dshHome: string,
  dshAgentsHome: string,
  options: IsolatedEnvOptions = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    DSH_HOME: dshHome,
    DSH_AGENTS_HOME: dshAgentsHome,
    DSH_PERMISSION_MODE: RSI_PERMISSION_MODE,
  }
  const fileValues = options.envFile === undefined ? {} : parseEnvFile(options.envFile)
  for (const [name, value] of Object.entries(fileValues)) {
    if (env[name] === undefined) env[name] = value
  }
  // Launch-time credentials resolve per request; keep explicit so a missing
  // key fails loud at the provider instead of falling back to the store.
  const credentialNames = new Set<string>(['DEEPSEEK_API_KEY', ...(options.credentialEnvs ?? [])])
  for (const name of credentialNames) {
    const value = process.env[name] ?? fileValues[name]
    if (value !== undefined) env[name] = value
  }
  if (process.env.DEEPSEEK_BASE_URL !== undefined) {
    env.DEEPSEEK_BASE_URL = process.env.DEEPSEEK_BASE_URL
  }
  if (env.PATH === undefined || env.PATH === '') {
    env.PATH = '/usr/bin:/bin'
  }
  return env
}

/**
 * Render a scalar or string array as YAML flow.
 *
 * @param value - Value to render.
 * @returns YAML text.
 */
function renderFlowValue(value: string | number | boolean | null | Array<string | number | boolean>): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    return `[${value.map(item => typeof item === 'string' ? JSON.stringify(item) : String(item)).join(', ')}]`
  }
  return String(value)
}

/**
 * Render a YAML block sequence of mappings (for example `models:` entries).
 *
 * @param items - Mapping items.
 * @param indent - Indent width of each `- ` marker.
 * @returns YAML lines.
 */
function renderObjectArray(items: Array<Record<string, unknown>>, indent: number): string[] {
  const pad = ' '.repeat(indent)
  const lines: string[] = []
  for (const item of items) {
    const entries = Object.entries(item)
    if (entries.length === 0) {
      lines.push(`${pad}- {}`)
      continue
    }
    entries.forEach(([key, value], index) => {
      const prefix = index === 0 ? `${pad}- ` : `${pad}  `
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        lines.push(`${prefix}${key}:`)
        lines.push(...renderBody(value as Record<string, unknown>, indent + 4))
      } else if (Array.isArray(value) && value.some(entry => entry !== null && typeof entry === 'object')) {
        lines.push(`${prefix}${key}:`)
        lines.push(...renderObjectArray(value as Array<Record<string, unknown>>, indent + 4))
      } else if (Array.isArray(value)) {
        lines.push(`${prefix}${key}: ${renderFlowValue(value as Array<string | number | boolean>)}`)
      } else {
        lines.push(`${prefix}${key}: ${renderFlowValue(value as string | number | boolean | null)}`)
      }
    })
  }
  return lines
}

/**
 * Render one patch entry body as block YAML.
 *
 * @param body - Entry fields below the `- id:` line.
 * @param indent - Current indent width.
 * @returns YAML lines.
 */
function renderBody(body: Record<string, unknown>, indent: number): string[] {
  const pad = ' '.repeat(indent)
  const lines: string[] = []
  for (const [key, value] of Object.entries(body)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`${pad}${key}:`)
      lines.push(...renderBody(value as Record<string, unknown>, indent + 2))
    } else if (Array.isArray(value) && value.some(item => item !== null && typeof item === 'object')) {
      lines.push(`${pad}${key}:`)
      lines.push(...renderObjectArray(value as Array<Record<string, unknown>>, indent + 2))
    } else if (Array.isArray(value)) {
      lines.push(`${pad}${key}: ${renderFlowValue(value as Array<string | number | boolean>)}`)
    } else {
      lines.push(`${pad}${key}: ${renderFlowValue(value as string | number | boolean | null)}`)
    }
  }
  return lines
}

/**
 * A Cordis patch entry: the loader row id plus its replacement or insert.
 */
interface OverlayEntry {
  id: string
  body: Record<string, unknown>
}

/**
 * Build Cordis patch entries for a SurfaceSpec.
 *
 * Every entry targets a loader row by id; a `config` entry replaces the
 * targeted row's whole `config` rather than merging into it, so only keys
 * the surface owns are stated and the `--dump-config` guard verifies no
 * incumbent key is silently dropped.
 *
 * @param spec - SurfaceSpec to convert.
 * @param model - Model pin overriding `spec.model` for this run.
 * @returns Patch entries in row order.
 */
export function buildOverlayEntries(spec: SurfaceSpec, model?: ModelPin): OverlayEntry[] {
  const entries: OverlayEntry[] = []
  const surfaces = spec.surfaces

  if (surfaces.dsh_system_prompt?.personaPrefix !== undefined) {
    entries.push({
      id: 'system-prompt',
      body: { config: { personaPrefix: surfaces.dsh_system_prompt.personaPrefix } },
    })
  }

  if (surfaces.dsh_instructions?.maxBytes !== undefined) {
    entries.push({
      id: 'agent-instructions',
      body: { config: { maxBytes: surfaces.dsh_instructions.maxBytes } },
    })
  }

  if (surfaces.dsh_guard?.repeatToolReminder !== undefined) {
    const reminder = surfaces.dsh_guard.repeatToolReminder
    const config: Record<string, unknown> = {}
    if (reminder.thresholds !== undefined) config.thresholds = [...reminder.thresholds]
    if (reminder.argumentsPreviewChars !== undefined) config.argumentsPreviewChars = reminder.argumentsPreviewChars
    entries.push({ id: 'repeat-tool-reminder', body: { config } })
  }

  if (surfaces.dsh_compaction?.toolResultPruner !== undefined) {
    const pruner = surfaces.dsh_compaction.toolResultPruner
    const config: Record<string, unknown> = {}
    if (pruner.thresholdChars !== undefined) config.thresholdChars = pruner.thresholdChars
    if (pruner.headChars !== undefined) config.headChars = pruner.headChars
    if (pruner.tailChars !== undefined) config.tailChars = pruner.tailChars
    entries.push({ id: 'tool-result-pruner', body: { config } })
  }

  if (surfaces.dsh_compaction?.imageOffloadEnabled !== undefined) {
    const entry: OverlayEntry = { id: 'image-offload', body: {} }
    if (!surfaces.dsh_compaction.imageOffloadEnabled) {
      entry.body.disabled = true
    }
    entries.push(entry)
  }

  if (surfaces.dsh_tools_mode !== undefined) {
    const mode = surfaces.dsh_tools_mode
    if (mode.executor === 'ptc') {
      const config: Record<string, unknown> = {}
      if (mode.maxParallelSubCalls !== undefined) config.maxParallelSubCalls = mode.maxParallelSubCalls
      const ptcEntry: OverlayEntry = { id: 'tool-executor-ptc', body: {} }
      if (Object.keys(config).length > 0) ptcEntry.body.config = config
      entries.push(ptcEntry)
      entries.push({ id: 'tool-executor-native', body: { disabled: true } })
    } else if (mode.executor === 'native') {
      entries.push({ id: 'tool-executor-ptc', body: { disabled: true } })
    } else if (mode.maxParallelSubCalls !== undefined) {
      entries.push({
        id: 'tool-executor-ptc',
        body: { config: { maxParallelSubCalls: mode.maxParallelSubCalls } },
      })
    }
  }

  const skillDirs = (surfaces.skill ?? [])
    .filter(skill => skill.enabled !== false)
    .map(skill => skill.path)
  if (skillDirs.length > 0) {
    entries.push({
      id: 'skill-filesystem',
      body: {
        config: {
          customSkillDirs: skillDirs,
          includeDefaultRoots: false,
        },
      },
    })
  }

  const pin = model ?? spec.model
  if (pin !== undefined && pin.provider !== undefined) {
    if (pin.provider === 'deepseek-official') {
      const config: Record<string, unknown> = {}
      if (pin.baseURL !== undefined) config.baseURL = pin.baseURL
      if (pin.apiKeyEnv !== undefined) config.apiKeyEnv = pin.apiKeyEnv
      if (Object.keys(config).length > 0) {
        entries.push({ id: 'llm-deepseek', body: { config } })
      }
    } else if (
      pin.api !== undefined
      || pin.baseURL !== undefined
      || pin.apiKeyEnv !== undefined
      || pin.displayName !== undefined
      || pin.models !== undefined
    ) {
      const route: Record<string, unknown> = {}
      if (pin.displayName !== undefined) route.displayName = pin.displayName
      if (pin.api !== undefined) route.api = pin.api
      if (pin.apiKeyEnv !== undefined) route.apiKeyEnv = pin.apiKeyEnv
      if (pin.baseURL !== undefined) route.baseURL = pin.baseURL
      if (pin.models !== undefined) {
        route.models = pin.models.map((entry) => {
          const modelEntry: Record<string, unknown> = { id: entry.id }
          if (entry.name !== undefined) modelEntry.name = entry.name
          if (entry.input !== undefined) modelEntry.input = [...entry.input]
          if (entry.contextWindow !== undefined) modelEntry.contextWindow = entry.contextWindow
          if (entry.maxTokens !== undefined) modelEntry.maxTokens = entry.maxTokens
          if (entry.reasoningEfforts !== undefined) {
            modelEntry.reasoningEfforts = entry.reasoningEfforts === false
              ? false
              : { ...entry.reasoningEfforts }
          }
          return modelEntry
        })
      }
      entries.push({
        id: 'llm-pi-ai',
        body: { config: { providers: { [pin.provider]: route } } },
      })
    }
  }
  if (pin !== undefined && (pin.provider !== undefined || pin.model !== undefined)) {
    const config: Record<string, unknown> = {}
    if (pin.provider !== undefined) config.provider = pin.provider
    if (pin.model !== undefined) config.model = pin.model
    if (pin.reasoningEffort !== undefined) config.reasoningEffort = pin.reasoningEffort
    entries.push({ id: 'agent-default-model', body: { config } })
  }

  return entries
}

/**
 * Render patch entries as a top-level YAML patch array loadable by
 * `loadOverlayPatches` (`--patch`).
 *
 * @param entries - Patch entries.
 * @returns YAML document text.
 */
export function renderOverlayYaml(entries: OverlayEntry[]): string {
  const lines: string[] = []
  for (const entry of entries) {
    lines.push(`- id: ${entry.id}`)
    lines.push(...renderBody(entry.body, 2))
  }
  return `${lines.join('\n')}\n`
}

/**
 * Generate a Cordis overlay patch file from a SurfaceSpec.
 *
 * Writes a top-level YAML array of loader patch entries (never a
 * `{ patches, inserts }` envelope) to `outputPath`.
 *
 * @param spec - SurfaceSpec to convert
 * @param outputPath - Path to write the overlay file
 * @param model - Model pin overriding `spec.model` for this run
 */
export function generateOverlay(spec: SurfaceSpec, outputPath: string, model?: ModelPin): void {
  writeFileSync(outputPath, renderOverlayYaml(buildOverlayEntries(spec, model)), 'utf-8')
}

/**
 * Escape one code unit in the `~XXXX` form the session format uses.
 *
 * @param code - UTF-16 code unit.
 * @returns Escaped code unit.
 */
function escapeCodeUnitForEval(code: number): string {
  return `~${code.toString(16).toUpperCase().padStart(4, '0')}`
}

/**
 * Encode one path segment exactly like `encodeSegment`
 * (`packages/session/session-persistence-jsonl/src/format.ts`): safe code
 * units stay literal, everything else (including `~`) becomes `~XXXX`.
 *
 * @param raw - Raw segment; must be non-empty.
 * @returns Escaped single path segment.
 */
export function encodeSegmentForEval(raw: string): string {
  if (raw.length === 0) throw /* plain-error: offline evaluation input validation. */ new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  const chars = Array.from({ length: raw.length }, (_, index) => {
    const ch = raw.charAt(index)
    return ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch) ? ch : escapeCodeUnitForEval(raw.charCodeAt(index))
  })
  return chars.join('')
}

/**
 * Build the readable directory key for a project path exactly like
 * `projectKey` (`packages/session/session-persistence-jsonl/src/format.ts`):
 * separators and drive separators become `-`, unsafe code units become
 * `~XXXX`, the slug is bounded to 251 code units.
 *
 * @param cwd - The session's project directory.
 * @returns Single filesystem-safe project directory name.
 */
export function projectKeyForEval(cwd: string): string {
  if (cwd.length === 0) throw /* plain-error: offline evaluation input validation. */ new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let index = 0; index < cwd.length; index += 1) {
    const ch = cwd.charAt(index)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
      continue
    }
    separatorRun = false
    const safe = ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)
    readable += safe ? ch : escapeCodeUnitForEval(cwd.charCodeAt(index))
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

/**
 * Session log filename for one format generation: `session.jsonl[.zstd]` for
 * v0, `session.vN.jsonl[.zstd]` for later generations.
 *
 * @param version - Non-negative format generation.
 * @param compressed - Whether the artifact is zstd-compressed.
 * @returns Canonical filename.
 */
function sessionLogFilename(version: number, compressed: boolean): string {
  const stem = version === 0 ? 'session' : `session.v${version}`
  return compressed ? `${stem}.jsonl.zstd` : `${stem}.jsonl`
}

/**
 * Resolve the session log path for a completed run.
 *
 * Sessions persist under `<dshHome>/sessions` (`session-persistence-jsonl`
 * `root: dshHomePath('sessions')`), grouped by `projectKey(cwd)` with the
 * session id encoded by `encodeSegment`.
 *
 * @param dshHome - DSH_HOME directory
 * @param cwd - Worktree path used as the session cwd
 * @param sessionId - Session identifier
 * @returns Path to the session log file (existing, or the newest-generation guess)
 */
export function resolveSessionPath(dshHome: string, cwd: string, sessionId: string): string {
  const sessionDir = join(join(dshHome, 'sessions'), projectKeyForEval(cwd), encodeSegmentForEval(sessionId))

  for (const version of SESSION_VERSIONS) {
    for (const compressed of [true, false]) {
      const candidate = join(sessionDir, sessionLogFilename(version, compressed))
      if (existsSync(candidate)) {
        return candidate
      }
    }
  }

  // Fall back to any session log in the directory (partial writes, new generations).
  if (existsSync(sessionDir)) {
    let names: string[] = []
    try {
      names = readdirSync(sessionDir).filter(name => name.startsWith('session') && name.includes('.jsonl'))
    } catch (_readdirFailed) {
      // An unreadable session directory falls through to the newest-generation guess.
    }
    names.sort()
    const newest = names[names.length - 1]
    if (newest !== undefined) {
      return join(sessionDir, newest)
    }
  }

  return join(sessionDir, sessionLogFilename(SESSION_VERSIONS[0] ?? 4, true))
}

/**
 * Extract the session id from `--json` NDJSON output (the opening
 * `{ type: 'session', sessionId, cwd }` event).
 *
 * @param stdout - Raw NDJSON stdout.
 * @returns Session id, or 'unknown' when no session event is present.
 */
export function extractSessionId(stdout: string): string {
  const lines = stdout.trim().split('\n').filter(line => line.trim())
  for (const line of lines) {
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch (_malformedLine) {
      // Non-JSON stdout lines carry no session event; skip them.
      continue
    }
    if (
      typeof event === 'object' &&
      event !== null &&
      'type' in event &&
      event.type === 'session' &&
      'sessionId' in event &&
      typeof event.sessionId === 'string'
    ) {
      return event.sessionId
    }
  }
  return 'unknown'
}

/**
 * Build argv for the headless eval invocation.
 *
 * @param overlayPath - Candidate overlay patch path.
 * @param prompt - Task prompt.
 * @returns Argv for the `dsh` binary.
 */
export function buildDshArgs(overlayPath: string, prompt: string): string[] {
  // The launcher parses its own flags only until the first unknown token, so
  // `--patch` must precede the headless app's `--json` flag.
  return [
    '--profile', 'headless',
    '--patch', overlayPath,
    '--json',
    prompt,
  ]
}

/**
 * Result of running one task grader.
 */
export interface GraderVerdict {
  /** Whether the grader passed. */
  passed: boolean
  /** Combined grader stdout/stderr. */
  output: string
  /** Grader process exit code. */
  exitCode: number
}

/**
 * Run a task grader in the worktree. Pass/fail follows the grader's own
 * exit code against `expectExitCode` (default 0) and the optional
 * `expectOutput` substring — never the `dsh` process exit code.
 *
 * @param task - Task definition.
 * @param cwd - Worktree path.
 * @returns Grader verdict.
 */
export function runGrader(task: ReplayTask, cwd: string): GraderVerdict {
  const expected = task.grader.expectExitCode ?? 0
  const result = spawnSync('sh', ['-c', task.grader.command], {
    cwd,
    encoding: 'utf-8',
    timeout: task.grader.timeoutMs ?? 30000,
  })
  const output = `${result.stdout}${result.stderr}`
  const exitCode = result.status ?? 1
  const passed = exitCode === expected
    && (task.grader.expectOutput === undefined || output.includes(task.grader.expectOutput))
  return { passed, output, exitCode }
}

/**
 * Evaluation outcome with result and telemetry.
 */
interface EvaluationOutcome {
  result: EvaluateResult
  telemetry: TelemetrySummary
}

/**
 * Run a single task in an isolated worktree.
 *
 * Spawns the dsh CLI with the headless profile, captures telemetry,
 * runs the grader, and extracts metrics.
 *
 * @param task - Task definition
 * @param spec - SurfaceSpec to apply
 * @param options - Evaluation options
 * @returns Evaluation outcome with result and telemetry
 */
async function runTask(
  task: ReplayTask,
  spec: SurfaceSpec,
  options: EvaluateOptions,
): Promise<EvaluationOutcome> {
  const tmpRoot = resolveTmpRoot(options)
  const repoRoot = process.cwd()
  const worktreeParent = options.worktreeParent ?? join(tmpRoot, 'worktrees')
  const branchName = `rsi-eval-${task.id}-${Date.now()}`
  const dshHome = options.dshHome ?? join(tmpRoot, 'dsh-home')
  const dshAgentsHome = options.dshAgentsHome ?? join(tmpRoot, 'dsh-agents-home')
  const timeoutMs = options.timeoutMs ?? spec.limits.maxDurationMs ?? 600000
  const dshBin = options.dshBin ?? process.env.DSH_BIN ?? 'dsh'

  let worktreePath: string | null = null

  try {
    // Create isolated worktree
    worktreePath = createWorktree(repoRoot, branchName, options.baseBranch ?? 'HEAD', worktreeParent)

    // Apply task setup and surface instruction overlay
    applySetup(worktreePath, task)
    materializeInstructionAppend(worktreePath, spec)

    // Generate overlay patch
    const overlayPath = join(worktreePath, '.rsi-overlay.patch.yml')
    generateOverlay(spec, overlayPath, options.model)

    // Build isolated environment (permission grant + launch-time credentials)
    const pin = options.model ?? spec.model
    const envOptions: IsolatedEnvOptions = {}
    if (pin?.apiKeyEnv !== undefined) envOptions.credentialEnvs = [pin.apiKeyEnv]
    const envFile = options.envFile ?? pin?.envFile
    if (envFile !== undefined) envOptions.envFile = envFile
    const env = buildIsolatedEnv(dshHome, dshAgentsHome, envOptions)

    // Spawn dsh CLI
    const startTime = Date.now()
    const dshArgs = buildDshArgs(overlayPath, task.prompt)

    const dshProcess = spawn(dshBin, dshArgs, {
      cwd: worktreePath,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    })

    let stdout = ''
    let stderr = ''

    dshProcess.stdout.on('data', (data: Buffer) => {
      stdout += data.toString()
    })

    dshProcess.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })

    const exitCode = await new Promise<number | null>((resolve) => {
      dshProcess.on('close', (code) => { resolve(code) })
      dshProcess.on('error', () => { resolve(null) })
    })

    const durationMs = Date.now() - startTime

    // Write NDJSON telemetry to the scratch root (never the worktree).
    const telemetryDir = join(tmpRoot, 'telemetry')
    if (!existsSync(telemetryDir)) {
      mkdirSync(telemetryDir, { recursive: true })
    }
    const telemetryPath = join(telemetryDir, `${task.id}-${Date.now()}.ndjson`)
    writeFileSync(telemetryPath, stdout, 'utf-8')

    // Resolve the persisted session log and extract billed usage.
    const sessionId = extractSessionId(stdout)
    const sessionPath = resolveSessionPath(dshHome, worktreePath, sessionId)

    // Extract telemetry from the NDJSON file and the session log.
    const telemetry = extractTelemetry(telemetryPath, sessionPath, durationMs)

    // Run the grader: pass/fail follows the grader's own exit code.
    const verdict = runGrader(task, worktreePath)
    const dshFailed = exitCode === null || exitCode !== 0
    const stderrNote = stderr === '' ? '' : ` stderr=${stderr.slice(0, 2000)}`

    // Score the run against the MMX formula; infra failures score as nulls.
    const runScore = buildRunScoreRecord({
      task,
      model: pin,
      telemetry,
      sessionPath,
      passed: verdict.passed,
      infraFailure: dshFailed,
    })

    const result: EvaluateResult = {
      taskId: task.id,
      passed: verdict.passed,
      metrics: telemetry,
      telemetryPath,
      sessionPath,
      graderOutput: verdict.output,
      runScore,
      ...(dshFailed || stderr !== '' ? { error: `dsh exit=${String(exitCode)}${stderrNote}` } : {}),
    }

    return { result, telemetry }
  } finally {
    // Clean up worktree
    if (worktreePath && !options.preserveWorktree) {
      removeWorktree(repoRoot, worktreePath, branchName)
    }
  }
}

/**
 * Evaluate a SurfaceSpec against a task in an isolated worktree.
 *
 * @param specPath - Path to the SurfaceSpec JSON file
 * @param taskPath - Path to the task definition JSON file
 * @param options - Additional evaluation options
 * @returns Evaluation result with telemetry
 */
export async function evaluate(
  specPath: string,
  taskPath: string,
  options: Partial<EvaluateOptions> = {},
): Promise<EvaluateResult> {
  // Load and validate spec
  const specContent = readFileSync(specPath, 'utf-8')
  const spec: unknown = JSON.parse(specContent)
  const specResult = validateSurfaceSpec(spec)
  if (!specResult.valid || !specResult.value) {
    throw /* plain-error: offline evaluation input validation. */ new Error(`Invalid SurfaceSpec: ${specResult.errors.join(', ')}`)
  }

  // Load and validate task
  const taskContent = readFileSync(taskPath, 'utf-8')
  const rawTask: unknown = JSON.parse(taskContent)
  const taskResult = validateReplayTask(rawTask)
  if (!taskResult.valid || !taskResult.value) {
    throw /* plain-error: offline evaluation input validation. */ new Error(`Invalid ReplayTask: ${taskResult.errors.join(', ')}`)
  }
  const task = taskResult.value

  // Merge options
  const fullOptions: EvaluateOptions = {
    specPath,
    taskPath,
    ...options,
  }

  // Run task
  const { result } = await runTask(task, specResult.value, fullOptions)

  return result
}
