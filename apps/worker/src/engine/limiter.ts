/** Runs at most `max` tasks at once; the rest wait in order (section M5 step 2). */
export class Limiter {
  readonly max: number;
  #active = 0;
  #waiting: Array<() => void> = [];
  #freed: Array<() => void> = [];

  constructor(max: number) {
    this.max = max;
  }

  get full(): boolean {
    return this.#active >= this.max;
  }

  /** Resolves the next time a slot is freed. The scheduler awaits this instead of spinning. */
  whenSlotFreed(): Promise<void> {
    return new Promise((resolve) => this.#freed.push(resolve));
  }

  get available(): number {
    return this.max - this.#active;
  }

  get idle(): boolean {
    return this.#active === 0 && this.#waiting.length === 0;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#active >= this.max) {
      // The finishing task hands its slot straight to us, so `active` never dips in between.
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#active++;
    }
    try {
      return await task();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#active--;
      for (const notify of this.#freed.splice(0)) notify();
    }
  }
}

/**
 * One small Limiter per host, so a hundred monitors on one site never open a hundred connections to it at
 * once. Idle entries are deleted, so the map doesn't grow with every host ever seen.
 */
export class HostLimiter {
  readonly perHost: number;
  #limiters = new Map<string, Limiter>();

  constructor(perHost: number) {
    this.perHost = perHost;
  }

  get size(): number {
    return this.#limiters.size;
  }

  /**
   * Runs the task only if the host has a free slot right now; otherwise returns `undefined` at once.
   * The engine uses this so a check never holds a global slot while queuing for a busy host.
   */
  tryRun<T>(host: string, task: () => Promise<T>): Promise<T> | undefined {
    if (this.#limiters.get(host)?.full) return undefined;
    return this.run(host, task);
  }

  async run<T>(host: string, task: () => Promise<T>): Promise<T> {
    let limiter = this.#limiters.get(host);
    if (!limiter) {
      limiter = new Limiter(this.perHost);
      this.#limiters.set(host, limiter);
    }
    try {
      return await limiter.run(task);
    } finally {
      if (limiter.idle) this.#limiters.delete(host);
    }
  }
}
