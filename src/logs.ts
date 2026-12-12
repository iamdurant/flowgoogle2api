import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

export type LogEntry = {
  id: string;
  at: number;
  ms: number;
  ok: boolean;
  model: string;
  aspect: string;
  resolution?: "1k" | "2k" | "mixed";
  n?: number;
  prompt: string;
  kind?: "generate" | "edit" | "chat";
  error?: string;
  account?: string;
  format?: string;
  bytes?: number;
};

const MAX_ENTRIES = 5000;
const BATCH_SIZE = 256;
const BATCH_CHARS = 128 * 1024;

// A short trim()/slice() can otherwise pin the entire request or error string
// for the lifetime of a log entry. Preserve even unpaired UTF-16 code units.
function detached(text: string) {
  return Buffer.from(text, "utf16le").toString("utf16le");
}

// Read from the end so startup cost depends on the visible history, not the
// age of the service. Reassemble bytes before decoding split UTF-8 characters.
function readTail(fd: number) {
  const items: LogEntry[] = [];
  const fragments: Buffer[] = [];
  let position = fs.fstatSync(fd).size;
  while (position > 0 && items.length < MAX_ENTRIES) {
    const block = Buffer.allocUnsafe(Math.min(128 * 1024, position));
    position -= block.length;
    if (fs.readSync(fd, block, 0, block.length, position) !== block.length) break;
    let end = block.length;
    while (end > 0 && items.length < MAX_ENTRIES) {
      const newline = block.lastIndexOf(10, end - 1);
      const part = block.subarray(newline + 1, end);
      if (newline < 0 && position > 0) {
        fragments.push(part);
        break;
      }
      end = newline;
      const line = fragments.length ? Buffer.concat([part, ...fragments.reverse()]) : part;
      fragments.length = 0;
      if (!line.length) continue;
      try {
        const item = JSON.parse(line.toString());
        if (item) items.push(item);
      } catch { /* skip malformed or partially written records */ }
    }
  }
  return items.reverse();
}

export class LogStore {
  private items: LogEntry[] = [];
  private seq = 0;
  private writes = Promise.resolve();
  private pending?: { items: LogEntry[]; chars: number };
  private needsNewline = false;

  load() {
    const file = path.resolve(config.logsFile);
    try {
      const fd = fs.openSync(file, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const lastByte = Buffer.alloc(1);
        if (size) fs.readSync(fd, lastByte, 0, 1, size - 1);
        this.needsNewline = size > 0 && lastByte[0] !== 10;
        this.items = readTail(fd);
      } finally {
        fs.closeSync(fd);
      }
      const last = this.items[this.items.length - 1];
      if (last) this.seq = parseInt(String(last.id).split("-")[1], 36) || 0;
    } catch {
      /* a broken log file must not stop the service */
    }
  }

  add(entry: Omit<LogEntry, "id">) {
    const item: LogEntry = { id: Date.now().toString(36) + "-" + (++this.seq).toString(36), ...entry };
    item.prompt = detached(item.prompt);
    if (item.error) item.error = detached(item.error);
    this.items.push(item);
    if (this.items.length > MAX_ENTRIES) this.items.splice(0, this.items.length - MAX_ENTRIES);
    if (!this.pending) {
      const batch = this.pending = { items: [] as LogEntry[], chars: 0 };
      this.enqueue(async (file) => {
        if (this.pending === batch) this.pending = undefined;
        const lines = batch.items.map((x) => JSON.stringify(x)).join("\n");
        await fs.promises.appendFile(file, (this.needsNewline ? "\n" : "") + lines + "\n");
        this.needsNewline = false;
      });
    }
    this.pending.items.push(item);
    this.pending.chars += item.prompt.length + item.model.length + (item.error?.length ?? 0);
    if (this.pending.items.length >= BATCH_SIZE || this.pending.chars >= BATCH_CHARS) this.pending = undefined;
    return item;
  }

  page(page: number, size: number) {
    const perPage = Math.min(100, Math.max(1, size || 20));
    const total = this.items.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    const p = Math.min(Math.max(1, page || 1), pages);
    const end = total - (p - 1) * perPage;
    const start = Math.max(0, end - perPage);
    return { items: this.items.slice(start, end).reverse(), page: p, pages, total };
  }

  remove(ids: string[]) {
    const set = new Set(ids);
    const before = this.items.length;
    this.items = this.items.filter((i) => !set.has(i.id));
    const removed = before - this.items.length;
    if (removed) this.rewrite();
    return removed;
  }

  clear() {
    this.items = [];
    this.rewrite();
  }

  private rewrite() {
    // Later appends must run after the snapshot replaces the file.
    this.pending = undefined;
    const snapshot = this.items.slice();
    this.enqueue(async (file) => {
      const tmp = file + ".tmp";
      function* lines() {
        for (const item of snapshot) yield JSON.stringify(item) + "\n";
      }
      await fs.promises.writeFile(tmp, lines());
      await fs.promises.rename(tmp, file);
      this.needsNewline = false;
    });
  }

  private enqueue(write: (file: string) => Promise<void>) {
    const file = path.resolve(config.logsFile);
    this.writes = this.writes.then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await write(file);
    }).catch(() => {
      this.pending = undefined;
      this.needsNewline = true;
    });
  }

  flush() {
    return this.writes;
  }
}

export const logStore = new LogStore();
