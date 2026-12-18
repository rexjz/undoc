import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { getPlatformProxy } from "wrangler";
import type { Env } from "../src/worker/env.ts";
import { sweep, type SendToSpace } from "../src/worker/cleanup.ts";
import { handle } from "../src/worker/platform.ts";

const origin = "https://undoc.test";
const password = crypto.randomUUID();

async function fixture(t: TestContext) {
  // Exercise local D1 and R2 with no credentials, persistent state or remote bindings.
  const proxy = await getPlatformProxy<Env>({
    configPath: "tests/platform.wrangler.jsonc", persist: false, remoteBindings: false, envFiles: [],
  });
  t.after(() => proxy.dispose());
  const env = proxy.env;
  const sql = readFileSync("migrations/0001_platform.sql", "utf8");
  const statements = sql.replace(/--[^\n]*/g, "").trim().split(/;\s*(?=CREATE|$)/).filter(Boolean);
  await env.DB.batch(statements.map(s => env.DB.prepare(s)));
  const forwarded: Request[] = [];
  const send: SendToSpace = async (id, request) => {
    assert.equal(request.headers.get("x-undoc-space"), id);
    forwarded.push(request);
    return Response.json({ ok: true });
  };
  function call(path: string, method = "GET", cookie = "", data?: unknown,
    extra: Record<string, string> = {}, dispatch = send) {
    const headers = { origin, cookie, "content-type": "application/json", ...extra };
    return handle(new Request(origin + path, {
      method, headers, body: typeof data === "string" ? data : JSON.stringify(data),
    }), env, dispatch);
  }
  async function register(email: string) {
    const response = await call("/api/register", "POST", "", { email, password });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie")!.split(";")[0];
  }
  async function create(owner: string) {
    const response = await call("/api/spaces", "POST", owner, { name: "Notes" });
    assert.equal(response.status, 200);
    return ((await response.json()) as { space: { id: string } }).space.id;
  }
  return { env, call, register, create, forwarded, send };
}

test("signup gate, session rotation, expiry, revocation, hash storage and origin checks", async t => {
  const { call, env } = await fixture(t);
  const data = { email: "One@Example.org", password };
  const registrationCode = crypto.randomUUID();
  env.REGISTRATION_CODE = registrationCode;
  assert.equal((await call("/api/register", "POST", "", data, { origin: "null" })).status, 403);
  assert.equal((await call("/api/register", "POST", "", data)).status, 403);
  const signup = await call("/api/register", "POST", "", { ...data, registrationCode });
  assert.equal(signup.status, 200);
  const header = signup.headers.get("set-cookie")!;
  assert.match(header, /^__Host-undoc=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  const first = header.split(";")[0];
  const { user } = await signup.json() as { user: { email: string } };
  assert.equal(user.email, "one@example.org");
  const hash = await env.DB.prepare("SELECT password_hash FROM users").first<string>("password_hash");
  assert.ok(hash?.startsWith("scrypt$") && !hash.includes(password));
  assert.notEqual(await env.DB.prepare("SELECT token_hash FROM sessions").first("token_hash"), first.split("=")[1]);
  assert.equal((await call("/api/register", "POST", "", data, { "x-undoc-registration": registrationCode })).status, 409);
  assert.equal((await call("/api/login", "POST", first, { ...data, password: password + "!" })).status, 401);
  const login = await call("/api/login", "POST", first, data);
  const next = login.headers.get("set-cookie")!.split(";")[0];
  assert.notEqual(first, next);
  assert.deepEqual(await (await call("/api/me", "GET", first)).json(), { user: null });
  assert.deepEqual(await (await call("/api/me", "GET", next)).json(), { user });
  assert.equal((await call("/api/logout", "POST", next, undefined, { origin: "https://evil.test" })).status, 403);
  assert.equal((await call("/api/logout", "POST", next)).status, 200);
  assert.equal((await call("/api/spaces", "GET", next)).status, 401);
  const last = await call("/api/login", "POST", "", data);
  await env.DB.prepare("UPDATE sessions SET expires_at=0").run();
  assert.equal((await call("/api/spaces", "GET", last.headers.get("set-cookie")!.split(";")[0])).status, 401);
});
