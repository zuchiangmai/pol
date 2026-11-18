// host-sync (ARCHITECTURE.md "内核"): comparing sets of records and pushing
// new ones as they arrive, `ctx.sync`. Mounts zu-diff and zu-live over the
// records service's storage and live bus.

import { type Context, Service } from "cordis";
import { diff } from "../diff.ts";
import { live } from "../live.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    sync: SyncService;
  }
}

export default class SyncService extends Service {
  static readonly inject = ["http", "records"];

  constructor(ctx: Context) {
    super(ctx, "sync");
    mountEndpoints(ctx, [diff], { storage: ctx.records.storage });
    mountEndpoints(ctx, [live], { live: ctx.records.live });
  }
}
