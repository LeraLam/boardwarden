/**
 * The creation counters of a runtime, per address: its live rooms, and its recent creation
 * requests. Addresses stay in memory only; an address without rooms or recent requests is
 * forgotten.
 */
export class Quotas {
  /** Live and pending rooms per creating address. */
  private readonly rooms = new Map<string, number>();
  /** Times of the recent creation requests per address. */
  private readonly requests = new Map<string, number[]>();

  /** @param windowMs - How long a creation request counts. */
  constructor(private readonly windowMs: number) {}

  /** The creation requests of `address` in the window ending at `now`; older ones are forgotten. */
  recent(address: string, now: number): number[] {
    const recent = (this.requests.get(address) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length > 0) this.requests.set(address, recent);
    else this.requests.delete(address);
    return recent;
  }

  /** Records a creation request of `address` at `now`. */
  request(address: string, now: number): void {
    this.requests.set(address, [...this.recent(address, now), now]);
  }

  /** Takes back the creation request of `address` made at `time`. */
  forget(address: string, time: number): void {
    const recent = this.requests.get(address) ?? [];
    const index = recent.indexOf(time);
    if (index >= 0) recent.splice(index, 1);
    if (recent.length === 0) this.requests.delete(address);
  }

  /** The live and pending rooms created from `address`. */
  roomsOf(address: string): number {
    return this.rooms.get(address) ?? 0;
  }

  /** Adds `delta` to the rooms of `address`. */
  count(address: string, delta: number): void {
    const count = this.roomsOf(address) + delta;
    if (count > 0) this.rooms.set(address, count);
    else this.rooms.delete(address);
  }

  /** Forgets every creation request out of the window ending at `now`, of every address. */
  prune(now: number): void {
    for (const address of [...this.requests.keys()]) this.recent(address, now);
  }

  /** How many addresses have creation requests on record. */
  tracked(): number {
    return this.requests.size;
  }
}
