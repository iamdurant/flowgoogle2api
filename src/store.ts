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
const TYPES = new Map(Object.entries(EXT).map(([mime, ext]) => [ext, mime]));
const IMAGE_NAME = /^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.(png|jpg|webp)$/;

export async function saveImage(data: Buffer, contentType: string) {
  const id = randomUUID();
  const ext = EXT[contentType.split(";")[0].trim().toLowerCase()] || "png";
  const file = path.resolve(config.imageDir, id + "." + ext);
  const tmp = file + ".part";
  try {
    try {
      await fs.writeFile(tmp, data);
    } catch (err: any) {
      if (err.code !== "ENOENT") throw err;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(tmp, data);
    }
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
  entries.set(id, { file, expires: Date.now() + config.imageTtlMs, contentType });
  return { id, file, ext };
}

export function getImage(id: string): Entry | null {
  const e = entries.get(id);
  if (!e) return null;
  if (e.expires <= Date.now()) {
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

/** Recover complete images without extending their original TTL. */
export async function sweepDisk() {
  const dir = path.resolve(config.imageDir);
  await fs.mkdir(dir, { recursive: true });
  const started = Date.now();
  async function restore(name: string) {
    const partial = name.endsWith(".part");
    const match = IMAGE_NAME.exec(partial ? name.slice(0, -5) : name);
    if (!match || entries.has(match[1])) return;
    const [, id, ext] = match;
    const file = path.join(dir, name);
    try {
      const st = await fs.lstat(file);
      if (!st.isFile() || entries.has(id)) return;
      const expires = st.mtimeMs + config.imageTtlMs;
      if (partial) {
        if (st.mtimeMs < started) await fs.unlink(file);
      } else if (expires <= Date.now()) {
        await fs.unlink(file);
      } else {
        entries.set(id, { file, expires, contentType: TYPES.get(ext)! });
      }
    } catch (err: any) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  const batch: string[] = [];
  for await (const entry of await fs.opendir(dir)) {
    if (!entry.isFile()) continue;
    batch.push(entry.name);
    if (batch.length === 32) await Promise.all(batch.splice(0).map(restore));
  }
  await Promise.all(batch.map(restore));
}

export async function sweepExpired(now = Date.now()) {
  // Recovered entries are in directory order, not expiration order.
  for (const [id, e] of entries) {
    if (e.expires > now) continue;
    entries.delete(id);
    await fs.unlink(e.file).catch(() => {});
  }
}

export function sweeper() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sweepExpired();
    } finally {
      running = false;
    }
  };
  setInterval(tick, 60_000).unref();
}
