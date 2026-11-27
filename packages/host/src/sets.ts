// The sets this host compares (specs/sync.md "The Set"), kept sorted between
// comparisons. "The host keeps nothing between two requests. It answers each
// request from the records it holds at that moment that match the filter": it
// still does, since a kept set is brought up to the moment before each answer.
// What it saves is reading the whole set from SQLite and sorting it for every
// request of every device (zu-diff), which for a set of tens of thousands took
// a fifth of a second.
//
// A set only grows: headers are never discarded, and nothing deletes from the
// catalog's `heads` while the host runs. So the catalog's rows say what was
// added since a set was kept, whatever path added it (zu-recs, the city's own
// records, an upgrade), and each kept set takes the rows that match it. Sets
// are kept by `by`, `to` and `type` (a type or a class); one narrowed by time
// is a window of the whole. The least recently compared go first when more
// items are kept than `maxItems`.

import { NegentropyIndex, type NegentropyView } from "@pol/zu";
import type { Filter } from "./person.ts";
import type { Storage } from "./storage.ts";

interface Kept {
  readonly by: string | undefined;
  readonly to: string | undefined;
  readonly type: string | undefined;
  readonly index: NegentropyIndex;
}

function holds(set: Kept, row: { by: string; to: string | undefined; type: string }): boolean {
  if (set.by !== undefined && set.by !== row.by) return false;
  if (set.to !== undefined && set.to !== row.to) return false;
  if (set.type === undefined) return true;
  return set.type.endsWith("/*") ? row.type.startsWith(set.type.slice(0, -1)) : set.type === row.type;
}

export class DiffSets {
  private readonly storage: Storage;
  private readonly maxItems: number;
  private readonly catchUpRows: number;
  /** Least recently compared first. */
  private readonly kept = new Map<string, Kept>();
  /** The catalog row up to which the kept sets hold what was added. */
  private applied: number;
  private items = 0;

  /**
   * `maxItems`: how many items are kept, across all sets. `catchUpRows`: when more records than this were added
   * since the last comparison, the kept sets are dropped and read again as they are asked for, rather than each
   * record added to each of them.
   */
  constructor(storage: Storage, maxItems: number, catchUpRows = 10_000) {
    this.storage = storage;
    this.maxItems = maxItems;
    this.catchUpRows = catchUpRows;
    this.applied = storage.catalog.lastAdded();
  }

  /** How many sets, and how many items of them, are kept now. */
  get stats(): { sets: number; items: number } {
    return { sets: this.kept.size, items: this.items };
  }

  /** The host's side of a comparison: every record it holds now that matches (diff.ts `diffSet`). */
  view(filter: Filter): NegentropyView {
    this.catchUp();
    const key = `${filter.by ?? ""}|${filter.to ?? ""}|${filter.type ?? ""}`;
    let set = this.kept.get(key);
    if (set) {
      this.kept.delete(key);
      this.kept.set(key, set);
    } else {
      set = {
        by: filter.by,
        to: filter.to,
        type: filter.type,
        index: NegentropyIndex.of(this.read({ by: filter.by, to: filter.to, type: filter.type })),
      };
      if (set.index.size <= this.maxItems) {
        this.kept.set(key, set);
        this.items += set.index.size;
        this.evict(key);
      }
    }
    return set.index.window(filter.since, filter.until);
  }

  /** Every record that matches, from where the host keeps it: one person's own store, or the city-wide catalog. */
  private read(f: { by: string | undefined; to: string | undefined; type: string | undefined }): { timestamp: bigint; id: Uint8Array }[] {
    const filter: Filter = {
      ...(f.by === undefined ? {} : { by: f.by }),
      ...(f.to === undefined ? {} : { to: f.to }),
      ...(f.type === undefined ? {} : { type: f.type }),
    };
    if (filter.by === undefined) return this.storage.catalog.items(filter);
    return this.storage.existing(filter.by)?.items(filter) ?? [];
  }

  /** Adds to each kept set what was added to the catalog since, or drops them all when that is a lot. */
  private catchUp(): void {
    const catalog = this.storage.catalog;
    const last = catalog.lastAdded();
    if (last <= this.applied) return;
    if (last - this.applied > this.catchUpRows || this.kept.size === 0) {
      this.kept.clear();
      this.items = 0;
      this.applied = last;
      return;
    }
    while (this.applied < last) {
      const rows = catalog.addedAfter(this.applied, 1_000);
      if (rows.length === 0) break;
      for (const row of rows) {
        // A record whose `at` is negative cannot be an item (catalog.items leaves it out too).
        if (row.at < 0n) continue;
        for (const set of this.kept.values()) {
          if (holds(set, row) && set.index.insert({ timestamp: row.at, id: row.id })) this.items++;
        }
      }
      this.applied = (rows.at(-1) as { row: number }).row;
    }
    this.evict(undefined);
  }

  /** Drops the least recently compared sets, other than `keep`, until no more than `maxItems` items are kept. */
  private evict(keep: string | undefined): void {
    for (const [key, set] of this.kept) {
      if (this.items <= this.maxItems) return;
      if (key === keep) continue;
      this.kept.delete(key);
      this.items -= set.index.size;
    }
  }
}
