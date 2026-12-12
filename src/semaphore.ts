/** Simple FIFO semaphore used to cap concurrent upstream generations. */
export class Semaphore {
  private active = 0;
  // Set preserves FIFO order and lets disconnects remove a waiter directly.
  private queue = new Set<() => void>();

  constructor(private limit: number, private maxWaiting = 128) {
    this.limit = Number.isSafeInteger(limit) ? Math.max(1, limit) : 1;
  }

  stats() {
    return { limit: this.limit, active: this.active, waiting: this.queue.size };
  }

  async acquire(timeoutMs: number, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.active < this.limit) return this.permit();
    if (this.queue.size >= this.maxWaiting) throw new Error("server busy: queue full");
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.queue.delete(grant);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      };
      const grant = () => {
        cleanup();
        resolve(this.permit());
      };
      const cancel = () => {
        cleanup();
        reject(signal?.reason ?? new Error("server busy: concurrency limit reached"));
      };
      const timer = setTimeout(cancel, timeoutMs);
      this.queue.add(grant);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  private permit() {
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const next = this.queue.values().next().value;
      next?.();
    };
  }
}
