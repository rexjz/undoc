import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  const sql = readdirSync("migrations").filter(name => name.endsWith(".sql")).sort()
    .map(name => readFileSync("migrations/" + name, "utf8")).join("\n");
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

test("owner grants are immutable, viewers read only, and only trusted context reaches sockets", async t => {
  const { call, register, create, forwarded } = await fixture(t);
  const owner = await register("first@example.org");
  const email = "second@example.org";
  const guest = await register(email);
  const id = await create(owner);
  const space = "/api/spaces/" + id;
  const members = space + "/members";
  const docs = space + "/docs/";
  const chat = "/agents/space-do/" + id;
  const grant = (role: string) => call(members, "POST", owner, { email, role });
  assert.equal((await call(docs + "tree", "GET", guest)).status, 404);
  assert.equal((await grant("owner")).status, 400);
  assert.equal((await call(members, "POST", owner, { email: "First@example.org", role: "viewer" })).status, 409);
  assert.equal((await call(members + "?email=first@example.org", "DELETE", owner)).status, 409);
  assert.equal((await grant("viewer")).status, 200);
  assert.deepEqual(await (await call("/api/spaces", "GET", guest)).json(),
    { spaces: [{ id, role: "viewer", name: "Notes" }] });
  assert.deepEqual(await (await call(members, "GET", owner)).json(), {
    members: [{ email: "first@example.org", role: "owner" }, { email, role: "viewer" }],
  });
  const spoof = { "x-undoc-role": "owner", "x-undoc-space": "spoof", "x-undoc-user": "spoof",
    "x-undoc-session": "spoof", "x-agents-lifecycle-props": "spoof", authorization: "spoof" };
  const ws = { ...spoof, upgrade: "websocket" };
  assert.equal((await call(docs + "file", "PUT", guest, {}, spoof)).status, 403);
  assert.equal((await call(docs + "changes", "GET", guest)).status, 403);
  assert.equal((await call(chat + "/get-messages", "GET", guest)).status, 403);
  assert.equal((await call(chat, "GET", guest, undefined, ws)).status, 403);
  assert.equal((await call(docs + "ws", "GET", guest, undefined, { ...ws, origin: "null" })).status, 403);
  assert.equal((await call(docs + "ws", "GET", "", undefined, ws)).status, 401);
  assert.equal((await call(docs + "tree", "GET", guest, undefined, ws)).status, 404);
  assert.equal((await call(space + "/assets?name=x", "POST", guest, "x")).status, 403);
  assert.equal(forwarded.length, 0);
  assert.equal((await call(docs + "ws?_pk=spoof&__agents_transport=capnweb", "GET", guest, undefined, ws)).status, 200);
  const socket = forwarded[0];
  assert.equal(socket.url, origin + docs + "ws");
  assert.equal(socket.headers.get("x-undoc-role"), "viewer");
  assert.match(socket.headers.get("x-undoc-session")!, /^[a-f0-9]{64}$/);
  assert.equal(socket.headers.get("x-undoc-space"), id);
  for (const name of ["authorization", "cookie", "x-agents-lifecycle-props"]) assert.equal(socket.headers.get(name), null);
  assert.equal((await grant("editor")).status, 200);
  assert.equal((await call(chat, "GET", guest, undefined, ws)).status, 200);
  assert.equal((await call(docs + "file", "PUT", guest, { path: "a.md" }, spoof)).status, 200);
  assert.deepEqual(await forwarded.at(-1)!.json(), { path: "a.md" });
  assert.equal(forwarded.at(-1)!.headers.get("x-undoc-role"), "editor");
  assert.equal((await call(members, "POST", guest, { email, role: "editor" })).status, 403);
  assert.equal((await call(space, "DELETE", guest)).status, 403);
  assert.equal((await grant("viewer")).status, 200);
  assert.equal(new URL(forwarded.at(-1)!.url).pathname, "/internal/revoke");
  assert.equal((await call(members + "?email=" + email, "DELETE", owner)).status, 200);
  assert.equal((await call(docs + "tree", "GET", guest)).status, 404);
});

