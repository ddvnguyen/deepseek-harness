/**
 * SurfaceSpec schema validation.
 *
 * Validates declarative agent configuration specs before evaluation.
 * Uses a lightweight schema validator with clear error messages.
 */

import type {
  SurfaceSpec,
  ReplayTask,
  ReplayTaskKind,
  ReplayTaskRepo,
  ReplayTaskSource,
  BenchmarkSuite,
  KSurfaces,
  SkillSurfaceEntry,
  ModelPin,
  PiAiModelPin,
} from './types.js'
import { K_SURFACE_NAMES } from './types.js'

/** Repositories allowed in the curated M-868 replay corpus. */
const REPLAY_REPOS: readonly ReplayTaskRepo[] = ['deepseek-harness', 'moct', 'multica-x']

/** Trigger categories used by the curated suite. */
const REPLAY_KINDS: readonly ReplayTaskKind[] = ['fix', 'multi-step', 'tool-loop', 'compaction-pressure']

/** Declared MMX complexity tiers (C1-C5) that drive run-score tier budgets. */
const MMX_COMPLEXITY_TIERS: readonly string[] = ['C1', 'C2', 'C3', 'C4', 'C5']

/**
 * Check a full lowercase git object id.
 *
 * @param value - Value to test.
 * @returns Whether the value is a 40-hex commit or blob id.
 */
function isObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
}

/**
 * Validate byte-exact replay source pins.
 *
 * @param input - Raw `source` value.
 * @param errors - Error collector.
 * @returns Typed source pin, or `undefined` when absent.
 */
function validateTaskSource(input: unknown, errors: string[]): ReplayTaskSource | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input)) {
    errors.push('source: must be an object')
    return undefined
  }
  let ok = true
  if (!REPLAY_REPOS.includes(input.repo as ReplayTaskRepo)) {
    errors.push(`source.repo: must be one of ${REPLAY_REPOS.join(', ')}`)
    ok = false
  }
  for (const key of ['commit', 'blobSha'] as const) {
    if (!isObjectId(input[key])) {
      errors.push(`source.${key}: must be a 40-hex git object id`)
      ok = false
    }
  }
  if (typeof input.path !== 'string' || input.path.trim() === '') {
    errors.push('source.path: required non-empty string')
    ok = false
  }
  if (input.parentCommit !== undefined && !isObjectId(input.parentCommit)) {
    errors.push('source.parentCommit: must be a 40-hex git object id')
    ok = false
  }
  if (input.paths !== undefined && (!Array.isArray(input.paths)
    || input.paths.some(path => typeof path !== 'string' || path.trim() === ''))) {
    errors.push('source.paths: must be an array of non-empty strings')
    ok = false
  }
  if (input.excerpt !== undefined) {
    if (!isRecord(input.excerpt)
      || typeof input.excerpt.sha256 !== 'string'
      || !/^[0-9a-f]{64}$/.test(input.excerpt.sha256)
      || !Array.isArray(input.excerpt.lines)
      || input.excerpt.lines.length !== 2
      || input.excerpt.lines.some(line => !Number.isInteger(line))) {
      errors.push('source.excerpt: requires sha256 (64-hex) and lines [number, number]')
      ok = false
    }
  }
  if (input.test !== undefined) {
    const test = input.test
    if (!isRecord(test)
      || typeof test.path !== 'string' || test.path.trim() === ''
      || !isObjectId(test.commit) || !isObjectId(test.blobSha)) {
      errors.push('source.test: requires path, 40-hex commit and blobSha')
      ok = false
    }
  }
  if (!ok) return undefined
  const source: ReplayTaskSource = {
    repo: input.repo as ReplayTaskRepo,
    commit: input.commit as string,
    path: input.path as string,
    blobSha: input.blobSha as string,
  }
  if (typeof input.parentCommit === 'string') source.parentCommit = input.parentCommit
  if (Array.isArray(input.paths)) source.paths = input.paths as string[]
  if (isRecord(input.excerpt)) {
    const lines = input.excerpt.lines as [number, number]
    source.excerpt = { sha256: input.excerpt.sha256 as string, lines }
  }
  if (isRecord(input.test)) {
    const test = input.test
    source.test = {
      path: test.path as string,
      commit: test.commit as string,
      blobSha: test.blobSha as string,
    }
  }
  return source
}

