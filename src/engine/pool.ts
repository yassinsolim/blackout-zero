/**
 * Fixed-capacity ring of reusable objects. `next()` hands out the oldest slot, so a burst of
 * effects recycles the stalest ones and never allocates during play.
 */
export class RingPool<T> {
  readonly items: T[];
  private head = 0;

  constructor(
    readonly capacity: number,
    create: (index: number) => T,
  ) {
    this.items = Array.from({ length: capacity }, (_, i) => create(i));
  }

  /** Index of the slot handed out by the following `next()`. */
  get cursor(): number {
    return this.head;
  }

  next(): T {
    const item = this.items[this.head];
    this.head = (this.head + 1) % this.capacity;
    return item;
  }
}
