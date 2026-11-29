/** Runs at most `max` tasks at once; the rest wait in order (section M5 step 2). */
export class Limiter {
  readonly max: number;
  #active = 0;
  #waiting: Array<() => void> = [];

  constructor(max: number) {
    this.max = max;
  }

  get available(): number {
    return this.max - this.#active;
  }

  get idle(): boolean {
    return this.#active === 0 && this.#waiting.length === 0;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#active >= this.max) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    this.#active++;
    try {
      return await task();
    } finally {
      this.#active--;
      this.#waiting.shift()?.();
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
