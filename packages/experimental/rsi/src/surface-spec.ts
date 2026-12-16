/**
 * SurfaceSpec schema validation.
 *
 * Validates declarative agent configuration specs before evaluation.
 * Uses a lightweight schema validator with clear error messages.
 */

import type { SurfaceSpec, ReplayTask, BenchmarkSuite, SkillConfig, PromptConfig } from './types.js'

/**
 * Validation result with detailed errors.
 */
export interface ValidationResult<T> {
  valid: boolean
  value?: T
  errors: string[]
}

/**
 * Validate a SurfaceSpec.
 *
 * @param input - Unknown input to validate (typically parsed JSON).
 * @returns ValidationResult with typed value if valid, or error messages.
 */
export function validateSurfaceSpec(input: unknown): ValidationResult<SurfaceSpec> {
  const errors: string[] = []

  if (!input || typeof input !== 'object') {
    return { valid: false, errors: ['Input must be an object'] }
  }

  const spec = input as Record<string, unknown>

  // Required top-level fields
  if (typeof spec.name !== 'string' || spec.name.trim() === '') {
    errors.push('name: required non-empty string')
  }

  if (typeof spec.version !== 'string' || spec.version.trim() === '') {
    errors.push('version: required non-empty string')
  }

  // Prompt config
  if (!spec.prompt || typeof spec.prompt !== 'object') {
    errors.push('prompt: required object')
  } else {
    const prompt = spec.prompt as Record<string, unknown>
    if (typeof prompt.system !== 'string' || prompt.system.trim() === '') {
      errors.push('prompt.system: required non-empty string')
    }
    if (prompt.context !== undefined && typeof prompt.context !== 'string') {
      errors.push('prompt.context: must be string if present')
    }
  }

  // Skills array
  if (!Array.isArray(spec.skills)) {
    errors.push('skills: required array')
  } else {
    spec.skills.forEach((skill: unknown, i: number) => {
      if (!skill || typeof skill !== 'object') {
        errors.push(`skills[${i}]: must be an object`)
        return
      }
      const s = skill as Record<string, unknown>
      if (typeof s.name !== 'string' || s.name.trim() === '') {
        errors.push(`skills[${i}].name: required non-empty string`)
      }
      if (typeof s.path !== 'string' || s.path.trim() === '') {
        errors.push(`skills[${i}].path: required non-empty string`)
      }
    })
  }

  // Tools config
  if (!spec.tools || typeof spec.tools !== 'object') {
    errors.push('tools: required object')
  }

  // Limits config
  if (!spec.limits || typeof spec.limits !== 'object') {
    errors.push('limits: required object')
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  // Construct the typed SurfaceSpec from validated fields
  const promptConfig = spec.prompt as Record<string, unknown>
  const skillsArray = Array.isArray(spec.skills) ? spec.skills : []

  // Build skills config with proper typing for optional properties
  const skillsConfig: SkillConfig[] = []
  for (const skill of skillsArray) {
    const s = skill as Record<string, unknown>
    const skillConfig: SkillConfig = {
      name: s.name as string,
      path: s.path as string,
    }
    if (typeof s.priority === 'number') {
      ;(skillConfig as { priority?: number }).priority = s.priority
    }
    if (typeof s.enabled === 'boolean') {
      ;(skillConfig as { enabled?: boolean }).enabled = s.enabled
    }
    skillsConfig.push(skillConfig)
  }

  // Build prompt config with proper typing for optional properties
  const promptTyped: PromptConfig = {
    system: promptConfig.system as string,
  }
  if (typeof promptConfig.context === 'string') {
    ;(promptTyped as { context?: string }).context = promptConfig.context
  }
  if (typeof promptConfig.variables === 'object') {
    ;(promptTyped as { variables?: Record<string, string> }).variables = promptConfig.variables as Record<string, string>
  }

  const typedSpec: SurfaceSpec = {
    name: spec.name as string,
    version: spec.version as string,
    prompt: promptTyped,
    skills: skillsConfig,
    tools: spec.tools as SurfaceSpec['tools'],
    limits: spec.limits as SurfaceSpec['limits'],
  }

  if (typeof spec.metadata === 'object') {
    typedSpec.metadata = spec.metadata as Record<string, unknown>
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
  }

  // Metrics array
  if (!Array.isArray(task.metrics)) {
    errors.push('metrics: required array of strings')
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  return { valid: true, value: task as unknown as ReplayTask, errors: [] }
}

/**
 * Validate a BenchmarkSuite.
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

  if (!Array.isArray(suite.tasks)) {
    errors.push('tasks: required array')
  } else {
    suite.tasks.forEach((task: unknown, i: number) => {
      const result = validateReplayTask(task)
      if (!result.valid) {
        errors.push(`tasks[${i}]: ${result.errors.join(', ')}`)
      }
    })
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  return { valid: true, value: suite as unknown as BenchmarkSuite, errors: [] }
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
