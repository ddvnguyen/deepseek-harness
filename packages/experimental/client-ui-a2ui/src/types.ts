/**
 * A2UI v1.0 wire envelope and trusted-catalog gate (M-884).
 *
 * Agents author declarative A2UI JSON in a closed ```a2ui fence or through the
 * `a2ui_render` tool. Every payload is checked here before it reaches the
 * `@a2ui/web_core` MessageProcessor: malformed envelopes, unknown protocol
 * versions, untrusted catalog ids and uncatalogued component names are
 * rejected, never executed. The renderer additionally runs the processor with
 * STRICT_VALIDATION as a second enforcement layer.
 */

/** Protocol version this renderer accepts. */
export const A2UI_PROTOCOL_VERSION = '1.0' as const

/** Trusted catalog id, shared with the Multica read-only surface contract. */
export const TRUSTED_A2UI_CATALOG_ID = 'https://multica.ai/catalogs/a2ui/v1.json'

/**
 * Component names the trusted catalog implements. Anything else is rejected
 * before render. Read-only components mirror Slice 2 (M-883); interactive
 * controls are this slice's addition.
 */
export const TRUSTED_A2UI_COMPONENTS = [
  'Column',
  'Row',
  'Card',
  'Text',
  'Badge',
  'Metric',
  'DataTable',
  'DiffSummary',
  'Tabs',
  'Divider',
  'AcEvidenceReport',
  'Button',
  'TextField',
  'Select',
  'Checkbox',
  'Form',
] as const

/** One catalogued component name. */
export type TrustedA2uiComponentName = (typeof TRUSTED_A2UI_COMPONENTS)[number]

const trustedComponentSet: ReadonlySet<string> = new Set(TRUSTED_A2UI_COMPONENTS)

/**
 * Whether a component name is implemented by the trusted catalog.
 * @param name - wire `component` string.
 * @returns true for a catalogued component.
 */
export function isTrustedA2uiComponent(name: string): boolean {
  return trustedComponentSet.has(name)
}

const MESSAGE_TYPE_KEYS = ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface'] as const
const messageTypeSet: ReadonlySet<string> = new Set(MESSAGE_TYPE_KEYS)

/** Machine-checked rejection reason; `message` is safe to show in a fallback note. */
export interface A2uiEnvelopeDiagnosis {
  readonly code:
    | 'not-json'
    | 'not-object'
    | 'empty-messages'
    | 'unknown-message-type'
    | 'untrusted-component'
    | 'untrusted-catalog'
    | 'unsupported-version'
  readonly message: string
}

/** Validated envelope ready for the MessageProcessor. */
export interface ValidatedA2uiPayload {
  readonly version: typeof A2UI_PROTOCOL_VERSION
  readonly catalogId: string
  readonly messages: Record<string, unknown>[]
}

/**
 * Accept the shapes agents plausibly author: `{version, messages}`, `{messages}`,
 * `{message}`, a bare message array, or a single message object.
 * @param parsed - parsed JSON value.
 * @returns normalized message list, or a readable expectation error.
 */
export function normalizeA2uiMessages(
  parsed: unknown,
): { messages: Record<string, unknown>[] } | { error: string } {
  if (Array.isArray(parsed)) return { messages: parsed as Record<string, unknown>[] }
  if (typeof parsed !== 'object' || parsed === null) {
    return { error: 'expected a JSON object or array of A2UI messages' }
  }
  const record = parsed as Record<string, unknown>
  if (Array.isArray(record.messages)) {
    return { messages: record.messages as Record<string, unknown>[] }
  }
  if (typeof record.message === 'object' && record.message !== null && !Array.isArray(record.message)) {
    return { messages: [record.message as Record<string, unknown>] }
  }
  const keys = Object.keys(record)
  if (keys.length > 0 && keys.every(key => messageTypeSet.has(key))) {
    return { messages: [record] }
  }
  return {
    error: 'expected { messages: [...] }, { message: {...} }, a message array, or a single message object',
  }
}

function fail(code: A2uiEnvelopeDiagnosis['code'], message: string): { ok: false; diagnosis: A2uiEnvelopeDiagnosis } {
  return { ok: false, diagnosis: { code, message } }
}