/**
 * Validation result with detailed errors.
 */
export interface ValidationResult<T> {
  valid: boolean
  value?: T
  errors: string[]
}

/**
 * Narrow an unknown value to a plain record.
 *
 * @param value - Value to test.
 * @returns Whether the value is a non-array object.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate the `dsh_instructions` surface.
 *
 * @param input - Raw surface value.
 * @param errors - Error collector.
 * @returns Typed surface, or `undefined` when absent.
 */
export function validateInstructions(input: unknown, errors: string[]): KSurfaces['dsh_instructions'] | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input)) {
    errors.push('surfaces.dsh_instructions: must be an object')
    return undefined
  }
  if (input.maxBytes !== undefined && (typeof input.maxBytes !== 'number' || !Number.isFinite(input.maxBytes) || input.maxBytes <= 0)) {
    errors.push('surfaces.dsh_instructions.maxBytes: must be a positive finite number')
  }
  if (input.appendText !== undefined && typeof input.appendText !== 'string') {
    errors.push('surfaces.dsh_instructions.appendText: must be string if present')
  }
  const surface: NonNullable<KSurfaces['dsh_instructions']> = {}
  if (typeof input.maxBytes === 'number') surface.maxBytes = input.maxBytes
  if (typeof input.appendText === 'string') surface.appendText = input.appendText
  return surface
}

/**
 * Validate the `dsh_system_prompt` surface.
 *
 * @param input - Raw surface value.
 * @param errors - Error collector.
 * @returns Typed surface, or `undefined` when absent.
 */
function validateSystemPrompt(input: unknown, errors: string[]): KSurfaces['dsh_system_prompt'] | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input)) {
    errors.push('surfaces.dsh_system_prompt: must be an object')
    return undefined
  }
  if (input.personaPrefix !== undefined && typeof input.personaPrefix !== 'string') {
    errors.push('surfaces.dsh_system_prompt.personaPrefix: must be string if present')
  }
  const surface: NonNullable<KSurfaces['dsh_system_prompt']> = {}
  if (typeof input.personaPrefix === 'string') surface.personaPrefix = input.personaPrefix
  return surface
}

/**
 * Validate the `dsh_guard` surface.
 *
 * @param input - Raw surface value.
 * @param errors - Error collector.
 * @returns Typed surface, or `undefined` when absent.
 */
function validateGuard(input: unknown, errors: string[]): KSurfaces['dsh_guard'] | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input)) {
    errors.push('surfaces.dsh_guard: must be an object')
    return undefined
  }
  const reminderValue: unknown = input.repeatToolReminder
  if (reminderValue !== undefined) {
    if (!isRecord(reminderValue)) {
      errors.push('surfaces.dsh_guard.repeatToolReminder: must be an object')
    } else {
      const reminder = reminderValue
      if (reminder.thresholds !== undefined) {
        if (!Array.isArray(reminder.thresholds) || reminder.thresholds.length === 0) {
          errors.push('surfaces.dsh_guard.repeatToolReminder.thresholds: must be a non-empty array')
        } else {
          const seen = new Set<number>()
          for (const threshold of reminder.thresholds) {
            if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 2) {
              errors.push('surfaces.dsh_guard.repeatToolReminder.thresholds: every threshold must be an integer >= 2')
              break
            }
            if (seen.has(threshold)) {
              errors.push('surfaces.dsh_guard.repeatToolReminder.thresholds: must not contain duplicates')
              break
            }
            seen.add(threshold)
          }
        }
      }
      if (reminder.argumentsPreviewChars !== undefined
        && (typeof reminder.argumentsPreviewChars !== 'number'
          || !Number.isInteger(reminder.argumentsPreviewChars)
          || reminder.argumentsPreviewChars < 1)) {
        errors.push('surfaces.dsh_guard.repeatToolReminder.argumentsPreviewChars: must be an integer >= 1')
      }
    }
  }
  if (input.defaultToolTimeoutMs !== undefined
    && (typeof input.defaultToolTimeoutMs !== 'number' || !Number.isFinite(input.defaultToolTimeoutMs) || input.defaultToolTimeoutMs <= 0)) {
    errors.push('surfaces.dsh_guard.defaultToolTimeoutMs: must be a positive finite number')
  }
  const surface: NonNullable<KSurfaces['dsh_guard']> = {}
  if (isRecord(input.repeatToolReminder)) {
    const reminder = input.repeatToolReminder
    surface.repeatToolReminder = {}
    if (Array.isArray(reminder.thresholds)) {
      const thresholds: number[] = []
      for (const threshold of reminder.thresholds) {
        if (typeof threshold === 'number') thresholds.push(threshold)
      }
      surface.repeatToolReminder.thresholds = thresholds
    }
    if (typeof reminder.argumentsPreviewChars === 'number') {
      surface.repeatToolReminder.argumentsPreviewChars = reminder.argumentsPreviewChars
    }
  }
  if (typeof input.defaultToolTimeoutMs === 'number') {
    surface.defaultToolTimeoutMs = input.defaultToolTimeoutMs
  }
  return surface
}

