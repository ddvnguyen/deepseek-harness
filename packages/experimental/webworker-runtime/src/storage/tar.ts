/**
 * Uncompressed ustar archive: the VFS image format. One fetch delivers the
 * whole tree, and the reader hands out subarray views into the fetched buffer,
 * so mounting copies nothing and no inflate step runs inside the worker.
 *
 * Hand-rolled on purpose: both sides need synchronous in-memory operation and
 * the reader ships inside the worker bundle, where the streaming tar packages
 * would drag Node stream shims back in. The subset is plain ustar — regular
 * files and directories, names via the name-prefix split plus a PAX path extended header for names no split can hold — and
 * anything outside it fails loud on either side.
 * @module @deepseek-ai/dsh-experimental-webworker-runtime/src/storage/tar
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const BLOCK = 512

/** One archive entry; a directory carries empty bytes and a trailing-slash name. */
export interface TarEntry {
  readonly name: string
  readonly bytes: Uint8Array
  readonly directory: boolean
  /** Permission bits from the header's mode field (`0o777` mask). */
  readonly mode: number
}

/** Write an octal field: zero-padded digits with a terminating NUL. */
function writeOctal(header: Uint8Array, offset: number, length: number, value: number): void {
  header.set(encoder.encode(value.toString(8).padStart(length - 1, '0')), offset)
}

/**
 * Split an entry name into the ustar name and prefix fields.
 * @param name - Full entry name.
 * @returns The two fields (prefix empty when the name fits directly), or
 * undefined when no slash yields a fitting split; the caller then emits a
 * PAX path extended header instead of truncating.
 * A silently truncated name would corrupt the image, so no split is forced.
 */
function splitName(name: string): { name: string; prefix: string } | undefined {
  if (encoder.encode(name).length <= 100) return { name, prefix: '' }
  for (let index = name.length - 1; index > 0; index -= 1) {
    if (name[index] !== '/') continue
    const prefix = name.slice(0, index)
    const rest = name.slice(index + 1)
    if (encoder.encode(rest).length <= 100 && encoder.encode(prefix).length <= 155) {
      return { name: rest, prefix }
    }
  }
  return undefined
}

/** Header name of the PAX extended header preceding an entry no ustar split can hold. */
const PAX_HEADER_NAME = './PaxHeaders/entry'

/**
 * Encode the single `path` record of a PAX extended header payload.
 * @param name - Full entry name.
 * @returns Record bytes: decimal length (including its own digits), space, `path=<name>`, newline.
 */
function paxPathBytes(name: string): Uint8Array {
  const suffix = encoder.encode(` path=${name}\n`)
  let length = suffix.length + String(suffix.length).length
  while (String(length).length + suffix.length !== length) {
    length = String(length).length + suffix.length
  }
  const record = new Uint8Array(length)
  record.set(encoder.encode(String(length)), 0)
  record.set(suffix, String(length).length)
  return record
}

/**
 * Write one 512-byte ustar header block.
 * @param name - Name field content; names fed here already fit (or are the PAX placeholder).
 * @param prefix - Prefix field; empty unless the name was split.
 * @param mode - Permission bits.
 * @param size - Payload size in bytes.
 * @param typeflag - Entry type byte.
 * @returns The header block.
 */
function headerBlock(name: string, prefix: string, mode: number, size: number, typeflag: number): Uint8Array {
  const header = new Uint8Array(BLOCK)
  header.set(encoder.encode(name).subarray(0, 100), 0)
  writeOctal(header, 100, 8, mode)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, 0)
  header.fill(0x20, 148, 156)
  header[156] = typeflag
  header.set(encoder.encode('ustar'), 257)
  header.set(encoder.encode('00'), 263)
  header.set(encoder.encode(prefix), 345)
  let checksum = 0
  for (const byte of header) checksum += byte
  header.set(encoder.encode(checksum.toString(8).padStart(6, '0')), 148)
  header[154] = 0
  header[155] = 0x20
  return header
}

/**
 * Append a header block and its zero-padded payload to the chunk list.
 * @param chunks - Accumulating archive chunks.
 * @param header - One header block.
 * @param payload - Payload bytes; empty for directories.
 */
function appendBlock(chunks: Uint8Array[], header: Uint8Array, payload: Uint8Array): void {
  chunks.push(header)
  if (payload.length > 0) {
    chunks.push(payload)
    const padding = payload.length % BLOCK
    if (padding !== 0) chunks.push(new Uint8Array(BLOCK - padding))
  }
}

