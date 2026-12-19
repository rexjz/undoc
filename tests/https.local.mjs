// Run after kernel:prepare. All requests go directly to the local Workers runtime.
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTestHarness } from "wrangler";

test("Worker-first assets, SPA, HTTPS sessions and WebSocket upgrades", async t => {
  const directory = await mkdtemp(join(tmpdir(), "undoc-https-"));
  let server;
  t.after(async () => {
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  });
  await cp("public", directory, { recursive: true });
  await writeFile(join(directory, "index.html"), "<title>Local SPA</title>");
  const config = JSON.parse((await readFile("wrangler.jsonc", "utf8")).replace(/^\s*\/\/.*$/gm, ""));
  config.assets = { ...config.assets, directory, run_worker_first: true };
  server = createTestHarness({ workers: [{ config }] });
  await server.listen();
  // Direct dispatch preserves the original scheme and Location, unlike the dev proxy.
  const worker = server.getWorker();
  await worker.applyD1Migrations("DB");
  const origin = "https://undoc.sh";
  const hsts = "strict-transport-security";
  for (const [path, status] of [["/", 200], ["/notes/123?tab=a%2Fb", 200], ["/spark.svg", 200],
    ["/api/me", 200], ["/api/spaces", 401], ["/api/mcp", 404]]) {
    const headers = { "sec-fetch-mode": "navigate" };
    const plain = await worker.fetch("http://undoc.sh" + path, { headers, redirect: "manual" });
    assert.equal(plain.status, 308, path);
    assert.equal(plain.headers.get("location"), origin + path);
    const secure = await worker.fetch(origin + path, { headers, redirect: "manual" });
    assert.equal(secure.headers.get(hsts), "max-age=86400", path);
    assert.equal(secure.status, status, path);
    if (path === "/api/me") assert.deepEqual(await secure.json(), { user: null });
    if (!path.startsWith("/api/")) {
      assert.equal(secure.headers.get("x-frame-options"), "DENY");
      assert.match(await secure.text(), path.endsWith(".svg") ? /<svg/ : /Local SPA/);
    }
  }
  for (const path of ["/api/login", "/api/mcp"]) {
    const denied = await worker.fetch("http://undoc.sh" + path, {
      method: "POST", headers: { origin: "http://undoc.sh" }, redirect: "manual",
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("location"), null);
  }
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const local = "http://" + host + ":8787";
    const logout = await worker.fetch(local + "/api/logout", {
      method: "POST", headers: { origin: local }, redirect: "manual",
    });
    assert.equal(logout.status, 200);
    assert.equal(logout.headers.get(hsts), null);
    assert.equal(logout.headers.get("set-cookie"), "undoc-local=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
  }

  let cookie = "";
  const post = (path, data) => worker.fetch(origin + path, {
    method: "POST", headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify(data), redirect: "manual",
  });
  const account = { email: crypto.randomUUID() + "@example.org", password: crypto.randomUUID() };
  assert.equal((await post("/api/register", account)).status, 200);
  const login = await post("/api/login", account);
  assert.equal(login.status, 200);
  const session = login.headers.get("set-cookie");
  assert.match(session, /^__Host-undoc=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure$/);
  cookie = session.split(";")[0];
  const me = await worker.fetch(origin + "/api/me", { headers: { cookie } });
  assert.deepEqual(await me.json(), await login.json());
  const { space } = await (await post("/api/spaces", { name: "Local" })).json();
  const path = "/api/spaces/" + space.id + "/docs/ws";
  const plainSocket = await worker.fetch("http://undoc.sh" + path, {
    headers: { origin: "http://undoc.sh", upgrade: "websocket" }, redirect: "manual",
  });
  assert.equal(plainSocket.status, 403);
  assert.equal(plainSocket.headers.get("location"), null);
  const headers = { origin, cookie, upgrade: "websocket" };
  const denied = await worker.fetch(origin + path, { headers: { ...headers, origin: "https://other.test" } });
  assert.equal(denied.status, 403);
  const socket = await worker.fetch(origin + path, { headers });
  assert.equal(socket.status, 101);
  socket.webSocket.accept();
  socket.webSocket.close();
  assert.equal((await post("/api/logout")).status, 200);
  assert.equal((await worker.fetch(origin + "/api/spaces", { headers: { cookie } })).status, 401);
});
