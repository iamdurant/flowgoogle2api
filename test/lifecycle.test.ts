import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { config } from "../src/config.js";
import { LogStore } from "../src/logs.js";
import { Semaphore } from "../src/semaphore.js";
import { getImage, saveImage, sweepDisk, sweepExpired } from "../src/store.js";

const root = await mkdtemp(path.join(tmpdir(), "flow-lifecycle-"));
after(() => rm(root, { recursive: true, force: true }));
config.logsFile = path.join(root, "log.jsonl");
config.imageDir = path.join(root, "images");
config.imageTtlMs = 60000;

test("a cancelled waiter leaves immediately and releases are idempotent", async () => {
  const gate = new Semaphore(1, 2);
  const release = await gate.acquire(1000);
  const controller = new AbortController();
  const cancelled = gate.acquire(1000, controller.signal);
  const next = gate.acquire(1000);
  await assert.rejects(gate.acquire(1000), /queue full/);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(gate.stats().waiting, 1);
  const last = gate.acquire(1000);
  release();
  release();
  assert.deepEqual(gate.stats(), { limit: 1, active: 1, waiting: 1 });
  (await next)();
  (await last)();
  await assert.rejects(gate.acquire(1000, controller.signal), { name: "AbortError" });
  assert.deepEqual(gate.stats(), { limit: 1, active: 0, waiting: 0 });
});

test("queue timeout and zero queue limit do not consume permits", async () => {
  for (const limit of [0, 1]) {
    const gate = new Semaphore(1, limit);
    const release = await gate.acquire(10);
    await assert.rejects(gate.acquire(5), limit ? /concurrency limit/ : /queue full/);
    assert.deepEqual(gate.stats(), { limit: 1, active: 1, waiting: 0 });
    release();
  }
});

test("log batches preserve missing final newline, ordering and delete boundaries", async () => {
  const entry = { prompt: "test", model: "example", aspect: "1:1", ok: true, at: 123, ms: 5 };
  const old = { ...entry, id: "id-a" };
  await writeFile(config.logsFile, JSON.stringify(old));
  const store = new LogStore();
  store.load();
  const batch = Array.from({ length: 600 }, (_, i) => store.add({ ...entry, at: i }));
  await store.flush();
  const records = async () => (await readFile(config.logsFile, "utf8")).trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(await records(), [old, ...batch]);
  const added = store.add(entry);
  store.remove([old.id]);
  const last = store.add({ ...entry, prompt: "\ud800" });
  await store.flush();
  assert.deepEqual(await records(), [...batch, added, last]);
  assert.equal(last.prompt, "\ud800");
});

test("disk recovery restores remaining TTL and cleans only owned files", async () => {
  await mkdir(config.imageDir);
  const now = Date.now();
  const fresh = await saveImage(Buffer.from("fresh"), "image/png");
  const id = randomUUID();
  const restored = path.join(config.imageDir, id + ".jpg");
  const expired = path.join(config.imageDir, randomUUID() + ".png");
  const partial = path.join(config.imageDir, randomUUID() + ".webp.part");
  const unrelated = path.join(config.imageDir, "sample.png");
  for (const file of [restored, expired, partial, unrelated]) {
    await writeFile(file, "data");
    const time = new Date(now - (file === restored ? 30000 : 90000));
    await utimes(file, time, time);
  }
  await sweepDisk();
  assert.equal(getImage(id)?.contentType, "image/jpeg");
  assert.equal(await readFile(unrelated, "utf8"), "data");
  for (const file of [expired, partial]) await assert.rejects(readFile(file), { code: "ENOENT" });
  await sweepExpired(now + 40000);
  assert.equal(getImage(id), null);
  await assert.rejects(readFile(restored), { code: "ENOENT" });
  assert(getImage(fresh.id));
});
