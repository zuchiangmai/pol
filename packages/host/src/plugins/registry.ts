// The svc registry as a row: `ctx.svc` (zumind 0109), with zu-svc mounted on
// `ctx.http`. Tests that need only the table use SvcRegistry itself.

import type { Context } from "cordis";
import { svcCall, svcList } from "../svc.ts";
import { SvcRegistry } from "../tree.ts";
import { mountEndpoints } from "./http.ts";

export default class SvcService extends SvcRegistry {
  static readonly inject = ["http", "auth"];

  constructor(ctx: Context) {
    super(ctx);
    mountEndpoints(ctx, [svcList, svcCall], { ...ctx.auth.statements, services: this.services });
  }
}
