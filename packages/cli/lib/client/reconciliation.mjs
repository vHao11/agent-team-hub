/** Manual callers share the active result. Timer calls reserve one follow-up. */
export class Reconciliation {
  #current = null;
  #pending = false;

  constructor(run) {
    this.runCycle = run;
  }

  run() {
    this.#current ??= this.runCycle().finally(() => {
      this.#current = null;
      if (this.#pending) {
        this.#pending = false;
        this.schedule();
      }
    });
    return this.#current;
  }

  afterCurrent() {
    const next = () => this.run();
    return this.#current ? this.#current.then(next, next) : this.run();
  }

  schedule() {
    if (this.#current) {
      this.#pending = true;
    } else {
      // The cycle records its failure before the next cycle or a manual retry.
      void this.run().catch(() => {});
    }
  }

  clearPending() {
    this.#pending = false;
  }
}
