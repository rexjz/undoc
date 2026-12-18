import { DocumentError, text, validContent, validPath, validVersion } from "../documents/validation.ts";
import type { SendToSpace } from "../cleanup.ts";
import { documentRequest } from "./scope.ts";

type Params = Record<string, unknown>;

function tool(name: string, description: string, properties: Params, readOnlyHint = true) {
  return {
    name, description,
    inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
    annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false },
  };
}

const path = { type: "string", minLength: 1, maxLength: 1024, description: "Relative document path" };
const reads = [
  tool("list_docs", "List published document paths, types and versions.", {}),
  tool("search_docs", "Search published documents and return up to 50 matching snippets.",
    { query: { type: "string", minLength: 1, maxLength: 256 } }),
  tool("read_file", "Read a published document including its current version.", { path }),
];
const write = tool("write_file",
  "Propose text for owner review. Supply the current version or 0 to create. Publication requires approval in UnDoc.",
  { path, content: { type: "string", maxLength: 524288 }, version: { type: "integer", minimum: 0 } }, false);

export function tools(writable: boolean) {
  return writable ? [...reads, write] : reads;
}

export function object(value: unknown): value is Params {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function failure(message: string) {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export async function callTool(params: Params, space: string, owner: string, writable: boolean, send: SendToSpace) {
  const definition = tools(writable).find(t => t.name === params.name);
  if (!definition) return null;
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!object(args) || Object.keys(args).some(key => !Object.hasOwn(definition.inputSchema.properties, key))) {
    return failure("Unexpected tool arguments");
  }
  let request: Request;
  let runId: string | undefined;
  try {
    switch (definition.name) {
      case "list_docs":
        request = documentRequest(space, owner, "tree");
        break;
      case "search_docs":
        request = documentRequest(space, owner, "search", { q: text(args.query, "query", 256) });
        break;
      case "read_file":
        request = documentRequest(space, owner, "file", { path: validPath(args.path) });
        break;
      case "write_file":
        validContent(args.content);
        runId = "mcp-" + crypto.randomUUID();
        request = new Request("https://undoc.internal/internal/mcp/stage", {
          method: "POST",
          headers: { "x-undoc-space": space, "x-undoc-user": owner,
            "x-undoc-role": "owner", "content-type": "application/json" },
          body: JSON.stringify({
            runId, path: validPath(args.path), content: args.content, version: validVersion(args.version),
          }),
        });
        break;
      default: return null;
    }
  } catch (error) {
    if (error instanceof DocumentError) return failure(error.message);
    throw error;
  }
  const response = await send(space, request);
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 409) return failure("Version or path conflict. Read the document again before editing.");
    if (response.status === 404) return failure("Document not found");
    return failure("Document operation failed");
  }
  // Never expose a review payload, other pending changes or any approval capability.
  const received: unknown = await response.json();
  if (!object(received)) return failure("Invalid document response");
  if (runId && (received.staged !== true || received.runId !== runId || received.path !== args.path)) {
    return failure("The server could not confirm the proposal. Check pending reviews before retrying.");
  }
  const data = runId ? { runId, path: received.path, staged: true, status: "pending-review" } : received;
  return { isError: false, content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}