/**
 * Validate the `dsh_compaction` surface.
 *
 * @param input - Raw surface value.
 * @param errors - Error collector.
 * @returns Typed surface, or `undefined` when absent.
 */
function validateCompaction(input: unknown, errors: string[]): KSurfaces['dsh_compaction'] | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input)) {
    errors.push('surfaces.dsh_compaction: must be an object')
    return undefined
  }
  if (input.toolResultPruner !== undefined) {
    if (!isRecord(input.toolResultPruner)) {
      errors.push('surfaces.dsh_compaction.toolResultPruner: must be an object')
    } else {
      const pruner = input.toolResultPruner
      for (const key of ['thresholdChars', 'headChars', 'tailChars'] as const) {
        const value: unknown = pruner[key]
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
          errors.push(`surfaces.dsh_compaction.toolResultPruner.${key}: must be a positive finite number`)
        }
      }
    }
  }
  if (input.imageOffloadEnabled !== undefined && typeof input.imageOffloadEnabled !== 'boolean') {
    errors.push('surfaces.dsh_compaction.imageOffloadEnabled: must be boolean if present')
  }
  const surface: NonNullable<KSurfaces['dsh_compaction']> = {}
  if (isRecord(input.toolResultPruner)) {
    const pruner = input.toolResultPruner
    surface.toolResultPruner = {}
    for (const key of ['thresholdChars', 'headChars', 'tailChars'] as const) {
      if (typeof pruner[key] === 'number') surface.toolResultPruner[key] = pruner[key]
    }
  }
  if (typeof input.imageOffloadEnabled === 'boolean') surface.imageOffloadEnabled = input.imageOffloadEnabled
  return surface
}

/**
 * Validate the `dsh_tools_mode` surface.
 *
 * @param input - Raw surface value.
 * @param errors - Error collector.
 * @returns Typed surface, or `undefined` when absent.
 */
function validateToolsMode(input: unknown, errors: string[]): KSurfaces['dsh_tools_mode'] | undefined {
  if (input === undefined) return undefined
  if (!isRecord(input)) {
    errors.push('surfaces.dsh_tools_mode: must be an object')
    return undefined
  }
  if (input.executor !== undefined && input.executor !== 'native' && input.executor !== 'ptc') {
    errors.push('surfaces.dsh_tools_mode.executor: must be "native" or "ptc"')
  }
  if (input.maxParallelSubCalls !== undefined
    && (typeof input.maxParallelSubCalls !== 'number'
      || !Number.isInteger(input.maxParallelSubCalls)
      || input.maxParallelSubCalls < 1)) {
    errors.push('surfaces.dsh_tools_mode.maxParallelSubCalls: must be an integer >= 1')
  }
  const surface: NonNullable<KSurfaces['dsh_tools_mode']> = {}
  if (input.executor === 'native' || input.executor === 'ptc') surface.executor = input.executor
  if (typeof input.maxParallelSubCalls === 'number') surface.maxParallelSubCalls = input.maxParallelSubCalls
  return surface
}

/**
 * Validate one `skill` surface entry.
 *
 * @param input - Raw entry value.
 * @param index - Entry index for error paths.
 * @param errors - Error collector.
 * @returns Typed entry, or `undefined` when invalid.
 */
