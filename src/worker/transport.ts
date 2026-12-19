import type { SendToSpace } from "./cleanup.ts";
import type { Env } from "./env.ts";
import { mcp } from "./extensions/index.ts";
import { handle } from "./platform.ts";

const productionHost = "undoc.sh";

export async function serve(request: Request, env: Env, send: SendToSpace) {
  const url = new URL(request.url);
  const production = url.hostname === productionHost;
  if (production && (url.protocol === "http:" || url.protocol === "ws:")) {
    if (url.protocol === "http:" && (request.method === "GET" || request.method === "HEAD")
      && !request.headers.has("upgrade")) {
      // A path starting with // must remain a path, never a new authority.
      return Response.redirect(`https://${productionHost}${url.pathname}${url.search}`, 308);
    }
    return Response.json({ error: "HTTPS required" }, {
      status: 403, headers: { "Cache-Control": "no-store" },
    });
  }

  const route = url.pathname === "/api/mcp" ? mcp : handle;
  const response = await route(request, env, send);
  // Preserve the original WebSocket upgrade, including its socket.
  if (!production || url.protocol !== "https:" || response.status === 101) return response;
  const result = new Response(response.body, response);
  result.headers.set("Strict-Transport-Security", "max-age=86400");
  return result;
}
