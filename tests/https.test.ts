import assert from "node:assert/strict";
import { test } from "node:test";
import type { Env } from "../src/worker/env.ts";
import { serve } from "../src/worker/transport.ts";

const unused = new Proxy({} as Env, { get: (_, key) => assert.fail("Unexpected binding " + String(key)) });
const noDispatch = async () => assert.fail("Unexpected Durable Object request");
const hsts = "strict-transport-security";

test("HTTP reads redirect to a fixed HTTPS origin before asset, API or MCP routing", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const path of ["/", "/assets/app.js", "/notes/a%2Fb?name=a+b&name=%26", "/api/me",
      "/api/mcp", "/agents/space-do/id", "/internal", "//evil.test/path?next=https://evil.test"]) {
      const request = new Request("http://UNDOC.sh:8080" + path, {
        method, headers: { host: "evil.test", "x-forwarded-host": "evil.test", "x-forwarded-proto": "https" },
      });
      const response = await serve(request, unused, noDispatch);
      assert.equal(response.status, 308);
      assert.equal(response.headers.get("location"), "https://undoc.sh" + path);
      assert.equal(response.headers.get(hsts), null);
      assert.equal(response.body, null);
    }
  }
});

test("HTTP writes and upgrades are refused without reading the body or using bindings", async () => {
  const requests = [
    ...[["POST", "/api/login"], ["POST", "/api/register"], ["POST", "/api/mcp"], ["POST", "/"],
      ["PUT", "/api/spaces/id/docs/file"], ["PATCH", "/api/me"], ["DELETE", "/api/spaces/id"]]
      .map(([method, path]) => new Request("http://undoc.sh" + path, {
        method, headers: { origin: "http://undoc.sh" }, body: "{}",
      })),
    new Request("http://undoc.sh/api/me", { method: "OPTIONS" }),
    new Request("http://undoc.sh/agents/space-do/id", { headers: { upgrade: "WebSocket" } }),
    new Request("http://undoc.sh/api/spaces/id/docs/ws", { headers: { upgrade: "websocket" } }),
    new Request("ws://undoc.sh/agents/space-do/id"),
  ];
  for (const request of requests) {
    const response = await serve(request, unused, noDispatch);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
    for (const name of [hsts, "location", "set-cookie"]) assert.equal(response.headers.get(name), null);
    assert.equal(request.bodyUsed, false);
    assert.ok(!request.body?.locked);
  }
});

test("only undoc.sh gets transport enforcement and HSTS", async () => {
  for (const host of ["localhost:8787", "127.0.0.1:8787", "[::1]:8787", "sub.undoc.sh", "undoc.sh.example"]) {
    for (const protocol of ["http:", "https:"]) {
      const origin = protocol + "//" + host;
      const response = await serve(new Request(origin + "/api/me", { headers: { origin } }), {} as Env, noDispatch);
      assert.deepEqual(await response.json(), { user: null });
      assert.equal(response.headers.get(hsts), null);
    }
  }
});
