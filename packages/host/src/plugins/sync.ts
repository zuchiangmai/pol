import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { type Context, Service } from "cordis";
import { diff } from "../diff.ts";
import { diffSum } from "../diff-sum.ts";
import { live } from "../live.ts";
import { pack } from "../pack.ts";
import { DiffSets } from "../sets.ts";
import { mountEndpoints } from "./http.ts";

export interface HostSyncConfig {
  readonly diffSetItems: Volatile<number>;
  readonly liveCarryBytes: Volatile<number>;
}

export default class SyncService extends Service {
  static readonly inject = ["http", "records"];
  static readonly Config = fields<HostSyncConfig>({
    diffSetItems: field.volatile(field.integer(0, 100_000_000, 500_000)),
    liveCarryBytes: field.volatile(field.integer(0, 64 * 1024, 4 * 1024)),
  });

  constructor(ctx: Context, config: LiveFields<HostSyncConfig>) {
    super(ctx, "sync");
    const storage = ctx.records.storage;
    const sets = new DiffSets(storage, config.diffSetItems);
    ctx.on("loader/volatile-update", () => {
      sets.trim();
    });
    mountEndpoints(ctx, [diff, diffSum], {
      storage,
      get diffSets() {
        return readLive(config.diffSetItems) > 0 ? sets : undefined;
      },
      keys: ctx.records.keys,
      get nonces() {
        return ctx.records.nonces;
      },
      get origins() {
        return ctx.http.origins;
      },
      dev: ctx.records.dev,
    });
    mountEndpoints(ctx, [pack], {
      storage,
      keys: ctx.records.keys,
      get nonces() {
        return ctx.records.nonces;
      },
      get origins() {
        return ctx.http.origins;
      },
      dev: ctx.records.dev,
    });
    mountEndpoints(ctx, [live], {
      live: ctx.records.live,
      storage,
      liveCarryBytes: config.liveCarryBytes,
      keys: ctx.records.keys,
      get nonces() {
        return ctx.records.nonces;
      },
      get origins() {
        return ctx.http.origins;
      },
      dev: ctx.records.dev,
    });
  }
}
