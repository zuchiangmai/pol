// host-sync (ARCHITECTURE.md "Kernel and default plugins"): comparing sets of records and pushing
// new ones as they arrive, `ctx.sync`. Mounts zu-diff and zu-live over the
// records service's storage and live bus. The sets compared are kept sorted
// between comparisons (sets.ts), as many items as `diffSetItems` lets.

import { field, fields } from "@pol/boot/config";
import { type Context, Service } from "cordis";
import { diff } from "../diff.ts";
import { live } from "../live.ts";
import { DiffSets } from "../sets.ts";
import { mountEndpoints } from "./http.ts";

// No `ctx.sync` is declared for the host's tree: the service has no members, nothing on the host asks for
// it, and the name is the device's too (packages/device sync.ts), whose service does have members. The two
// trees never meet in one process; one declaration keeps the types of both honest.

export interface HostSyncConfig {
  /**
   * How many items of the sets compared are kept between comparisons, across all sets (72 bytes each, up to twice
   * that while a set has room to grow); the least recently compared go first. 0 keeps none: each comparison reads its
   * set from SQLite.
   */
  readonly diffSetItems: number;
  /** The largest body, in bytes, a zu-live event carries for a device that asks (live.ts); 0 carries headers only. */
  readonly liveCarryBytes: number;
}

export default class SyncService extends Service {
  static readonly inject = ["http", "records"];
  static readonly Config = fields<HostSyncConfig>({
    diffSetItems: field.integer(0, 100_000_000, 500_000),
    liveCarryBytes: field.integer(0, 64 * 1024, 4 * 1024),
  });

  constructor(ctx: Context, config: HostSyncConfig) {
    super(ctx, "sync");
    const storage = ctx.records.storage;
    const sets = config.diffSetItems > 0 ? new DiffSets(storage, config.diffSetItems) : undefined;
    mountEndpoints(ctx, [diff], { storage, ...(sets ? { diffSets: sets } : {}) });
    mountEndpoints(ctx, [live], { live: ctx.records.live, storage, liveCarryBytes: config.liveCarryBytes });
  }
}
