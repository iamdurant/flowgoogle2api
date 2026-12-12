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

class LogStore {
  private items: LogEntry[] = [];
  private seq = 0;
  private writes = Promise.resolve();

  load() {
    const file = path.resolve(config.logsFile);
    try {
      const fd = fs.openSync(file, "r");
      try {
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
    this.items.push(item);
    if (this.items.length > MAX_ENTRIES) this.items.splice(0, this.items.length - MAX_ENTRIES);
    this.enqueue((file) => fs.promises.appendFile(file, JSON.stringify(item) + "\n"));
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
    const snapshot = this.items.slice();
    this.enqueue(async (file) => {
      const tmp = file + ".tmp";
      function* lines() {
        for (const item of snapshot) yield JSON.stringify(item) + "\n";
      }
      await fs.promises.writeFile(tmp, lines());
      await fs.promises.rename(tmp, file);
    });
  }

  private enqueue(write: (file: string) => Promise<void>) {
    const file = path.resolve(config.logsFile);
    this.writes = this.writes.then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await write(file);
    }).catch(() => { /* logging must never break a request */ });
  }

  flush() {
    return this.writes;
  }
}

export const logStore = new LogStore();