function checkVersion(container: Record<string, unknown>, messages: Record<string, unknown>[]): A2uiEnvelopeDiagnosis | undefined {
  if (container.version !== undefined && container.version !== A2UI_PROTOCOL_VERSION) {
    return {
      code: 'unsupported-version',
      message: `unsupported a2ui protocol version ${JSON.stringify(container.version)}; expected "${A2UI_PROTOCOL_VERSION}"`,
    }
  }
  for (const message of messages) {
    const record = message
    if (record.version !== undefined && record.version !== A2UI_PROTOCOL_VERSION) {
      return {
        code: 'unsupported-version',
        message: `unsupported a2ui protocol version ${JSON.stringify(record.version)}; expected "${A2UI_PROTOCOL_VERSION}"`,
      }
    }
  }
  return undefined
}

/**
 * Validate a normalized message list against the trusted envelope: known
 * message types, trusted catalog id, version 1.0, and catalogued components
 * only. Returns a normalized payload with every message stamped `version: "1.0"`
 * and every createSurface stamped with the trusted catalog id.
 * @param messages - candidate message list.
 * @param containerVersion - version field from the surrounding envelope, if any.
 * @param containerCatalogId - catalog id from the surrounding envelope, if any.
 * @returns validated payload or machine-readable diagnosis.
 */
export function validateA2uiMessages(
  messages: unknown,
  containerVersion?: unknown,
  containerCatalogId?: unknown,
): { ok: true; payload: ValidatedA2uiPayload } | { ok: false; diagnosis: A2uiEnvelopeDiagnosis } {
  if (!Array.isArray(messages)) return fail('not-object', 'a2ui messages must be an array')
  if (messages.length === 0) return fail('empty-messages', 'a2ui payload contains no messages')
  if (containerCatalogId !== undefined && containerCatalogId !== TRUSTED_A2UI_CATALOG_ID) {
    return fail('untrusted-catalog', `untrusted a2ui catalog id ${JSON.stringify(containerCatalogId)}`)
  }
  const normalized: Record<string, unknown>[] = []
  for (const raw of messages) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return fail('not-object', 'each a2ui message must be a JSON object')
    }
    const message = raw as Record<string, unknown>
    const keys = Object.keys(message).filter(key => messageTypeSet.has(key))
    if (keys.length === 0) {
      return fail('unknown-message-type', `unknown message type; expected one of ${MESSAGE_TYPE_KEYS.join(', ')}`)
    }
    for (const key of keys) {
      const body = message[key] as Record<string, unknown> | null | undefined
      if (key === 'createSurface') {
        const catalogId = body?.catalogId
        if (catalogId !== undefined && catalogId !== TRUSTED_A2UI_CATALOG_ID) {
          return fail('untrusted-catalog', `untrusted a2ui catalog id ${JSON.stringify(catalogId)}`)
        }
        continue
      }
      if (key !== 'updateComponents') continue
      const components = body?.components
      if (!Array.isArray(components)) continue
      for (const component of components) {
        if (typeof component !== 'object' || component === null) continue
        const name = (component as { component?: unknown }).component
        if (typeof name !== 'string' || !isTrustedA2uiComponent(name)) {
          return fail('untrusted-component', typeof name === 'string'
            ? `component ${JSON.stringify(name)} is not in the trusted a2ui catalog`
            : `component must be a string in the trusted a2ui catalog; received ${JSON.stringify(name)}`)
        }
        const data = (component as { data?: unknown }).data
        if (typeof data === 'object' && data !== null && 'component' in data) {
          const nested = (data as { component?: unknown }).component
          if (typeof nested !== 'string' || !isTrustedA2uiComponent(nested)) {
            return fail('untrusted-component', typeof nested === 'string'
              ? `component ${JSON.stringify(nested)} is not in the trusted a2ui catalog`
              : `component must be a string in the trusted a2ui catalog; received ${JSON.stringify(nested)}`)
          }
        }
      }
    }
    normalized.push(message)
  }
  const versionError = checkVersion({ version: containerVersion }, normalized)
  if (versionError !== undefined) return { ok: false, diagnosis: versionError }
  // Stamp the trusted version and catalog id so the processor never falls back to defaults.
  // Index explicit createSurface messages first: when updateComponents precedes its
  // surface's own createSurface, hoist that message ahead of the update instead of
  // synthesizing a second createSurface for the same id.
  const explicitCreates = new Map<string, Record<string, unknown>>()
  for (const message of normalized) {
    const create = message.createSurface
    if (typeof create !== 'object' || create === null) continue
    const surfaceId = (create as { surfaceId?: unknown }).surfaceId
    if (typeof surfaceId !== 'string' || explicitCreates.has(surfaceId)) continue
    explicitCreates.set(surfaceId, {
      ...(create as Record<string, unknown>),
      catalogId: TRUSTED_A2UI_CATALOG_ID,
    })
  }
  const created = new Set<string>()
  const stamped: Record<string, unknown>[] = []
  for (const message of normalized) {
    const next: Record<string, unknown> = { ...message, version: A2UI_PROTOCOL_VERSION }
    const create = next.createSurface
    if (typeof create === 'object' && create !== null) {
      const surfaceId = (create as { surfaceId?: unknown }).surfaceId
      if (typeof surfaceId === 'string') {
        // A hoisted createSurface was already emitted at its update's position.
        if (created.has(surfaceId)) continue
        created.add(surfaceId)
      }
      next.createSurface = { ...(create as Record<string, unknown>), catalogId: TRUSTED_A2UI_CATALOG_ID }
      stamped.push(next)
      continue
    }
    const update = next.updateComponents
    if (typeof update === 'object' && update !== null) {
      const surfaceId = (update as { surfaceId?: unknown }).surfaceId
      if (typeof surfaceId === 'string' && !created.has(surfaceId)) {
        created.add(surfaceId)
        const declared = explicitCreates.get(surfaceId)
        stamped.push({
          version: A2UI_PROTOCOL_VERSION,
          createSurface: declared ?? { surfaceId, catalogId: TRUSTED_A2UI_CATALOG_ID },
        })
      }
    }
    stamped.push(next)
  }
  return {
    ok: true,
    payload: { version: A2UI_PROTOCOL_VERSION, catalogId: TRUSTED_A2UI_CATALOG_ID, messages: stamped },
  }
}

