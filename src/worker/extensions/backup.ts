import type { Env } from "../env.ts";
import type { SendToSpace } from "../cleanup.ts";
import { documentRequest, isId, ownerOf } from "./scope.ts";

const partSize = 8 * 1024 * 1024;
const metadata = { httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" } };

// The DO streams a pinned revision without a Content-Length. R2 requires known
// lengths, so use a single reusable part buffer and publish only after EOF.
async function archive(bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>,
  stillOwned: () => Promise<boolean>) {
  const reader = body.getReader();
  const buffer = new Uint8Array(partSize);
  const parts: R2UploadedPart[] = [];
  let upload: R2MultipartUpload | undefined;
  let used = 0;
  let complete = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.length) {
        if (used === partSize) {
          if (parts.length >= 127) throw new Error("Backup exceeds 1 GiB");
          upload ??= await bucket.createMultipartUpload(key, metadata);
          parts.push(await upload.uploadPart(parts.length + 1, buffer));
          used = 0;
        }
        const length = Math.min(partSize - used, value.length - offset);
        buffer.set(value.subarray(offset, offset + length), used);
        offset += length;
        used += length;
      }
    }
    if (!used) throw new Error("Empty document export");
    if (!await stillOwned()) return false;
    const tail = buffer.subarray(0, used);
    if (upload) {
      parts.push(await upload.uploadPart(parts.length + 1, tail));
      await upload.complete(parts);
    } else {
      await bucket.put(key, tail, metadata);
    }
    complete = true;
    return true;
  } finally {
    if (!complete) {
      await reader.cancel().catch(() => {});
      await upload?.abort();
    }
    reader.releaseLock();
  }
}

async function prune(bucket: R2Bucket, prefix: string, retention: number) {
  // R2 lists keys in lexical order. ISO dates sort oldest first. Only manage
  // our own daily snapshots, even if other objects appear under this prefix.
  let cursor: string | undefined;
  const recent: string[] = [];
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    for (const { key } of page.objects) {
      if (/^\d{4}-\d{2}-\d{2}\.json$/.test(key.slice(prefix.length))) recent.push(key);
    }
    if (recent.length > retention) await bucket.delete(recent.splice(0, recent.length - retention));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function backup(env: Env, send: SendToSpace): Promise<void> {
  const space = env.BACKUP_SPACE_ID;
  if (!space) return;
  const count = env.BACKUP_RETENTION ?? "7";
  if (!isId(space) || !/^([1-9]|[12]\d|30)$/.test(count)) throw new Error("Invalid backup configuration");
  const owner = await ownerOf(env.DB, space);
  if (!owner) return;
  const prefix = `spaces/${space}/backups/`;
  const key = prefix + new Date().toISOString().slice(0, 10) + ".json";
  const bucket = env.BUCKET;
  if (!await bucket.head(key)) {
    const response = await send(space, documentRequest(space, owner, "export"));
    if (response.status !== 200 || !response.body || response.headers.get("content-type")?.split(";")[0] !== "application/json") {
      await response.body?.cancel();
      throw new Error("Document export failed");
    }
    const stillOwned = async () => await ownerOf(env.DB, space) === owner;
    if (!await archive(bucket, key, response.body, stillOwned)) return;
    // Deletion may have already swept the prefix during the R2 commit.
    let keep = false;
    try {
      keep = await stillOwned();
    } finally {
      if (!keep) await bucket.delete(key);
    }
    if (!keep) return;
  }
  await prune(bucket, prefix, Number(count));
}
