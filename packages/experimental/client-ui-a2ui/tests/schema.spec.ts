import { describe, expect, it } from 'vitest'
import {
  A2UI_PROTOCOL_VERSION,
  TRUSTED_A2UI_CATALOG_ID,
  formatA2uiUserAction,
  normalizeA2uiMessages,
  validateA2uiMessages,
  validateA2uiPayload,
  validateA2uiValue,
} from '../src/schema.ts'

const surface = {
  messages: [
    { createSurface: { surfaceId: 'demo' } },
    {
      updateComponents: {
        surfaceId: 'demo',
        components: [{ id: 'root', component: 'Text', text: 'Hello' }],
      },
    },
  ],
}

describe('validateA2uiMessages', () => {
  it('stamps the trusted version and catalog id', () => {
    const result = validateA2uiMessages(surface.messages)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.payload.version).toBe(A2UI_PROTOCOL_VERSION)
    expect(result.payload.catalogId).toBe(TRUSTED_A2UI_CATALOG_ID)
    expect((result.payload.messages[0] as { version: string }).version).toBe('1.0')
    expect((result.payload.messages[0] as { createSurface: { catalogId: string } }).createSurface.catalogId)
      .toBe(TRUSTED_A2UI_CATALOG_ID)
  })

  it('rejects uncatalogued components', () => {
    const result = validateA2uiMessages([
      { createSurface: { surfaceId: 'demo' } },
      { updateComponents: { surfaceId: 'demo', components: [{ id: 'root', component: 'Chart' }] } },
    ])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnosis.code).toBe('untrusted-component')
    expect(result.diagnosis.message).toContain('Chart')
  })

  it('rejects a foreign catalog id', () => {
    const result = validateA2uiMessages([
      { createSurface: { surfaceId: 'demo', catalogId: 'https://evil.example/catalog.json' } },
    ])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.diagnosis.code).toBe('untrusted-catalog')
  })

  it('rejects unknown message types and protocol versions', () => {
    const unknown = validateA2uiMessages([{ setData: { path: '/' } }])
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.diagnosis.code).toBe('unknown-message-type')
    const version = validateA2uiMessages([{ createSurface: { surfaceId: 'demo' } }], '0.9')
    expect(version.ok).toBe(false)
    if (!version.ok) expect(version.diagnosis.code).toBe('unsupported-version')
  })

  it('rejects empty and non-array message lists', () => {
    expect(validateA2uiMessages([])).toMatchObject({ ok: false, diagnosis: { code: 'empty-messages' } })
    expect(validateA2uiMessages('nope')).toMatchObject({ ok: false, diagnosis: { code: 'not-object' } })
  })
})

describe('payload normalization', () => {
  it('accepts envelopes, message objects and bare arrays', () => {
    expect(normalizeA2uiMessages(surface)).toHaveProperty('messages')
    expect(normalizeA2uiMessages(surface.messages)).toEqual({ messages: surface.messages })
    expect(normalizeA2uiMessages({ message: surface.messages[0] })).toEqual({ messages: [surface.messages[0]] })
    expect(normalizeA2uiMessages({ createSurface: { surfaceId: 'demo' } })).toEqual({
      messages: [{ createSurface: { surfaceId: 'demo' } }],
    })
    expect(normalizeA2uiMessages({ bogus: true })).toHaveProperty('error')
  })

  it('reports malformed JSON as not-json and non-object values as not-object', () => {
    expect(validateA2uiPayload('{')).toMatchObject({ ok: false, diagnosis: { code: 'not-json' } })
    expect(validateA2uiValue(null)).toMatchObject({ ok: false, diagnosis: { code: 'not-object' } })
    expect(validateA2uiPayload(JSON.stringify(surface))).toMatchObject({ ok: true })
  })
})

describe('formatA2uiUserAction', () => {
  it('serializes the structured action behind a stable marker', () => {
    const text = formatA2uiUserAction({
      name: 'approve',
      surfaceId: 'demo',
      sourceComponentId: 'root',
      timestamp: '2026-12-17T00:00:00.000Z',
      context: { choice: 'yes' },
    })
    expect(text.startsWith('a2ui:userAction ')).toBe(true)
    expect(JSON.parse(text.slice('a2ui:userAction '.length))).toMatchObject({ name: 'approve', context: { choice: 'yes' } })
  })
})