function validateSkillEntry(input: unknown, index: number, errors: string[]): SkillSurfaceEntry | undefined {
  if (!isRecord(input)) {
    errors.push(`surfaces.skill[${index}]: must be an object`)
    return undefined
  }
  let ok = true
  if (typeof input.name !== 'string' || input.name.trim() === '') {
    errors.push(`surfaces.skill[${index}].name: required non-empty string`)
    ok = false
  }
  if (typeof input.path !== 'string' || input.path.trim() === '') {
    errors.push(`surfaces.skill[${index}].path: required non-empty string`)
    ok = false
  }
  if (input.priority !== undefined && (typeof input.priority !== 'number' || !Number.isFinite(input.priority))) {
    errors.push(`surfaces.skill[${index}].priority: must be a number if present`)
    ok = false
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    errors.push(`surfaces.skill[${index}].enabled: must be boolean if present`)
    ok = false
  }
  if (!ok || typeof input.name !== 'string' || typeof input.path !== 'string') return undefined
  const entry: SkillSurfaceEntry = { name: input.name, path: input.path }
  if (typeof input.priority === 'number') entry.priority = input.priority
  if (typeof input.enabled === 'boolean') entry.enabled = input.enabled
  return entry
}

/**
 * Validate the `skill` surface.
 *
 * @param input - Raw surface value.
 * @param errors - Error collector.
 * @returns Typed entries, or `undefined` when absent.
 */
function validateSkill(input: unknown, errors: string[]): SkillSurfaceEntry[] | undefined {
  if (input === undefined) return undefined
  if (!Array.isArray(input)) {
    errors.push('surfaces.skill: must be an array')
    return undefined
  }
  const entries: SkillSurfaceEntry[] = []
  input.forEach((entry: unknown, i: number) => {
    const valid = validateSkillEntry(entry, i, errors)
    if (valid !== undefined) entries.push(valid)
  })
  return entries
}

/**
 * Validate a SurfaceSpec.
 *
 * @param input - Unknown input to validate (typically parsed JSON).
 * @returns ValidationResult with typed value if valid, or error messages.
 */
/**
 * Validate one model entry of a custom `llm-pi-ai` route profile.
 *
 * @param input - Raw model entry.
 * @param index - Position inside `model.models`.
 * @param errors - Error collector.
 * @returns Typed entry, or `undefined` when invalid or absent.
 */
function validatePiAiModelEntry(input: unknown, index: number, errors: string[]): PiAiModelPin | undefined {
  const prefix = `model.models[${index}]`
  if (!isRecord(input)) {
    errors.push(`${prefix}: must be an object`)
    return undefined
  }
  let ok = true
  if (typeof input.id !== 'string' || input.id.trim() === '') {
    errors.push(`${prefix}.id: required non-empty string`)
    ok = false
  }
  const entry: PiAiModelPin = { id: typeof input.id === 'string' ? input.id : '' }
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') {
      errors.push(`${prefix}.name: must be a string if present`)
      ok = false
    } else {
      entry.name = input.name
    }
  }
  if (input.input !== undefined) {
    if (!Array.isArray(input.input) || input.input.some(item => typeof item !== 'string' || item === '')) {
      errors.push(`${prefix}.input: must be an array of non-empty strings`)
      ok = false
    } else {
      entry.input = input.input as string[]
    }
  }
  for (const key of ['contextWindow', 'maxTokens'] as const) {
    const value: unknown = input[key]
    if (value !== undefined) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        errors.push(`${prefix}.${key}: must be a positive integer if present`)
        ok = false
      } else {
        entry[key] = value
      }
    }
  }
  if (input.reasoningEfforts !== undefined) {
    const efforts: unknown = input.reasoningEfforts
    if (efforts === false) {
      entry.reasoningEfforts = false
    } else if (!isRecord(efforts)) {
      errors.push(`${prefix}.reasoningEfforts: must be false or an object if present`)
      ok = false
    } else {
      const mapped: Record<string, string | null> = {}
      for (const [level, wire] of Object.entries(efforts)) {
        if (wire !== null && typeof wire !== 'string') {
          errors.push(`${prefix}.reasoningEfforts.${level}: must be a string or null`)
          ok = false
        } else {
          mapped[level] = wire
        }
      }
      entry.reasoningEfforts = mapped
    }
  }
  return ok ? entry : undefined
}

