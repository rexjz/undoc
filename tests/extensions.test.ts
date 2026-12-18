import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { getPlatformProxy } from "wrangler";
import { backup, mcp } from "../src/worker/extensions/index.ts";
import type { Env } from "../src/worker/env.ts";
import type { SendToSpace } from "../src/worker/cleanup.ts";

const endpoint = "https://undoc.test/api/mcp";

async function fixture(t: TestContext) {
  const proxy = await getPlatformProxy<Env>({
    configPath: "tests/platform.wrangler.jsonc", persist: false, remoteBindings: false, envFiles: [],
  });
  t.after(() => proxy.dispose());
  const owner = crypto.randomUUID();
  const space = crypto.randomUUID();
  const token = randomBytes(32).toString("hex");
  const env: Env = { ...proxy.env, MCP_SPACE_ID: space, MCP_OWNER_ID: owner, MCP_TOKEN: token };
  const { DB: db, BUCKET: bucket } = env;
  await db.prepare("CREATE TABLE spaces(id TEXT PRIMARY KEY, owner_id TEXT)").run();
  await db.prepare("INSERT INTO spaces VALUES(?,?)").bind(space, owner).run();
  const requests: Request[] = [];
  const send: SendToSpace = async (id, request) => {
    requests.push(request);
    assert.equal(id, space);
    assert.equal(request.headers.get("x-undoc-space"), space);
    assert.equal(request.headers.get("x-undoc-user"), owner);
    assert.equal(request.headers.get("authorization"), null);
    assert.equal(request.headers.get("cookie"), null);
    assert.equal(request.headers.get("x-agents-lifecycle-props"), null);
    const url = new URL(request.url);
    if (url.pathname === "/internal/mcp/stage") {
      assert.equal(request.headers.get("x-undoc-role"), "owner");
      assert.equal(request.method, "POST");
      const { runId, path } = await request.clone().json() as { runId: string; path: string };
      return Response.json({ runId, path, staged: true });
    }
    assert.equal(request.headers.get("x-undoc-role"), "viewer");
    assert.equal(request.method, "GET");
    assert.ok(url.pathname.startsWith("/api/spaces/" + space + "/docs/"));
    switch (url.pathname.split("/").at(-1)) {
      case "file": return Response.json({ path: url.searchParams.get("path"), content: "Published", version: 1 });
      case "search": return Response.json({ results: [{ snippet: url.searchParams.get("q") }] });
      case "tree": return Response.json({ files: [] });
      case "export": return Response.json({ files: [{ path: "a.md", content: "Published" }] });
      default: throw new Error("Unexpected route");
    }
  };
  function request(data: unknown, headers: Record<string, string> = {}, url = endpoint) {
    return new Request(url, { method: "POST", headers: {
      authorization: "Bearer " + token, "content-type": "application/json",
      accept: "application/json, text/event-stream", ...headers,
    }, body: typeof data === "string" ? data : JSON.stringify(data) });
  }
  function rpc(method: string, params: unknown = {}, headers?: Record<string, string>, dispatch = send) {
    return mcp(request({ jsonrpc: "2.0", id: 0, method, params }, headers), env, dispatch);
  }
  function call(name: string, args: unknown, dispatch = send) {
    return rpc("tools/call", { name, arguments: args }, {
      cookie: "untrusted", "x-undoc-space": "untrusted", "x-undoc-user": "untrusted",
      "x-undoc-role": "untrusted", "x-agents-lifecycle-props": "untrusted",
    }, dispatch);
  }
  return { env, db, bucket, owner, space, request, requests, send, rpc, call };
}

async function payload(promise: Promise<Response>) {
  const response = await promise;
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return await response.json() as {
    id: number; result: { protocolVersion: string; supportedVersions: string[]; tools: { name: string }[];
      content: { type: string; text: string }[]; structuredContent: Record<string, unknown>; isError: boolean };
    error: { code: number };
  };
}

test("extensions do no storage or network work when disabled", async () => {
  const off = {} as Env;
  const send: SendToSpace = () => assert.fail("Unexpected DO call");
  await backup(off, send);
  assert.equal((await mcp(new Request(endpoint, { method: "POST" }), off, send)).status, 404);
});

