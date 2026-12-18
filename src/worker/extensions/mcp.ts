import { timingSafeEqual } from "node:crypto";
import type { Env } from "../env.ts";
import type { SendToSpace } from "../cleanup.ts";
import { HttpError, readBytes } from "../http.ts";
import { isId, ownerOf } from "./scope.ts";
import { callTool, object, tools } from "./tools.ts";

const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18", "2025-03-26"];
const supported = [modern, ...legacy];
const serverInfo = { name: "undoc", version: "1.0.0" };
const capabilities = { tools: { listChanged: false } };
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
type Id = number | string | null;

function error(id: Id, code: number, message: string, status = 200, data?: unknown) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message, data } }, { status, headers });
}

function result(id: Id, value: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result: value }, { headers });
}

function reject(status: number, message: string, extra?: Record<string, string>) {
  return Response.json({ error: message }, { status, headers: { ...headers, ...extra } });
}

function headerName(value: string | null) {
  if (!value?.startsWith("=?base64?") || !value.endsWith("?=")) return value;
  try {
    const bytes = Uint8Array.from(atob(value.slice(9, -2)), c => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { return null; }
}

function validateHeaders(request: Request, id: Id, method: string, params: Record<string, unknown>) {
  const version = request.headers.get("MCP-Protocol-Version");
  const meta = object(params._meta) ? params._meta : {};
  const declared = meta["io.modelcontextprotocol/protocolVersion"];
  const mirrored = request.headers.get("Mcp-Method");
  const name = request.headers.get("Mcp-Name");
  const needsName = method === "tools/call";
  if ((version === modern && (mirrored === null || declared === undefined || (needsName && !name)))
      || (declared !== undefined && declared !== version)
      || (mirrored !== null && mirrored !== method)
      || (name !== null && headerName(name) !== params.name)) {
    return error(id, -32020, "Header mismatch", 400);
  }
  if (version !== null && !supported.includes(version)) {
    return error(id, -32022, "Unsupported protocol version", 400, { supported, requested: version });
  }
  if (version === modern && (!object(meta["io.modelcontextprotocol/clientInfo"])
    || !object(meta["io.modelcontextprotocol/clientCapabilities"]))) {
    return error(id, -32602, "Missing client metadata", 400);
  }
}

async function rpc(request: Request, db: D1Database, owner: string, space: string, writable: boolean, send: SendToSpace) {
  let body: unknown;
  try {
    // The document service permits a 512 KiB text file with JSON escape expansion.
    const bytes = await readBytes(request, 6 * 512 * 1024 + 8192);
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (cause) {
    if (cause instanceof HttpError && cause.status === 413) return reject(413, "Request too large");
    return error(null, -32700, "Parse error", 400);
  }
  if (!object(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string"
    || (body.id !== undefined && typeof body.id !== "string" && !Number.isSafeInteger(body.id))
    || "error" in body || "result" in body) {
    return error(null, -32600, "Invalid request", 400);
  }
  const id = (body.id ?? null) as Id;
  const params = body.params === undefined ? {} : body.params;
  if (!object(params)) return error(id, -32602, "Invalid parameters", 400);
  const invalid = validateHeaders(request, id, body.method, params);
  if (invalid) return invalid;
  // Check ownership after receiving the entire request, even for discovery.
  if (await ownerOf(db, space) !== owner) return reject(403, "Scope unavailable");
  // Notifications can never dispatch a tool, even if the method is tools/call.
  if (id === null) return new Response(null, { status: 202, headers });
  const current = request.headers.get("MCP-Protocol-Version") === modern;
  try {
    switch (body.method) {
      case "initialize": {
        if (current) break;
        const version = params.protocolVersion;
        if (typeof version !== "string" || !object(params.capabilities) || !object(params.clientInfo)
          || typeof params.clientInfo.name !== "string" || typeof params.clientInfo.version !== "string") {
          return error(id, -32602, "Invalid initialization parameters");
        }
        return result(id, { protocolVersion: legacy.includes(version) ? version : legacy[0], serverInfo, capabilities });
      }
      case "server/discover":
        if (!current) break;
        return result(id, { supportedVersions: supported, capabilities,
          _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
      case "ping": return result(id, {});
      case "tools/list": return result(id, { tools: tools(writable) });
      case "tools/call": {
        const response = await callTool(params, space, owner, writable, send);
        return response ? result(id, response) : error(id, -32602, "Unknown tool");
      }
    }
    return error(id, -32601, "Method not found", current ? 404 : 200);
  } catch {
    return error(id, -32603, "Document service unavailable", 500);
  }
}

export async function mcp(request: Request, env: Env, send: SendToSpace): Promise<Response> {
  const url = new URL(request.url);
  const { MCP_SPACE_ID: space, MCP_OWNER_ID: owner, MCP_TOKEN: secret } = env;
  if (url.pathname !== "/api/mcp" || url.search || !isId(space) || !isId(owner)
    || !secret || !/^[0-9a-f]{64}$/.test(secret)) return reject(404, "Not found");
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if ((origin !== null && origin !== url.origin) || (site && site !== "same-origin" && site !== "none")) {
    return reject(403, "Invalid origin");
  }
  if (request.method !== "POST" || request.headers.has("upgrade")) {
    return reject(405, "POST required", { Allow: "POST" });
  }
  const token = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token || !timingSafeEqual(Buffer.from(token), Buffer.from(secret))) {
    return reject(401, "Invalid bearer token", { "WWW-Authenticate": 'Bearer realm="undoc"' });
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return reject(415, "Expected JSON");
  }
  const accept = request.headers.get("accept");
  if (accept && !accept.split(",").some(v => /^(application\/(json|\*)|\*\/\*)$/i.test(v.split(";")[0].trim()))) {
    return reject(406, "Client must accept application/json");
  }
  try {
    return await rpc(request, env.DB, owner, space, env.MCP_ALLOW_WRITE === "true", send);
  } catch {
    return reject(503, "Service unavailable");
  }
}