/**
 * Validate the optional `model` pin, including custom provider-route fields.
 *
 * @param input - Raw `model` value.
 * @param errors - Error collector.
 * @returns Typed pin, or `undefined` when absent or invalid.
 */
function validateModelPin(input: unknown, errors: string[]): ModelPin | undefined {
  if (!isRecord(input)) {
    errors.push('model: must be an object if present')
    return undefined
  }
  let ok = true
  const pin: ModelPin = {}
  for (const key of ['provider', 'model', 'reasoningEffort', 'api', 'baseURL', 'apiKeyEnv', 'displayName', 'envFile'] as const) {
    const value: unknown = input[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.trim() === '') {
      errors.push(`model.${key}: must be a non-empty string if present`)
      ok = false
    } else {
      pin[key] = value
    }
  }
  if (input.model_quality !== undefined) {
    const quality: unknown = input.model_quality
    if (typeof quality !== 'number' || !Number.isFinite(quality) || quality < 0 || quality > 100) {
      errors.push('model.model_quality: must be a finite number in [0, 100] if present')
      ok = false
    } else {
      pin.model_quality = quality
    }
  }
  if (input.models !== undefined) {
    if (!Array.isArray(input.models)) {
      errors.push('model.models: must be an array if present')
      ok = false
    } else {
      const models: PiAiModelPin[] = []
      input.models.forEach((entry, index) => {
        const validated = validatePiAiModelEntry(entry, index, errors)
        if (validated === undefined) ok = false
        else models.push(validated)
      })
      pin.models = models
    }
  }
  if (pin.provider === undefined
    && (pin.api !== undefined || pin.baseURL !== undefined || pin.apiKeyEnv !== undefined
      || pin.displayName !== undefined || pin.models !== undefined || pin.envFile !== undefined)) {
    errors.push('model.provider: required when model route fields are present')
    ok = false
  }
  return ok ? pin : undefined
}

/**
 * Validate a SurfaceSpec.
 *
 * @param input - Unknown input to validate.
 * @returns ValidationResult with typed value if valid, or error messages.
 */
export function validateSurfaceSpec(input: unknown): ValidationResult<SurfaceSpec> {
  const errors: string[] = []

  if (!isRecord(input)) {
    return { valid: false, errors: ['Input must be an object'] }
  }

  const spec = input

  // Required top-level fields
  if (typeof spec.name !== 'string' || spec.name.trim() === '') {
    errors.push('name: required non-empty string')
  }

  if (typeof spec.version !== 'string' || spec.version.trim() === '') {
    errors.push('version: required non-empty string')
  }

  // K surfaces
  let surfaces: KSurfaces | undefined
  if (!isRecord(spec.surfaces)) {
    errors.push('surfaces: required object with at least one of ' + K_SURFACE_NAMES.join(', '))
  } else {
    const raw = spec.surfaces
    const unknownKeys = Object.keys(raw).filter(key => !(K_SURFACE_NAMES as readonly string[]).includes(key))
    for (const key of unknownKeys) {
      errors.push(`surfaces.${key}: unknown surface (expected one of ${K_SURFACE_NAMES.join(', ')})`)
    }
    const built: KSurfaces = {}
    const instructions = validateInstructions(raw.dsh_instructions, errors)
    if (instructions !== undefined) built.dsh_instructions = instructions
    const systemPrompt = validateSystemPrompt(raw.dsh_system_prompt, errors)
    if (systemPrompt !== undefined) built.dsh_system_prompt = systemPrompt
    const guard = validateGuard(raw.dsh_guard, errors)
    if (guard !== undefined) built.dsh_guard = guard
    const compaction = validateCompaction(raw.dsh_compaction, errors)
    if (compaction !== undefined) built.dsh_compaction = compaction
    const toolsMode = validateToolsMode(raw.dsh_tools_mode, errors)
    if (toolsMode !== undefined) built.dsh_tools_mode = toolsMode
    const skill = validateSkill(raw.skill, errors)
    if (skill !== undefined) built.skill = skill
    if (Object.keys(built).length === 0 && unknownKeys.length === 0) {
      errors.push('surfaces: at least one of ' + K_SURFACE_NAMES.join(', ') + ' must be present')
    }
    surfaces = built
  }

  // Optional model pin
  let model: ModelPin | undefined
  if (spec.model !== undefined) {
    model = validateModelPin(spec.model, errors)
  }

  // Limits config
  let limits: SurfaceSpec['limits'] | undefined
  if (!isRecord(spec.limits)) {
    errors.push('limits: required object')
  } else {
    const built: SurfaceSpec['limits'] = {}
    for (const key of ['maxTokens', 'maxSteps', 'maxDurationMs', 'maxCompactions'] as const) {
      const value: unknown = spec.limits[key]
      if (value !== undefined) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
          errors.push(`limits.${key}: must be a positive finite number if present`)
        } else {
          built[key] = value
        }
      }
    }
    limits = built
  }

  if (spec.metadata !== undefined && !isRecord(spec.metadata)) {
    errors.push('metadata: must be an object if present')
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  if (typeof spec.name !== 'string' || typeof spec.version !== 'string' || surfaces === undefined || limits === undefined) {
    return { valid: false, errors: ['Input must be an object'] }
  }

  const typedSpec: SurfaceSpec = {
    name: spec.name,
    version: spec.version,
    surfaces,
    limits,
  }
  if (model !== undefined) {
    typedSpec.model = model
  }
  if (isRecord(spec.metadata)) {
    typedSpec.metadata = spec.metadata
  }

  return { valid: true, value: typedSpec, errors: [] }
}

