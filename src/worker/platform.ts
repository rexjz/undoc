import type { Env } from "./env.ts";
import { authenticate, currentUser, sessionHash, updateProfile } from "./auth.ts";
import { deleteSpace, type SendToSpace } from "./cleanup.ts";
import { spaces, members, roleFor, type Role } from "./spaces.ts";
import { download, upload } from "./assets.ts";
import { HttpError, json, requireMethod } from "./http.ts";
import { closeExpired, trackSocket } from "./sockets.ts";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function trustedRequest(
  request: Request, id: string, userId: string, role: Role, session: string, docsSocket: boolean,
) {
  // No cookies, credentials, lifecycle props, client-supplied identity or routing headers enter the DO.
  const headers = new Headers({
    "x-undoc-space": id, "x-undoc-user": userId, "x-undoc-role": role, "x-undoc-session": session,
  });
  for (const name of ["content-type", "accept", "origin", "upgrade", "sec-websocket-key",
    "sec-websocket-version", "sec-websocket-protocol"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const target = new URL(request.url);
  // A document observer must never select an SDK transport or a chat connection ID.
  if (docsSocket) target.search = "";
  const next = new Request(target, request);
  return new Request(next, { headers });
}

async function route(request: Request, env: Env, send: SendToSpace, url: URL) {
  const { pathname } = url;
  const upgrade = request.headers.get("upgrade");
  const websocket = upgrade?.toLowerCase() === "websocket";
  const origin = request.headers.get("origin");
  if ((origin !== null || request.method !== "GET" || websocket) && origin !== url.origin) {
    throw new HttpError(403, "Same-origin request required");
  }
  if (upgrade && (!websocket || request.method !== "GET")) throw new HttpError(400, "Invalid upgrade");
  if (websocket && !/^\/(agents\/space-do\/[^/]+\/?|api\/spaces\/[^/]+\/docs\/ws)$/.test(pathname)) {
    throw new HttpError(404, "Unknown socket endpoint");
  }

  const auth = /^\/api\/(login|register|logout)$/.exec(pathname);
  const session = sessionHash(request);
  if (auth) {
    if (auth[1] === "register" && env.REQUIRE_INVITATION === "true" && !env.REGISTRATION_CODE) {
      throw new HttpError(503, "Registration is closed");
    }
    const response = await authenticate(request, env.DB, auth[1], env.REGISTRATION_CODE);
    if (session) await closeExpired(env.DB, send, session);
    return response;
  }
  const user = await currentUser(env.DB, session);
  if (pathname === "/api/me") {
    requireMethod(request, "GET");
    return json({ user });
  }
  if (!session || !user) throw new HttpError(401, "Sign in required");
  if (pathname === "/api/profile") return updateProfile(request, env.DB, user);
  if (pathname === "/api/spaces") return spaces(request, env.DB, user);
  const match = /^\/(api\/spaces|agents\/space-do)\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match || !uuid.test(match[2])) throw new HttpError(404, "Unknown endpoint");
  const [, prefix, id, path = ""] = match;
  const chat = prefix === "agents/space-do";
  const role = await roleFor(env.DB, id, user.id);
  if (!chat && !path && request.method === "DELETE") {
    if (role && role !== "owner") throw new HttpError(403, "Owner access required");
    // An owner can retry an interrupted deletion using its cleanup record.
    return deleteSpace(env, send, id, user.id);
  }
  if (!role) throw new HttpError(404, "Space not found");
  if (role === "viewer" && (chat || request.method !== "GET" || path === "/docs/changes")) {
    throw new HttpError(403, "Editor access required");
  }
  if (chat || path.startsWith("/docs/")) {
    if (path === "/docs/ws" && !websocket) throw new HttpError(426, "WebSocket required");
    if (websocket) await trackSocket(env.DB, id, session, role);
    const trusted = trustedRequest(request, id, user.id, role, session, !chat && websocket);
    if (chat && path === "/sessions") trusted.headers.set("x-undoc-locale", user.profile.locale);
    return send(id, trusted);
  }
  if (path === "/members") {
    if (request.method !== "GET" && role !== "owner") throw new HttpError(403, "Owner access required");
    return members(request, env.DB, id, user, send);
  }
  if (path === "/assets") return upload(request, env, id, user.id);
  if (path.startsWith("/assets/") && uuid.test(path.slice(8))) {
    return download(request, env.BUCKET, id, path.slice(8));
  }
  throw new HttpError(404, "Unknown endpoint");
}

export async function handle(request: Request, env: Env, send: SendToSpace) {
  const url = new URL(request.url);
  if (!/^\/(api|agents|internal)(\/|$)/.test(url.pathname)) return env.ASSETS.fetch(request);
  let response: Response;
  try {
    response = await route(request, env, send, url);
  } catch (error) {
    response = error instanceof HttpError
      ? json({ error: error.message }, error.status)
      : json({ error: "Service unavailable" }, 500);
  }
  if (response.status === 101) return response;
  const result = new Response(response.body, response);
  result.headers.set("Cache-Control", "private, no-store");
  result.headers.set("X-Content-Type-Options", "nosniff");
  result.headers.set("Referrer-Policy", "no-referrer");
  return result;
}