/**
 * Pack entries into one uncompressed ustar archive.
 *
 * Entries keep their given order; names ending in a slash become directory
 * entries. Contents are written verbatim — compression belongs to the HTTP
 * transport, not to the archive. A name no ustar split can hold is preceded
 * by a PAX path extended header (see splitName).
 * @param files - Entry name to content bytes.
 * @returns The archive bytes.
 */
export function packTar(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const chunks: Uint8Array[] = []
  for (const [entryName, bytes] of Object.entries(files)) {
    const directory = entryName.endsWith('/')
    const size = directory ? 0 : bytes.length
    const mode = directory ? 0o755 : 0o644
    const typeflag = directory ? 0x35 : 0x30
    const payload = directory ? new Uint8Array(0) : bytes
    const split = splitName(entryName)
    if (split === undefined) {
      const pax = paxPathBytes(entryName)
      appendBlock(chunks, headerBlock(PAX_HEADER_NAME, '', 0o644, pax.length, 0x78), pax)
      appendBlock(chunks, headerBlock(entryName, '', mode, size, typeflag), payload)
    } else {
      appendBlock(chunks, headerBlock(split.name, split.prefix, mode, size, typeflag), payload)
    }
  }
  chunks.push(new Uint8Array(BLOCK * 2))
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const archive = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    archive.set(chunk, offset)
    offset += chunk.length
  }
  return archive
}

/** @returns The NUL-terminated string in one header field. */
function readField(header: Uint8Array, offset: number, length: number): string {
  let end = offset
  while (end < offset + length && header[end] !== 0) end += 1
  return decoder.decode(header.subarray(offset, end))
}

/**
 * Parse an uncompressed ustar archive.
 *
 * File bytes are subarray views into `archive`, not copies; callers own the
 * aliasing. Entry kinds outside the written subset (links) fail loud
 * instead of being skipped; PAX path records are honored.
 * @param archive - Archive bytes.
 * @returns Entries in archive order.
 */
export function parseTar(archive: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = []
  let pendingPath: string | undefined
  let offset = 0
  while (offset + BLOCK <= archive.length) {
    const header = archive.subarray(offset, offset + BLOCK)
    if (header.every(byte => byte === 0)) break
    const short = readField(header, 0, 100)
    const prefix = readField(header, 345, 155)
    const size = Number.parseInt(readField(header, 124, 12).trim() || '0', 8)
    const mode = Number.parseInt(readField(header, 100, 8).trim() || '0', 8) & 0o777
    const typeflag = header[156]
    const dataStart = offset + BLOCK
    if (typeflag === 0x78) {
      pendingPath = readPaxPath(archive.subarray(dataStart, dataStart + size))
      offset = dataStart + Math.ceil(size / BLOCK) * BLOCK
      continue
    }
    const name = pendingPath ?? (prefix === '' ? short : `${prefix}/${short}`)
    pendingPath = undefined
    const directory = typeflag === 0x35 || name.endsWith('/')
    if (typeflag !== 0x30 && typeflag !== 0 && typeflag !== 0x35) {
      throw new Error(`vfs tar: unsupported entry type ${String.fromCharCode(typeflag ?? 0)} for "${name}"`)
    }
    entries.push({ name, bytes: archive.subarray(dataStart, dataStart + size), directory, mode })
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK
  }
  return entries
}

/**
 * Read the `path` record of a PAX extended header payload.
 * @param data - Extended header payload bytes.
 * @returns The entry name carried by the path record.
 * @throws On a malformed record stream or a missing path record.
 */
function readPaxPath(data: Uint8Array): string {
  let offset = 0
  let path: string | undefined
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) throw /* plain-error: malformed archive invariant. */ new Error('vfs tar: malformed pax record length')
    const length = Number.parseInt(decoder.decode(data.subarray(offset, space)), 10)
    if (!Number.isInteger(length) || length <= 0 || offset + length > data.length) {
      throw /* plain-error: malformed archive invariant. */ new Error('vfs tar: malformed pax record')
    }
    const record = decoder.decode(data.subarray(space + 1, offset + length))
    if (record.startsWith('path=')) {
      const value = record.slice('path='.length)
      path = value.endsWith('\n') ? value.slice(0, -1) : value
    }
    offset += length
  }
  if (path === undefined) throw /* plain-error: malformed archive invariant. */ new Error('vfs tar: pax extended header without a path record')
  return path
}