/**
 * Validate a ReplayTask.
 *
 * @param input - Unknown input to validate.
 * @returns ValidationResult with typed value if valid, or error messages.
 */
export function validateReplayTask(input: unknown): ValidationResult<ReplayTask> {
  const errors: string[] = []

  if (!input || typeof input !== 'object') {
    return { valid: false, errors: ['Input must be an object'] }
  }

  const task = input as Record<string, unknown>

  // Required fields
  if (typeof task.id !== 'string' || task.id.trim() === '') {
    errors.push('id: required non-empty string')
  }

  if (typeof task.name !== 'string' || task.name.trim() === '') {
    errors.push('name: required non-empty string')
  }

  if (typeof task.prompt !== 'string' || task.prompt.trim() === '') {
    errors.push('prompt: required non-empty string')
  }

  // Setup config
  if (!task.setup || typeof task.setup !== 'object') {
    errors.push('setup: required object')
  }

  // Grader config
  if (!task.grader || typeof task.grader !== 'object') {
    errors.push('grader: required object')
  } else {
    const grader = task.grader as Record<string, unknown>
    if (grader.type !== 'command') {
      errors.push('grader.type: must be "command"')
    }
    if (typeof grader.command !== 'string' || grader.command.trim() === '') {
      errors.push('grader.command: required non-empty string')
    }
    if (grader.expectExitCode !== undefined
      && (typeof grader.expectExitCode !== 'number' || !Number.isInteger(grader.expectExitCode))) {
      errors.push('grader.expectExitCode: must be an integer if present')
    }
    if (grader.expectOutput !== undefined && typeof grader.expectOutput !== 'string') {
      errors.push('grader.expectOutput: must be string if present')
    }
    if (grader.timeoutMs !== undefined
      && (typeof grader.timeoutMs !== 'number' || !Number.isFinite(grader.timeoutMs) || grader.timeoutMs <= 0)) {
      errors.push('grader.timeoutMs: must be a positive finite number if present')
    }
  }

  // Metrics array
  if (!Array.isArray(task.metrics)) {
    errors.push('metrics: required array of strings')
  } else if (task.metrics.some(metric => typeof metric !== 'string')) {
    errors.push('metrics: every entry must be a string')
  }

  let kind: ReplayTaskKind | undefined
  if (task.kind !== undefined) {
    if (!REPLAY_KINDS.includes(task.kind as ReplayTaskKind)) {
      errors.push(`kind: must be one of ${REPLAY_KINDS.join(', ')}`)
    } else {
      kind = task.kind as ReplayTaskKind
    }
  }
  let complexityTier: string | undefined
  if (task.complexity_tier !== undefined) {
    const tier: unknown = task.complexity_tier
    if (typeof tier !== 'string' || !MMX_COMPLEXITY_TIERS.includes(tier)) {
      errors.push(`complexity_tier: must be one of ${MMX_COMPLEXITY_TIERS.join(', ')} if present`)
    } else {
      complexityTier = tier
    }
  }
  const source = validateTaskSource(task.source, errors)

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  const value: ReplayTask = {
    id: task.id as string,
    name: task.name as string,
    prompt: task.prompt as string,
    setup: task.setup as ReplayTask['setup'],
    grader: task.grader as ReplayTask['grader'],
    metrics: task.metrics as string[],
  }
  if (kind !== undefined) value.kind = kind
  if (complexityTier !== undefined) value.complexity_tier = complexityTier
  if (source !== undefined) value.source = source
  return { valid: true, value, errors: [] }
}

