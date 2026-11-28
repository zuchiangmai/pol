import { field, fields } from "@pol/boot/config";
import { type Context, Service } from "cordis";
import { diff } from "../diff.ts";
import { live } from "../live.ts";
import { DiffSets } from "../sets.ts";
import { mountEndpoints } from "./http.ts";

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
    const authOpts = {
      keys: ctx.records.keys,
      get nonces() {
        return ctx.records.nonces;
      },
      origins: ctx.http.origins,
      dev: ctx.records.dev,
    };
    mountEndpoints(ctx, [diff], { storage, ...(sets ? { diffSets: sets } : {}), ...authOpts });
    mountEndpoints(ctx, [live], { live: ctx.records.live, storage, liveCarryBytes: config.liveCarryBytes, ...authOpts });
  }
}
