import { type Live, readLive } from "@pol/boot/config";
import { NegentropyIndex, type NegentropyView } from "@pol/zu";
import type { Filter } from "./person.ts";
import type { Storage } from "./storage.ts";

interface Kept {
  readonly by: string | undefined;
  readonly to: string | undefined;
  readonly type: string | undefined;
  readonly includePrivate: boolean;
  readonly frontier: boolean;
  readonly index: NegentropyIndex;
}

function holds(set: Kept, row: { by: string; to: string | undefined; type: string }): boolean {
  if (!set.includePrivate && row.type.startsWith("me/")) return false;
  if (set.by !== undefined && set.by !== row.by) return false;
  if (set.to !== undefined && set.to !== row.to) return false;
  if (set.type === undefined) return true;
  return set.type.endsWith("/*") ? row.type.startsWith(set.type.slice(0, -1)) : set.type === row.type;
}

export class DiffSets {
  private readonly storage: Storage;
  private readonly maxItems: Live<number>;
  private readonly catchUpRows: number;
  private readonly kept = new Map<string, Kept>();
  private applied: number;
  private appliedFrontier: number;
  private historyEpoch: number;
  private items = 0;

  /**
   * `maxItems`: how many items are kept, across all sets. `catchUpRows`: when more records than this were added
   * since the last comparison, the kept sets are dropped and read again as they are asked for, rather than each
   * record added to each of them.
   */
  constructor(storage: Storage, maxItems: Live<number>, catchUpRows = 10_000) {
    this.storage = storage;
    this.maxItems = maxItems;
    this.catchUpRows = catchUpRows;
    this.applied = storage.catalog.lastAdded();
    this.appliedFrontier = storage.catalog.lastFrontierSeq();
    this.historyEpoch = storage.historyEpoch;
  }

  /** How many sets, and how many items of them, are kept now. */
  get stats(): { sets: number; items: number } {
    return { sets: this.kept.size, items: this.items };
  }

  /** The host's side of a comparison: every record it holds now that matches (diff.ts `diffSet`). */
  view(filter: Filter): NegentropyView {
    this.catchUp();
    const includePrivate = filter.includePrivate === true;
    const frontier = filter.frontier === true;
    const key = `${filter.by ?? ""}|${filter.to ?? ""}|${filter.type ?? ""}|${includePrivate ? "1" : "0"}|${frontier ? "1" : "0"}`;
    let set = this.kept.get(key);
    if (set) {
      this.kept.delete(key);
      this.kept.set(key, set);
    } else {
      set = {
        by: filter.by,
        to: filter.to,
        type: filter.type,
        includePrivate,
        frontier,
        index: NegentropyIndex.of(this.read({ by: filter.by, to: filter.to, type: filter.type, includePrivate, frontier })),
      };
      const maxItems = readLive(this.maxItems);
      if (maxItems > 0 && set.index.size <= maxItems) {
        this.kept.set(key, set);
        this.items += set.index.size;
        this.evict(key);
      }
    }
    return set.index.window(filter.since, filter.until);
  }

  private read(f: {
    by: string | undefined;
    to: string | undefined;
    type: string | undefined;
    includePrivate: boolean;
    frontier: boolean;
  }): { timestamp: bigint; id: Uint8Array }[] {
    const query = {
      ...(f.by === undefined ? {} : { by: f.by }),
      ...(f.to === undefined ? {} : { to: f.to }),
      ...(f.type === undefined ? {} : { type: f.type }),
      ...(f.includePrivate ? { includePrivate: true } : {}),
    };
    return f.frontier ? this.storage.catalog.frontierItems(query) : this.storage.catalog.items(query);
  }

  private dropFrontierSets(): void {
    for (const [key, set] of this.kept) {
      if (!set.frontier) continue;
      this.kept.delete(key);
      this.items -= set.index.size;
    }
  }

  private catchUp(): void {
    const catalog = this.storage.catalog;
    const last = catalog.lastAdded();
    const lastFrontier = catalog.lastFrontierSeq();
    const forgotten = this.historyEpoch !== this.storage.historyEpoch;
    if (!forgotten && last <= this.applied && lastFrontier <= this.appliedFrontier) return;
    if (forgotten || last - this.applied > this.catchUpRows || this.kept.size === 0) {
      this.historyEpoch = this.storage.historyEpoch;
      this.kept.clear();
      this.items = 0;
      this.applied = last;
      this.appliedFrontier = lastFrontier;
      return;
    }

    let hasHistorySet = false;
    let hasFrontierSet = false;
    for (const set of this.kept.values()) {
      if (set.frontier) hasFrontierSet = true;
      else hasHistorySet = true;
    }

    if (this.applied < last) {
      if (!hasHistorySet) {
        this.applied = last;
      } else {
        while (this.applied < last) {
          const rows = catalog.addedAfter(this.applied, 1_000);
          if (rows.length === 0) break;
          for (const row of rows) {
            if (row.at < 0n) continue;
            for (const set of this.kept.values()) {
              if (set.frontier || !holds(set, row)) continue;
              if (set.index.insert({ timestamp: row.at, id: row.id })) {
                this.items++;
              }
            }
          }
          this.applied = (rows.at(-1) as { row: number }).row;
        }
      }
    }

    if (this.appliedFrontier < lastFrontier) {
      if (!hasFrontierSet) {
        this.appliedFrontier = lastFrontier;
      } else if (
        this.appliedFrontier < catalog.minFrontierSeq() ||
        lastFrontier - this.appliedFrontier > Math.max(this.catchUpRows * 4, 64)
      ) {
        this.dropFrontierSets();
        this.appliedFrontier = lastFrontier;
      } else {
        for (const change of catalog.frontierChangesAfter(this.appliedFrontier)) {
          for (const set of this.kept.values()) {
            if (!set.frontier || !holds(set, change)) continue;
            if (change.kind === "remove") {
              if (set.index.remove({ timestamp: change.at, id: change.id })) {
                this.items--;
              }
            } else if (set.index.insert({ timestamp: change.at, id: change.id })) {
              this.items++;
            }
          }
          this.appliedFrontier = change.seq;
        }
      }
    }

    this.evict(undefined);
  }

  trim(): void {
    this.evict(undefined);
  }

  private evict(keep: string | undefined): void {
    const maxItems = readLive(this.maxItems);
    if (maxItems <= 0) {
      this.kept.clear();
      this.items = 0;
      return;
    }
    for (const [key, set] of this.kept) {
      if (this.items <= maxItems) return;
      if (key === keep) continue;
      this.kept.delete(key);
      this.items -= set.index.size;
    }
  }
}