/**
 * Validate a BenchmarkSuite.
 *
 * Accepts held-out tasks under the on-disk `held_out` key and exposes them
 * as `heldOut`. Task ids must be unique across both sets.
 *
 * @param input - Unknown input to validate.
 * @returns ValidationResult with typed value if valid, or error messages.
 */
export function validateBenchmarkSuite(input: unknown): ValidationResult<BenchmarkSuite> {
  const errors: string[] = []

  if (!input || typeof input !== 'object') {
    return { valid: false, errors: ['Input must be an object'] }
  }

  const suite = input as Record<string, unknown>

  if (typeof suite.name !== 'string' || suite.name.trim() === '') {
    errors.push('name: required non-empty string')
  }

  const tasks: ReplayTask[] = []
  if (!Array.isArray(suite.tasks)) {
    errors.push('tasks: required array')
  } else {
    suite.tasks.forEach((task: unknown, i: number) => {
      const result = validateReplayTask(task)
      if (!result.valid) {
        errors.push(`tasks[${i}]: ${result.errors.join(', ')}`)
      } else if (result.value) {
        tasks.push(result.value)
      }
    })
  }

  const heldOut: ReplayTask[] = []
  const rawHeldOut = suite.held_out ?? suite.heldOut
  if (rawHeldOut !== undefined) {
    if (!Array.isArray(rawHeldOut)) {
      errors.push('held_out: must be an array if present')
    } else {
      rawHeldOut.forEach((task: unknown, i: number) => {
        const result = validateReplayTask(task)
        if (!result.valid) {
          errors.push(`held_out[${i}]: ${result.errors.join(', ')}`)
        } else if (result.value) {
          heldOut.push(result.value)
        }
      })
    }
  }

  const seen = new Set<string>()
  for (const task of [...tasks, ...heldOut]) {
    if (seen.has(task.id)) {
      errors.push(`duplicate task id: ${task.id} (tasks and held_out must be disjoint)`)
    }
    seen.add(task.id)
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  const value: BenchmarkSuite = {
    name: suite.name as string,
    tasks,
    heldOut,
  }
  if (typeof suite.runsPerTask === 'number') {
    value.runsPerTask = suite.runsPerTask
  }
  if (suite.aggregation !== undefined && typeof suite.aggregation === 'object' && suite.aggregation !== null) {
    value.aggregation = suite.aggregation as Record<string, unknown>
  }

  return { valid: true, value, errors: [] }
}

/**
 * Parse and validate a SurfaceSpec from JSON string.
 *
 * @param json - JSON string to parse.
 * @returns ValidationResult.
 */
export function parseSurfaceSpec(json: string): ValidationResult<SurfaceSpec> {
  try {
    const input: unknown = JSON.parse(json)
    return validateSurfaceSpec(input)
  } catch (err) {
    return { valid: false, errors: [`JSON parse error: ${String(err)}`] }
  }
}

/**
 * Parse and validate a BenchmarkSuite from JSON string.
 *
 * @param json - JSON string to parse.
 * @returns ValidationResult.
 */
export function parseBenchmarkSuite(json: string): ValidationResult<BenchmarkSuite> {
  try {
    const input: unknown = JSON.parse(json)
    return validateBenchmarkSuite(input)
  } catch (err) {
    return { valid: false, errors: [`JSON parse error: ${String(err)}`] }
  }
}
