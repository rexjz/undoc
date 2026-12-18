export class DocumentError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export function check(value: unknown, message: string, status = 400): asserts value {
  if (!value) throw new DocumentError(status, message)
}

export const encoder = new TextEncoder()
export const MAX_FILE_BYTES = 512 * 1024
const MAX_REQUEST_BYTES = MAX_FILE_BYTES * 6 + 8192 // JSON Unicode escapes
const controls = /[\u0000-\u001f\u007f-\u009f]/u

export function text(value: unknown, label: string, limit: number): string {
  check(typeof value === 'string' && value.trim(), 'Invalid ' + label)
  check(value.length <= limit && !controls.test(value) && !/\p{Cs}/u.test(value), 'Invalid ' + label)
  return value
}

export function validPath(input: unknown): string {
  const path = text(input, 'path', 1024)
  check(!path.includes('\\') && !/^[a-z]:/i.test(path) && path === path.normalize('NFC'),
    'Use an NFC-normalized relative path with forward slashes')
  const parts = path.split('/')
  check(parts.length <= 64 && encoder.encode(path).length <= 1024 &&
    parts.every(p => p.trim() && p !== '.' && p !== '..' && encoder.encode(p).length <= 255),
    'Invalid path component or path too long')
  return path
}

export function parents(path: string): string[] {
  const result: string[] = []
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
    result.push(path.slice(0, i))
  }
  return result
}

export function validContent(value: unknown): asserts value is string {
  check(typeof value === 'string' && !value.includes('\0') && !/\p{Cs}/u.test(value),
    'Expected UTF-8 text without NUL bytes')
  check(value.length <= MAX_FILE_BYTES && encoder.encode(value).length <= MAX_FILE_BYTES,
    'File exceeds 512 KiB', 413)
}

export function validVersion(value: unknown): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, 'Invalid version')
  return value
}

export function validRun(value: unknown): string {
  return text(value, 'run ID', 256)
}

// Content-Length may be missing on streamed requests. Bound memory before decoding or parsing.
export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader()
  check(reader, 'Missing JSON body')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let raw = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_REQUEST_BYTES) {
        void reader.cancel().catch(() => {})
        throw new DocumentError(413, 'Request too large')
      }
      raw += decoder.decode(value, { stream: true })
    }
    const body: unknown = JSON.parse(raw + decoder.decode())
    check(body && typeof body === 'object' && !Array.isArray(body), 'Expected a JSON object')
    return body as Record<string, unknown>
  } catch (error) {
    if (error instanceof DocumentError) throw error
    throw new DocumentError(400, 'Invalid JSON or UTF-8')
  }
}