test("R2 access, inert active content, prefix isolation, deletion and durable cleanup retry", async t => {
  const { call, register, create, env, send, forwarded } = await fixture(t);
  const owner = await register("one@example.org");
  const id = await create(owner);
  const space = "/api/spaces/" + id;
  const other = await create(owner);
  const upload = (name: string, body: string, type: string) =>
    call(space + "/assets?name=" + encodeURIComponent(name), "POST", owner, body, { "content-type": type });
  const payload = "<svg onload='alert(1)'/>";
  assert.equal((await upload("../x", payload, "image/png")).status, 400);
  const post = await upload("画.svg", payload, "image/png");
  assert.equal(post.status, 200);
  const { url } = await post.json() as { url: string };
  const get = await call(url, "GET", owner);
  assert.equal(await get.text(), payload);
  assert.equal(get.headers.get("content-type"), "application/octet-stream");
  assert.match(get.headers.get("content-disposition")!, /^attachment;/);
  assert.match(get.headers.get("content-security-policy")!, /sandbox/);
  assert.equal(get.headers.get("x-content-type-options"), "nosniff");
  assert.equal(get.headers.get("cache-control"), "private, no-store");
  assert.equal((await call(url, "GET")).status, 401);
  assert.equal((await call(url.replace(id, other), "GET", owner)).status, 404);
  const preserved = "spaces/" + other + "/keep";
  await env.BUCKET.put(preserved, "keep");
  await env.BUCKET.put("spaces/" + id + "/another/prefix", "remove");
  const failed = await call(space, "DELETE", owner, undefined, {}, async () => new Response(null, { status: 503 }));
  assert.equal(failed.status, 503);
  assert.equal((await call(url, "GET", owner)).status, 404);
  await sweep(env, send);
  assert.equal(new URL(forwarded.at(-1)!.url).pathname, "/internal/destroy");
  assert.equal(forwarded.at(-1)!.method, "DELETE");
  assert.deepEqual((await env.BUCKET.list()).objects.map(item => item.key), [preserved]);
  assert.equal(await env.DB.prepare("SELECT count(*) AS n FROM space_cleanup").first("n"), 0);
  assert.equal((await call("/api/spaces/" + other, "DELETE", owner)).status, 200);
  assert.equal((await env.BUCKET.list()).objects.length, 0);
});

test("session rotation queues failed socket closures and never revokes a second session", async t => {
  const { env, register, create, call, send, forwarded } = await fixture(t);
  const email = "owner@example.org";
  const original = await register(email);
  const id = await create(original);
  const login = await call("/api/login", "POST", "", { email, password });
  const other = login.headers.get("set-cookie")!.split(";")[0];
  const path = "/agents/space-do/" + id;
  for (const cookie of [original, other]) {
    const request = new Request(origin + path, { headers: { cookie, upgrade: "websocket" } });
    assert.equal((await handle(request, env, send)).status, 403);
    assert.equal((await call(path, "GET", cookie, undefined, { upgrade: "websocket" })).status, 200);
  }
  const hash = forwarded[0].headers.get("x-undoc-session");
  const failed: SendToSpace = async () => new Response(null, { status: 503 });
  assert.equal((await call("/api/login", "POST", original, { email, password }, {}, failed)).status, 200);
  assert.equal((await call("/api/spaces", "GET", original)).status, 401);
  await sweep(env, send);
  assert.equal(forwarded.length, 3);
  assert.equal(forwarded[2].headers.get("x-undoc-session"), hash);
  assert.equal(new URL(forwarded[2].url).pathname, "/internal/revoke");
  assert.equal((await call("/api/spaces", "GET", other)).status, 200);
  await env.DB.prepare("UPDATE sessions SET expires_at = 0").run();
  await sweep(env, send);
  assert.equal(forwarded.length, 4);
  assert.equal(forwarded[3].headers.get("x-undoc-session"), forwarded[1].headers.get("x-undoc-session"));
  assert.equal(await env.DB.prepare("SELECT count(*) AS n FROM socket_sessions").first("n"), 0);
});

