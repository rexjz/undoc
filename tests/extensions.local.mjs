// Run after pnpm build. No external credentials or persistent development state.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { unstable_dev } from "wrangler";

test("a real SpaceDO publishes only after the owner approves an MCP proposal", { timeout: 60000 }, async t => {
  const config = resolve("tests/agent.wrangler.jsonc");
  const persistTo = await mkdtemp(resolve("tests/extensions-state-"));
  let worker;
  t.after(async () => {
    await worker?.stop();
    await rm(persistTo, { recursive: true, force: true });
  });
  execFileSync("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "DB", "--local",
    "--config", config, "--persist-to", persistTo], { stdio: "ignore" });
  function start(vars) {
    return unstable_dev(resolve("src/worker/index.ts"), {
      config, vars, envFiles: [], ip: "127.0.0.1", port: 0, inspectorPort: 0,
      logLevel: "none", local: true, persist: true, persistTo,
      experimental: { disableDevRegistry: true, disableExperimentalWarning: true, watch: false },
    });
  }
  worker = await start({});
  let cookie = "";
  const token = randomBytes(32).toString("hex");
  async function api(path, data, status = 200, bearer = false) {
    const origin = "http://127.0.0.1:" + worker.port;
    const headers = bearer ? { authorization: "Bearer " + token, accept: "application/json, text/event-stream" }
      : { cookie, origin };
    if (bearer && path !== "/api/mcp") headers.origin = origin;
    const response = await fetch(origin + path, {
      method: data ? "POST" : "GET", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(data), redirect: "error", signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.status, status, path + " returned " + response.status);
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    return response.json();
  }
  const { user } = await api("/api/register", { email: crypto.randomUUID() + "@example.org", password: crypto.randomUUID() });
  const { space } = await api("/api/spaces", { name: "MCP local test" });
  const docs = "/api/spaces/" + space.id + "/docs/";
  await api("/api/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, 404, true);
  await worker.stop();
  worker = await start({ MCP_TOKEN: token, MCP_OWNER_ID: user.id, MCP_SPACE_ID: space.id, MCP_ALLOW_WRITE: "true" });

  async function call(name, args) {
    return api("/api/mcp", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, 200, true);
  }
  const path = "proposal.md";
  const proposed = { path, content: "Waiting for review", version: 0 };
  for (const approved of [false, true]) {
    const { result } = await call("write_file", proposed);
    assert.equal(result.isError, false);
    const { runId } = result.structuredContent;
    const tree = await api(docs + "tree");
    assert.deepEqual(tree.files, []);
    assert.deepEqual(tree.proposals, [{ runId, path }]);
    assert.deepEqual((await call("list_docs", {})).result.structuredContent, { files: [] });
    assert.equal((await call("read_file", { path })).result.isError, true);
    assert.equal((await call("approve", { runId })).error.code, -32602);
    await api(docs + "proposal", { runId, approved }, 401, true);
    await api(docs + "proposal", { runId: crypto.randomUUID(), approved }, 400);
    await api(docs + "proposal", { runId, approved });
    await api(docs + "proposal", { runId, approved }, 409);
    assert.equal((await api(docs + "tree")).files.length, Number(approved));
  }
  const published = (await call("read_file", { path })).result.structuredContent;
  assert.equal(published.content, proposed.content);
  assert.equal((await call("write_file", { ...proposed, content: "stale" })).result.isError, true);
});
