import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { json } from "node:stream/consumers";
import { after, test } from "node:test";
import { accountPool } from "../src/accounts.js";
import { config } from "../src/config.js";
import { readEdit } from "../src/edit-images.js";
import { downloadImage } from "../src/flow/client.js";
import { BrowserHub } from "../src/google/browser.js";
import { imageResponse } from "../src/image-response.js";
import { logStore } from "../src/logs.js";
import { getImage } from "../src/store.js";

const root = await mkdtemp(path.join(tmpdir(), "flow-test-"));
after(() => rm(root, { recursive: true, force: true }));
Object.assign(config, {
  logsFile: path.join(root, "logs.jsonl"), imageDir: path.join(root, "images"),
  imageTtlMs: 60000, publicBaseUrl: "http://localhost", proxyUrl: "", chromeCdpUrl: "", tabIdleMs: 1000,
});

test("streamed JSON preserves order, escaping, and base64 padding across chunks", async () => {
  const prompt = '"line\n\\\u4e2d\u6587';
  const images = [0, 49152, 49153, 98306].map((n) => ({ buffer: Buffer.alloc(n, 255), contentType: "image/png" }));
  const stream = await imageResponse(images, prompt, "b64_json");
  assert(stream instanceof Readable);
  const response = await json(stream) as any;
  assert.deepEqual(response.data, images.map(({ buffer }) => ({ b64_json: buffer.toString("base64"), revised_prompt: prompt })));
});

test("hosted image URLs are published in input order after writes finish", async () => {
  const images = ["image/jpeg", "image/webp"].map((contentType) => ({ buffer: Buffer.from(contentType), contentType }));
  const result = await imageResponse(images, "test", "url");
  assert(!(result instanceof Readable));
  for (const [i, { url }] of result.data.entries()) {
    const entry = getImage(path.parse(url).name);
    assert(entry);
    assert.equal(entry.contentType, images[i].contentType);
    assert.deepEqual(await readFile(entry.file), images[i].buffer);
  }
});

test("limit downloads for both chunked and fixed length responses", async (t) => {
  const server = createServer((req, res) => {
    if (req.url === "/fixed") res.setHeader("Content-Length", 6);
    if (req.url === "/missing") res.statusCode = 404;
    res.write("abc");
    res.end("def");
  }).listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  for (const route of ["/fixed", "/chunked"]) {
    assert.equal((await downloadImage(base + route, 6)).data.toString(), "abcdef");
    await assert.rejects(downloadImage(base + route, 5), /size limit/);
  }
  await assert.rejects(downloadImage(base + "/missing"), /404/);
});

test("JSON edits release the encoded body and enforce input limits", async () => {
  const image = "data:image/jpeg;base64,YWJj";
  const request = (images: string[]) => ({ body: { images, prompt: "sample" }, isMultipart: () => false }) as any;
  const req = request([image]);
  const edit = await readEdit(req);
  assert.equal(req.body, undefined);
  assert.equal(edit.images[0].data.toString(), "abc");
  assert.equal(edit.fields.prompt, "sample");
  await assert.rejects(readEdit(request(Array(5).fill(image))), /max 4/);
  const big = "data:image/png;base64," + "A".repeat(14 * 1024 * 1024);
  await assert.rejects(readEdit(request([big, big])), /20MB/);
});

test("log tail keeps last 5000 valid lines including split UTF-8 and no final newline", async () => {
  const prompt = "\u4e2d\u6587".repeat(60000);
  const lines = Array.from({ length: 5004 }, (_, i) => JSON.stringify({ id: `id-${i.toString(36)}` }));
  lines.push("broken", JSON.stringify({ id: "id-zzzz", prompt }));
  await writeFile(config.logsFile, lines.join("\n"));
  logStore.load();
  assert.equal(logStore.page(1, 10).total, 5000);
  assert.equal(logStore.page(1, 10).items[0].prompt, prompt);
  assert.equal(logStore.page(50, 100).items.at(-1)?.id, "id-5");
  const entry = { at: 1, ok: true, prompt: "x", model: "test", aspect: "1:1", ms: 10 };
  const added = logStore.add(entry);
  assert(added.id.endsWith("-10000"));
  logStore.clear();
  const final = logStore.add(entry);
  await logStore.flush();
  assert.deepEqual(JSON.parse(await readFile(config.logsFile, "utf8")), final);
});

test("concurrent browser launches share one start and recover from failure", async () => {
  const hub = new BrowserHub() as any;
  let calls = 0;
  hub.startBrowser = async () => {
    if (++calls === 1) throw new Error("start failed");
    return {};
  };
  await assert.rejects(hub.launch(), /start failed/);
  const [a, b] = await Promise.all([hub.launch(), hub.launch()]);
  assert.equal(calls, 2);
  assert.equal(a, b);
});

test("only idle local tabs are closed; queues do not hold the previous result", async (t) => {
  const hub = new BrowserHub() as any;
  const closed: number[] = [];
  const workers = [0, 1, 2].map((i) => ({
    page: { close: async () => closed.push(i), isClosed: () => false },
    pending: i === 1 ? 1 : 0, lastUsed: i === 2 ? Date.now() : 0, queue: Promise.resolve(),
  }));
  hub.slots.set("test", { workers });
  const busy = t.mock.method(accountPool, "inflightOf", () => 1);
  await hub.closeIdleTabs();
  assert.deepEqual(closed, []);
  busy.mock.restore();
  await hub.closeIdleTabs();
  assert.deepEqual(closed, [0]);
  const result = await hub.run({ id: "test" }, 2, async () => Buffer.alloc(1024));
  assert.equal(result.length, 1024);
  assert.equal(await workers[2].queue, undefined);
  assert.equal(workers[2].pending, 0);
});
