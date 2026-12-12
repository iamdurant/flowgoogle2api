import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";

type Entry = { file: string; expires: number; contentType: string };

const entries = new Map<string, Entry>();

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export async function saveImage(data: Buffer, contentType: string) {
  const id = randomUUID();
  const ext = EXT[contentType] || "png";
  const file = path.resolve(config.imageDir, id + "." + ext);
  try {
    await fs.writeFile(file, data);
  } catch (err: any) {
    if (err.code !== "ENOENT") throw err;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  }
  entries.set(id, { file, expires: Date.now() + config.imageTtlMs, contentType });
  return { id, file, ext };
}

export function getImage(id: string): Entry | null {
  const e = entries.get(id);
  if (!e) return null;
  if (e.expires < Date.now()) {
    entries.delete(id);
    void fs.unlink(e.file).catch(() => {});
    return null;
  }
  return e;
}

export function publicUrl(id: string, ext: string): string {
  const base = config.publicBaseUrl || "http://127.0.0.1:" + config.port;
  return base.replace(/\/$/, "") + "/images/" + id + "." + ext;
}

/** Remove images left on disk by a previous run (they are not in the map). */
export async function sweepDisk() {
  const dir = path.resolve(config.imageDir);
  await fs.mkdir(dir, { recursive: true });
  const now = Date.now();
  for await (const { name } of await fs.opendir(dir)) {
    const file = path.join(dir, name);
    try {
      const st = await fs.stat(file);
      if (st.isFile() && now - st.mtimeMs > config.imageTtlMs) await fs.unlink(file);
    } catch {}
  }
}

export function sweeper() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const now = Date.now();
    for (const [id, e] of entries) {
      // Entries are inserted at write completion and share the same TTL.
      if (e.expires >= now) break;
      entries.delete(id);
      await fs.unlink(e.file).catch(() => {});
    }
    running = false;
  };
  setInterval(tick, 60_000).unref();
}
