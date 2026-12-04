export const MAX_TURNITIN_BATCH_FILES = 5;

/** Synchronous reservations also guard rapid clicks before React renders again. */
export class TurnitinDownloadSlots {
  private active = new Map<string, "ai" | "similarity">();

  has(id: string) {
    return this.active.has(id);
  }

  acquire(id: string, type: "ai" | "similarity") {
    if (this.active.has(id)) return false;
    if ([...this.active.values()].filter((value) => value === type).length >= 5) return false;
    this.active.set(id, type);
    return true;
  }

  release(id: string) {
    this.active.delete(id);
  }

  snapshot(): ReadonlySet<string> {
    return new Set(this.active.keys());
  }
}
