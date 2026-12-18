import type { SendToSpace } from "./cleanup.ts";
import { HttpError } from "./http.ts";

export async function trackSocket(db: D1Database, space: string, hash: string, role: string) {
  const found = await db.prepare(`INSERT INTO socket_sessions(token_hash, space_id, user_id, expires_at)
    SELECT token_hash, space_id, user_id, expires_at FROM sessions JOIN space_access USING(user_id)
    WHERE token_hash = ? AND space_id = ? AND role = ? AND expires_at > ?
    ON CONFLICT(token_hash,space_id) DO UPDATE SET expires_at=excluded.expires_at
    WHERE socket_sessions.expires_at > 0 RETURNING space_id`)
    .bind(hash, space, role, Date.now()).first();
  if (!found) throw new HttpError(403, "Session or membership changed");
}

export async function revokeSockets(send: SendToSpace, space: string, user: string, hash?: string) {
  const headers = new Headers({ "x-undoc-space": space, "x-undoc-user": user });
  if (hash) headers.set("x-undoc-session", hash);
  const result = await send(space, new Request("https://undoc.internal/internal/revoke", {
    method: "DELETE", headers,
  }));
  if (!result.ok) throw new HttpError(503, "Socket closure failed");
}

export async function closeExpired(db: D1Database, send: SendToSpace, hash?: string) {
  const filter = hash ? "token_hash = ? AND expires_at = 0" : "expires_at <= ?";
  const jobs = await db.prepare(`SELECT * FROM socket_sessions WHERE ${filter} ORDER BY expires_at LIMIT 100`)
    .bind(hash ?? Date.now()).all<{ token_hash: string; user_id: string; space_id: string }>();
  // Keep fan-out bounded. A failed closure stays queued for the scheduled sweep.
  for (let i = 0; i < jobs.results.length; i += 5) {
    await Promise.allSettled(jobs.results.slice(i, i + 5).map(async job => {
      await revokeSockets(send, job.space_id, job.user_id, job.token_hash);
      await db.prepare("DELETE FROM socket_sessions WHERE token_hash = ? AND space_id = ? AND expires_at <= ?")
        .bind(job.token_hash, job.space_id, Date.now()).run();
    }));
  }
}
