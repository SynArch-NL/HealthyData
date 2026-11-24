/**
 * A first-in, first-out queue for work that runs one at a time, whose waiters give up after a time
 * limit. `acquire` resolves with the function that frees the queue for the next waiter; a waiter
 * that gives up leaves the queue without ever holding it.
 */
export class ExclusiveQueue {
  private held = false;
  private readonly waiters: Array<() => void> = [];

  acquire(timeoutMs: number, onTimeout: () => Error): Promise<() => void> {
    if (!this.held) {
      this.held = true;
      return Promise.resolve(this.releaser());
    }

    return new Promise((resolve, reject) => {
      const grant = (): void => {
        clearTimeout(timer);
        resolve(this.releaser());
      };
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(grant);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(onTimeout());
      }, timeoutMs);
      this.waiters.push(grant);
    });
  }

  /** The number of waiters, for tests and diagnostics. */
  get waiting(): number {
    return this.waiters.length;
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next();
      else this.held = false;
    };
  }
}
