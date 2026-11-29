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
