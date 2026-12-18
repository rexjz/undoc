import type { Env } from "./env.ts";
import { HttpError, json, readBytes, requireMethod } from "./http.ts";
import { roleFor } from "./spaces.ts";

const maxSize = 10 * 1024 * 1024;

function imageType(bytes: Uint8Array) {
  const startsWith = (...magic: number[]) => magic.every((byte, i) => byte === bytes[i]);
  if (startsWith(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
  if (startsWith(255, 216, 255)) return "image/jpeg";
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (/^GIF8[79]a/.test(header)) return "image/gif";
  if (header.startsWith("RIFF") && header.endsWith("WEBP") && header.length === 12) return "image/webp";
}

export async function upload(request: Request, env: Env, space: string, userId: string) {
  requireMethod(request, "POST");
  const name = new URL(request.url).searchParams.get("name")?.trim();
  if (!name || name.length > 200 || /[\\/\x00-\x1f\x7f]/.test(name)) {
    throw new HttpError(400, "Invalid attachment name");
  }
  const data = await readBytes(request, maxSize);
  if (!data.byteLength) throw new HttpError(400, "Empty attachment");
  const id = crypto.randomUUID();
  const key = `spaces/${space}/assets/${id}`;
  await env.BUCKET.put(key, data, {
    customMetadata: { filename: encodeURIComponent(name), image: imageType(data) ?? "" }
  });
  // A space deletion or membership change can race a long upload.
  const role = await roleFor(env.DB, space, userId);
  if (!role || role === "viewer") {
    await env.BUCKET.delete(key);
    throw new HttpError(403, "Upload permission revoked");
  }
  return json({ url: `/api/spaces/${space}/assets/${id}` });
}

export async function download(request: Request, bucket: R2Bucket, space: string, id: string) {
  requireMethod(request, "GET");
  const object = await bucket.get(`spaces/${space}/assets/${id}`);
  if (!object) throw new HttpError(404, "Attachment not found");
  const { filename = "download", image } = object.customMetadata ?? {};
  const inline = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(image);
  return new Response(object.body, { headers: {
    "Content-Type": inline ? image : "application/octet-stream",
    "Content-Length": String(object.size),
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${filename.replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16))}`,
    "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
  } });
}