test("registration defaults to English even for a Chinese browser and saves an explicit choice", async t => {
  const { call } = await fixture(t);
  for (const locale of [undefined, "zh-CN"] as const) {
    const email = (locale ?? "guest") + "@example.org";
    const signup = await call("/api/register", "POST", "", { email, password, locale }, { "accept-language": "zh-CN" });
    assert.equal(signup.status, 200);
    const { user } = await signup.json() as { user: { profile: { locale: string } } };
    assert.equal(user.profile.locale, locale ?? "en");
    const login = await call("/api/login", "POST", "", { email, password, locale: locale ? "en" : "zh-CN" });
    assert.deepEqual(await login.json(), { user });
  }
});

test("profile locale is account-scoped, validated, and independent of browser and login payload", async t => {
  const { env, call, register, create, forwarded } = await fixture(t);
  const account = { email: "profile@example.org", password };
  const signup = await call("/api/register", "POST", "", { ...account, locale: "en" });
  const cookie = signup.headers.get("set-cookie")!.split(";")[0];
  const { user } = await signup.json() as { user: { id: string, profile: { locale: string } } };
  assert.equal(user.profile.locale, "en");
  assert.equal((await call("/api/register", "POST", "", { ...account, locale: "fr" })).status, 400);
  const me = async (token: string) => {
    const response = await call("/api/me", "GET", token, undefined, { "accept-language": "en-US" });
    return (await response.json() as { user: typeof user }).user;
  };
  const other = await register("old@example.org");
  await env.DB.prepare("DELETE FROM user_profiles WHERE user_id<>?").bind(user.id).run();
  await env.DB.prepare(readFileSync("migrations/0003_user_profiles.sql", "utf8")).run();
  const legacy = await me(other);
  assert.equal(legacy.profile.locale, "zh-CN");
  const legacyLogin = await call("/api/login", "POST", "", { email: "old@example.org", password, locale: "en" });
  assert.deepEqual(await legacyLogin.json(), { user: legacy });
  assert.equal(await env.DB.prepare("SELECT locale FROM user_profiles WHERE user_id=?").bind(legacy.id).first(), null);
  const change = (token: string, locale: unknown, userId?: string) =>
    call("/api/profile", "PATCH", token, { locale, userId });
  assert.equal((await change("", "en")).status, 401);
  assert.equal((await change(other, "en", user.id)).status, 409);
  assert.equal((await call("/api/profile", "PATCH", other, { locale: "en" }, { origin: "null" })).status, 403);
  for (const invalid of ["en-US", "en\nignore rules", "legacy", ["en"], null, undefined]) {
    assert.equal((await change(cookie, invalid)).status, 400);
  }
  assert.deepEqual(await me(cookie), user);
  assert.equal((await change(cookie, "zh-CN", user.id)).status, 200);
  assert.equal((await change(other, "en")).status, 200);
  const login = await call("/api/login", "POST", "", { ...account, locale: "en" }, { "accept-language": "en" });
  const second = login.headers.get("set-cookie")!.split(";")[0];
  assert.deepEqual(await login.json(), { user: await me(cookie) });
  assert.equal((await me(second)).profile.locale, "zh-CN");
  assert.equal((await me(other)).profile.locale, "en");
  const id = await create(cookie);
  await call("/agents/space-do/" + id + "/sessions", "POST", second, { locale: "en" }, { "x-undoc-locale": "en" });
  assert.equal(forwarded.at(-1)?.headers.get("x-undoc-locale"), "zh-CN");
});