test("MCP rejects cross-origin, spoofed and unscoped requests and rechecks ownership", async t => {
  const { env, request, requests, send, db, rpc } = await fixture(t);
  const ping = { jsonrpc: "2.0", method: "ping", id: 0 };
  assert.equal((await mcp(new Request(endpoint), env, send)).status, 405);
  assert.equal((await mcp(request(ping, {}, endpoint + "?space=other"), env, send)).status, 404);
  assert.equal((await rpc("ping", {}, { authorization: "", cookie: "session=untrusted" })).status, 401);
  assert.equal((await rpc("ping", {}, { origin: "null" })).status, 403);
  assert.equal((await rpc("ping", {}, { origin: "https://foreign.test" })).status, 403);
  assert.equal((await rpc("ping", {}, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await rpc("ping", {}, { "content-type": "text/plain" })).status, 415);
  assert.equal((await rpc("ping", {}, { accept: "text/event-stream" })).status, 406);
  assert.equal((await mcp(request(ping), { ...env, MCP_TOKEN: "short" }, send)).status, 404);
  assert.equal((await rpc("ping")).status, 200);
  await db.prepare("UPDATE spaces SET owner_id=?").bind(crypto.randomUUID()).run();
  assert.equal((await rpc("tools/call", { name: "list_docs" })).status, 403);
  await db.prepare("DELETE FROM spaces").run();
  assert.equal((await rpc("tools/list")).status, 403);
  assert.equal(requests.length, 0);
});

test("legacy initialize and modern stateless discovery, version errors and notifications", async t => {
  const { env, request, requests, send, rpc } = await fixture(t);
  const clientInfo = { name: "test", version: "1" };
  const init = (protocolVersion: string) => payload(rpc("initialize", { protocolVersion, clientInfo, capabilities: {} }));
  assert.equal((await init("2025-06-18")).result.protocolVersion, "2025-06-18");
  assert.equal((await init("unknown")).result.protocolVersion, "2025-11-25");
  const notice = await mcp(request({ jsonrpc: "2.0", method: "notifications/initialized" }), env, send);
  assert.equal(notice.status, 202);
  assert.equal(await notice.text(), "");
  assert.equal((await payload(rpc("ping"))).id, 0);
  assert.equal((await payload(mcp(request("{"), env, send))).error.code, -32700);
  assert.equal((await payload(mcp(request([]), env, send))).error.code, -32600);
  assert.equal((await payload(rpc("unrecognized"))).error.code, -32601);
  const version = "2026-07-28";
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": clientInfo,
  };
  const headers = { "MCP-Protocol-Version": version, "Mcp-Method": "server/discover" };
  const info = await payload(rpc("server/discover", { _meta }, headers));
  assert.ok(info.result.supportedVersions.includes(version));
  assert.equal((await payload(rpc("tools/list", { _meta }, headers))).error.code, -32020);
  const callHeaders = { ...headers, "Mcp-Method": "tools/call", "Mcp-Name": "write_file" };
  const params = { _meta, name: "list_docs" };
  assert.equal((await payload(rpc("tools/call", params, callHeaders))).error.code, -32020);
  assert.equal((await payload(rpc("ping", {}, { "MCP-Protocol-Version": "unknown" }))).error.code, -32022);
  assert.equal(requests.length, 0);
  callHeaders["Mcp-Name"] = "list_docs";
  assert.deepEqual((await payload(rpc("tools/call", params, callHeaders))).result.structuredContent, { files: [] });
});

test("tool allowlist derives trusted document routes and only permits freshly staged edits", async t => {
  const { env, request, requests, send, rpc, call } = await fixture(t);
  const listed = await payload(rpc("tools/list"));
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ["list_docs", "search_docs", "read_file"]);
  const path = "notes/中文 & ?#%.md";
  const edit = { path, content: "Proposed", version: 1 };
  assert.equal((await payload(call("write_file", edit))).error.code, -32602);
  assert.equal((await payload(call("read_file", { path: "../other" }))).result.isError, true);
  assert.equal((await payload(call("list_docs", { space: crypto.randomUUID() }))).result.isError, true);
  assert.equal(requests.length, 0);
  const read = await payload(call("read_file", { path }));
  assert.deepEqual(read.result.structuredContent, { path, content: "Published", version: 1 });
  assert.deepEqual(JSON.parse(read.result.content[0].text), read.result.structuredContent);
  const query = "x&runId=secret";
  await payload(call("search_docs", { query }));
  assert.deepEqual([...new URL(requests.at(-1)!.url).searchParams], [["q", query]]);
  env.MCP_ALLOW_WRITE = "true";
  for (const name of ["approve", "commit_staging", "delete_file", "restore", "fetch"]) {
    assert.equal((await payload(call(name, edit))).error.code, -32602);
  }
  for (const args of [{ ...edit, runId: "caller" }, { ...edit, content: null }, { ...edit, version: -1 }]) {
    assert.equal((await payload(call("write_file", args))).result.isError, true);
  }
  await mcp(request({ jsonrpc: "2.0", method: "tools/call", params: { name: "write_file", arguments: edit } }), env, send);
  assert.equal(requests.length, 2);
  const runs = new Set();
  for (let i = 0; i < 2; i++) {
    const staged = (await payload(call("write_file", edit))).result.structuredContent;
    assert.match(String(staged.runId), /^mcp-[0-9a-f-]{36}$/);
    assert.equal(staged.status, "pending-review");
    assert.equal(staged.staged, true);
    runs.add(staged.runId);
    const proposal = requests.at(-1)!;
    assert.equal(new URL(proposal.url).pathname, "/internal/mcp/stage");
    assert.deepEqual(await proposal.json(), { ...edit, runId: staged.runId });
  }
  assert.equal(runs.size, 2);
  const conflict = await payload(call("write_file", edit, async () => new Response(null, { status: 409 })));
  assert.equal(conflict.result.isError, true);
});

