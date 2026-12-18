// Run only against a local Wrangler server using disposable D1/R2 state.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import WebSocket from "ws";

const origin = "http://127.0.0.1:" + Number(process.env.TEST_PORT ?? 8787);

async function call(path, cookie = "", method = "GET", data, status = 200, headers = {}) {
  const res = await fetch(origin + path, {
    method, headers: { cookie, origin, "content-type": "application/json", ...headers },
    body: typeof data === "string" ? data : JSON.stringify(data),
    redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  assert.equal(res.status, status, method + " " + path + " returned " + res.status);
  return res;
}

async function register() {
  const email = crypto.randomUUID() + "@example.org";
  const signup = await call("/api/register", "", "POST", { email, password: crypto.randomUUID() });
  const cookie = signup.headers.get("set-cookie").split(";")[0];
  return { email, cookie };
}

function expectEvent(socket, name, description) {
  return once(socket, name, { signal: AbortSignal.timeout(8000) })
    .catch(error => { throw new Error("Missing " + description, { cause: error }); });
}

// Wrangler can keep the proxied TCP connection open after forwarding a valid
// WebSocket close frame. Assert the peer's policy code directly with pinned ws.
async function revoked(socket, reason) {
  const [code] = await expectEvent(socket._receiver, "conclude", reason);
  socket.terminate();
  assert.equal(code, 1008);
}

async function connect(t, path, cookie, site = origin, denied) {
  const socket = new WebSocket(origin.replace("http:", "ws:") + path, {
    origin: site, headers: { cookie }, handshakeTimeout: 5_000,
  });
  t.after(() => socket.terminate());
  if (denied) {
    const [error] = await once(socket, "error");
    assert.match(error.message, new RegExp("response: " + denied));
  } else {
    await once(socket, "open");
  }
  return socket;
}

test("Wrangler D1 + R2 + SpaceDO isolate sockets and revoke live access", { timeout: 30000 }, async t => {
  const owner = (await register()).cookie;
  const { email, cookie } = await register();
  const { space: { id } } = await (await call("/api/spaces", owner, "POST", { name: "Disposable" })).json();
  const space = "/api/spaces/" + id;
  const chat = "/agents/space-do/" + id;
  const docs = space + "/docs/";
  try {
    await call(space + "/members", owner, "POST", { email, role: "viewer" });
    await connect(t, docs + "ws", cookie, "https://other.test", 403);
    await connect(t, docs + "ws", "", origin, 401);
    await connect(t, chat, cookie, origin, 403);
    const observer = await connect(t, docs + "ws", cookie);
    const changed = expectEvent(observer, "message", "document notification");
    const file = { path: "test.md", version: 0, content: "OK" };
    await call(docs + "file", cookie, "PUT", file, 403, { "x-undoc-role": "owner" });
    await call(docs + "file", owner, "PUT", file);
    assert.deepEqual(JSON.parse((await changed)[0].toString()), { type: "docs-changed" });
    await call(docs + "file", owner, "PUT", file, 409);
    const saved = await (await call(docs + "file?path=test.md", cookie)).json();
    assert.equal(saved.content, file.content);
    const { url } = await (await call(space + "/assets?name=x.html", owner, "POST", "<script></script>")).json();
    const asset = await call(url, cookie);
    assert.match(asset.headers.get("content-disposition"), /^attachment;/);
    assert.equal(await asset.text(), "<script></script>");
    await call(space + "/members", owner, "POST", { email, role: "editor" });
    await call(chat + "/sessions", cookie);
    const editor = await connect(t, chat, cookie);
    const closure = Promise.all([revoked(editor, "chat close on demotion"),
      revoked(observer, "observer close on demotion")]);
    await call(space + "/members", owner, "POST", { email, role: "viewer" });
    await closure;
    await call(space + "/members?email=" + encodeURIComponent(email), owner, "DELETE");
    await call(url, cookie, "GET", undefined, 404);
    await call(space + "/members", owner, "POST", { email, role: "editor" });
    const live = await connect(t, chat, cookie);
    const logout = revoked(live, "chat close on logout");
    await call("/api/logout", cookie, "POST");
    await logout;
    await call("/api/spaces", cookie, "GET", undefined, 401);
  } finally {
    await call(space, owner, "DELETE");
    await call(docs + "tree", owner, "GET", undefined, 404);
    await call("/api/logout", owner, "POST");
  }
});
