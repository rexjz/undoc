import type { Env } from "./env.ts";
import { HttpError, ok } from "./http.ts";
import { closeExpired } from "./sockets.ts";

export type SendToSpace = (id: string, request: Request) => Promise<Response>;

interface Job {
  space_id: string;
  owner_id: string;
}

async function clean(env: Env, send: SendToSpace, job: Job) {
  const { space_id: id, owner_id: owner } = job;
  await env.DB.prepare("UPDATE space_cleanup SET attempted_at = ? WHERE space_id = ?")
    .bind(Date.now(), id).run();
  const result = await send(id, new Request("https://undoc.internal/internal/destroy", {
    method: "DELETE",
    headers: { "x-undoc-space": id, "x-undoc-user": owner, "x-undoc-role": "owner" },
  }));
  if (!result.ok) throw new Error("Space reset failed");
  // Always request the first remaining page, so continuation tokens cannot skip deleted keys.
  // Bound subrequests and resume in the next scheduled sweep for very large spaces.
  for (let page = 0; page < 16; page++) {
    const batch = await env.BUCKET.list({ prefix: `spaces/${id}/`, limit: 1000 });
    if (batch.objects.length) await env.BUCKET.delete(batch.objects.map(object => object.key));
    if (!batch.truncated) {
      await env.DB.prepare("DELETE FROM space_cleanup WHERE space_id = ?").bind(id).run();
      return;
    }
  }
  throw new Error("Cleanup requires another sweep");
}

export async function deleteSpace(env: Env, send: SendToSpace, id: string, userId: string) {
  await env.DB.prepare("DELETE FROM spaces WHERE id = ? AND owner_id = ?").bind(id, userId).run();
  const job = await env.DB.prepare("SELECT * FROM space_cleanup WHERE space_id = ? AND owner_id = ?")
    .bind(id, userId).first<Job>();
  if (!job) throw new HttpError(404, "Space not found");
  try {
    await clean(env, send, job);
  } catch {
    throw new HttpError(503, "Space removed. Storage cleanup queued for retry.");
  }
  return ok();
}

export async function sweep(env: Env, send: SendToSpace) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM auth_attempts WHERE expires_at <= ?").bind(now),
  ]);
  await closeExpired(env.DB, send);
  const jobs = await env.DB.prepare("SELECT * FROM space_cleanup ORDER BY attempted_at LIMIT 10").all<Job>();
  let failed = 0;
  for (const job of jobs.results) {
    try {
      await clean(env, send, job);
    } catch {
      failed++;
    }
  }
  if (failed) throw new Error(`${failed} space cleanup jobs remain queued`);
}