/**
 * Parse and validate one JSON fence or tool payload.
 * @param body - raw JSON text (or parsed value via {@link validateA2uiValue}).
 * @returns validated payload or diagnosis.
 */
export function validateA2uiPayload(
  body: string,
): { ok: true; payload: ValidatedA2uiPayload } | { ok: false; diagnosis: A2uiEnvelopeDiagnosis } {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return fail('not-json', 'a2ui block is not valid JSON')
  }
  return validateA2uiValue(parsed)
}

/**
 * Validate an already parsed JSON value.
 * @param parsed - parsed envelope value.
 * @returns validated payload or diagnosis.
 */
export function validateA2uiValue(
  parsed: unknown,
): { ok: true; payload: ValidatedA2uiPayload } | { ok: false; diagnosis: A2uiEnvelopeDiagnosis } {
  if (typeof parsed !== 'object' || parsed === null) {
    return fail('not-object', 'a2ui block must be a JSON object or array of messages')
  }
  const normalized = normalizeA2uiMessages(parsed)
  if ('error' in normalized) return fail('not-object', normalized.error)
  const container = Array.isArray(parsed) ? {} : parsed as Record<string, unknown>
  return validateA2uiMessages(normalized.messages, container.version, container.catalogId)
}

/** One structured user action sent from an A2UI surface to the Session. */
export interface A2uiUserAction {
  readonly name: string
  readonly surfaceId: string
  readonly sourceComponentId: string
  readonly timestamp: string
  readonly context: Record<string, unknown>
  readonly userMessage?: string
}

const ACTION_MARKER = 'a2ui:userAction'

/**
 * Render one userAction as the Session prompt text: a short machine-readable
 * marker followed by the canonical JSON payload. Keeping the structured data
 * in the text makes the steer durable in the session log with no new wire
 * field, and the model can parse it directly.
 * @param action - dispatched A2UI action.
 * @returns prompt text for Session steering or queueing.
 */
export function formatA2uiUserAction(action: A2uiUserAction): string {
  return `${ACTION_MARKER} ${JSON.stringify(action)}`
}
