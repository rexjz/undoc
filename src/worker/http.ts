export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function json(body: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(body, { status, headers });
}

export function ok() {
  return json({ ok: true });
}

export function requireMethod(request: Request, ...methods: string[]) {
  if (!methods.includes(request.method)) throw new HttpError(405, "Method not allowed");
}

export async function readBytes(request: Request, max: number) {
  if (Number(request.headers.get("content-length")) > max) {
    throw new HttpError(413, "Request too large");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Missing request body");
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new HttpError(413, "Request too large");
    }
    chunks.push(value);
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data;
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "Expected JSON");
  }
  const bytes = await readBytes(request, 8192);
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Report a uniform error without exposing the input. */ }
  throw new HttpError(400, "Invalid JSON object");
}
