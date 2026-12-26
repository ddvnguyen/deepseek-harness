/** V4 framing with native tool-role admission and released physical rows. */

import { SessionFormatError, isSessionFormatJsonObject } from '@deepseek-ai/dsh-session-format'
import type { SessionFormatCodec, SessionFormatCurrentEncoder, SessionFormatHeader, SessionFormatEvent } from '@deepseek-ai/dsh-session-format'
import { releasedV2SessionFormatCodec } from '@deepseek-ai/dsh-session-format-v2-to-v3'
import { assertV4SourceRowAdmission } from './message-sources.ts'
import { assertV4RetiredSyntax } from './retired-syntax.ts'
import { assertV4SystemMessageFields } from './system-message.ts'
import { assertV4DeveloperData } from './developer.ts'
import { assertV4ForkResult } from './fork-result.ts'
import { assertV4ToolResultMessage } from './tool-role.ts'
import { assertReleasedV4Header } from './validation.ts'

/** The origins V4 admits beyond the frozen V2 header codec's `subagent`. */
type V4Origin = 'side' | 'rewind'

/**
 * Split the V4-only `side` and `rewind` origins from a header, because the frozen V2 header codec admits only
 * `subagent`.
 * @param header - V4 header object.
 * @returns the header for the V2 codec and the origin fields to restore on its result.
 */
function splitV4Origin(
  header: Readonly<Record<string, unknown>>,
): readonly [Readonly<Record<string, unknown>>, { readonly origin?: V4Origin }] {
  const { origin, ...rest } = header
  return origin === 'side' || origin === 'rewind' ? [rest, { origin }] : [header, {}]
}

function physicalV2(value: unknown): readonly [SessionFormatHeader, { readonly origin?: V4Origin }] {
  if (!isSessionFormatJsonObject(value) || value['version'] !== 4) throw new SessionFormatError('expected format v4 physical header')
  const [header, side] = splitV4Origin(value)
  return [{ ...header, version: 2 } as SessionFormatHeader, side]
}

/**
 * Split the v4-only additive header field out of a physical (or logical)
 * value before it reaches the released v2 framing, whose key set is pinned
 * to its release and must tolerate no foreign field. The caller re-adds the
 * field on its own returned object.
 */
function stripExternalOwner(value: unknown): { stripped: unknown; externalOwner: unknown } {
  if (!isSessionFormatJsonObject(value) || !('externalOwner' in value)) return { stripped: value, externalOwner: undefined }
  const { externalOwner, ...stripped } = value
  return { stripped, externalOwner }
}

/** Re-attach the optional v4-only header field after a released framing call. */
function withExternalOwner<Header extends object>(header: Header, externalOwner: unknown): Header {
  return externalOwner === undefined
    ? header
    : { ...header, externalOwner }
}

/**
 * V4 physical encoder and decoder retain the released row framing while
 * validating the native tool-role message directly.
 */
export const releasedV4SessionFormatCodec = Object.freeze({
  version: 4,
  decodeHeader(value: unknown) {
    const { stripped, externalOwner } = stripExternalOwner(value)
    const [header, side] = physicalV2(stripped)
    return { ...withExternalOwner(releasedV2SessionFormatCodec.decodeHeader(header), externalOwner), ...side, version: 4 }
  },
  createDecoder(value, recovery) {
    const { stripped, externalOwner } = stripExternalOwner(value)
    const [header, side] = physicalV2(stripped)
    const decoder = releasedV2SessionFormatCodec.createDecoder(header, recovery)
    return {
      ...decoder,
      header: { ...withExternalOwner(decoder.header, externalOwner), ...side, version: 4 },
      decodeRow(row, context) {
        assertV4RowAdmission(row)
        decoder.decodeRow(row, {
          emitRun: context.emitRun.bind(context),
          emitEvent: context.emitEvent.bind(context),
        })
      },
    }
  },
  encodeHeader(header, inheritedEventCount) {
    assertReleasedV4Header(header)
    const { stripped, externalOwner } = stripExternalOwner(header)
    const [v2, side] = splitV4Origin(stripped as Record<string, unknown>)
    const physical = releasedV2SessionFormatCodec.encodeHeader({ ...v2, version: 2 } as SessionFormatHeader, inheritedEventCount)
    return { ...withExternalOwner(physical, externalOwner), ...side, version: 4 }
  },
  encodeEvent(event: SessionFormatEvent) {
    if (event.type === 'developer/message' && event['ignorable'] === true) {
      assertV4DeveloperData(event)
      assertV4RetiredSyntax(event)
    }
    assertV4RowAdmission(event)
    return releasedV2SessionFormatCodec.encodeEvent(event)
  },
} satisfies SessionFormatCodec & SessionFormatCurrentEncoder)

/**
 * Apply native V4 admission before a scanner discards a recoverable suffix.
 * Ignorable developer payloads require reader vocabulary; physical decoding defers them.
 * @param row - parsed physical row before framing and source-event range decoding.
 * @param knownEventTypes - installed event types, supplied by native readers before tail recovery.
 */
export function assertV4RowAdmission(row: unknown, knownEventTypes?: ReadonlySet<string>): void {
  if (isSessionFormatJsonObject(row)) {
    if (row['type'] === 'developer/message' && row['ignorable'] === true
      && knownEventTypes?.has('developer/message') !== true) return
    assertV4DeveloperData(row as unknown as SessionFormatEvent)
  }
  assertV4SourceRowAdmission(row)
  assertV4RetiredSyntax(row)
  assertV4SystemMessageFields(row)
  if (!isSessionFormatJsonObject(row) || row['type'] !== 'tool/result') return
  const event = row as unknown as SessionFormatEvent
  assertV4ToolResultMessage(event)
  assertV4ForkResult(event)
}