test("backup exports once per UTC date, retains only a bounded set of archives and skips deleted spaces", async t => {
  const { env, db, bucket, space, requests, send } = await fixture(t);
  const prefix = "spaces/" + space + "/backups/";
  const preserved = ["spaces/" + space + "/assets/a", prefix + "README", "spaces/other/backups/2000-01-01.json"];
  for (const key of [...preserved, prefix + "2000-01-01.json", prefix + "2000-01-02.json"]) await bucket.put(key, "old");
  env.BACKUP_SPACE_ID = space;
  env.BACKUP_RETENTION = "0";
  await assert.rejects(backup(env, send), /Invalid backup/);
  env.BACKUP_RETENTION = "2";
  await backup(env, send);
  await backup(env, send);
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).pathname, "/api/spaces/" + space + "/docs/export");
  const current = prefix + new Date().toISOString().slice(0, 10) + ".json";
  const keys = (await bucket.list()).objects.map(o => o.key);
  assert.deepEqual(keys, [...preserved, prefix + "2000-01-02.json", current].sort());
  assert.equal((await bucket.get(current))?.httpMetadata?.contentType, "application/json");
  assert.deepEqual(await (await bucket.get(current))?.json(), { files: [{ path: "a.md", content: "Published" }] });
  await db.prepare("DELETE FROM spaces").run();
  await bucket.delete(current);
  await backup(env, send);
  assert.equal(requests.length, 1);
  assert.equal(await bucket.head(current), null);
});

test("R2 multipart backup streams variable chunks and aborts on an interrupted export", async t => {
  const { env, bucket, space } = await fixture(t);
  env.BACKUP_SPACE_ID = space;
  const data = new TextEncoder().encode(JSON.stringify({ files: [{ content: "x".repeat(8 * 1024 * 1024) }] }));
  function stream(fail: boolean): SendToSpace {
    return async () => {
      let offset = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= data.length) {
            if (fail) throw new Error("Interrupted stream");
            return controller.close();
          }
          const chunk = data.subarray(offset, offset + 180003);
          offset += chunk.length;
          controller.enqueue(chunk);
        },
      }, { highWaterMark: 0 });
      return new Response(body, { headers: { "content-type": "application/json; charset=utf-8" } });
    };
  }
  await assert.rejects(backup(env, stream(true)), /Interrupted/);
  assert.equal((await bucket.list()).objects.length, 0);
  await backup(env, stream(false));
  const [snapshot] = (await bucket.list()).objects;
  assert.equal(snapshot.size, data.length);
  const saved = await bucket.get(snapshot.key);
  assert.ok(saved);
  assert.ok(Buffer.from(await saved.arrayBuffer()).equals(data));
});

test("deletion during export or R2 commit cannot leave an orphan snapshot", async t => {
  const { env, space, db, bucket, owner, send } = await fixture(t);
  env.BACKUP_SPACE_ID = space;
  const remove = () => db.prepare("DELETE FROM spaces").run();
  await backup(env, async (id, request) => {
    await remove();
    return send(id, request);
  });
  assert.equal((await bucket.list()).objects.length, 0);
  await db.prepare("INSERT INTO spaces VALUES(?,?)").bind(space, owner).run();
  const delayed = Object.create(bucket);
  delayed.head = bucket.head.bind(bucket);
  delayed.delete = bucket.delete.bind(bucket);
  delayed.put = async (key: string, value: Uint8Array, options: R2PutOptions) => {
    await remove();
    return bucket.put(key, value, options);
  };
  await backup({ ...env, BUCKET: delayed }, send);
  assert.equal((await bucket.list()).objects.length, 0);
});
