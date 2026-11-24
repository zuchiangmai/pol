// host-sync (ARCHITECTURE.md "Kernel and default plugins"): comparing sets of records and pushing
// new ones as they arrive, `ctx.sync`. Mounts zu-diff and zu-live over the
// records service's storage and live bus.

import { type Context, Service } from "cordis";
import { diff } from "../diff.ts";
import { live } from "../live.ts";
import { mountEndpoints } from "./http.ts";

// No `ctx.sync` is declared for the host's tree: the service has no members, nothing on the host asks for
// it, and the name is the device's too (packages/device sync.ts), whose service does have members. The two
// trees never meet in one process; one declaration keeps the types of both honest.

export default class SyncService extends Service {
  static readonly inject = ["http", "records"];

  constructor(ctx: Context) {
    super(ctx, "sync");
    mountEndpoints(ctx, [diff], { storage: ctx.records.storage });
    mountEndpoints(ctx, [live], { live: ctx.records.live });
  }
}
