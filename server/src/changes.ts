/** Wakes long polls when something changed, so that waiting needs no database connection. */
export class Changes {
  count = 0;
  #waiting = new Set<() => void>();

  announce(): void {
    this.count++;
    for (const wake of [...this.#waiting]) wake();
  }

  /** Resolves once `count` is past `seen`, after `ms`, or when the client is gone. */
  after(seen: number, ms: number, client: AbortSignal): Promise<void> {
    if (this.count !== seen || ms <= 0 || client.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        client.removeEventListener("abort", wake);
        this.#waiting.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      client.addEventListener("abort", wake);
      this.#waiting.add(wake);
    });
  }

  get waiting(): number {
    return this.#waiting.size;
  }
}
