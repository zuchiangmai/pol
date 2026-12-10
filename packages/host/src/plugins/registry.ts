import type { Context } from "cordis";
import { svcCall, svcList } from "../svc.ts";
import { SvcRegistry } from "../tree.ts";
import { mountEndpoints } from "./http.ts";
import type {} from "./records.ts";

export default class SvcService extends SvcRegistry {
  static readonly inject = ["http", "auth"];

  constructor(ctx: Context) {
    super(ctx);
    const statements = ctx.auth.statements;
    mountEndpoints(ctx, [svcList, svcCall], {
      keys: statements.keys,
      ...(statements.nonces !== undefined ? { nonces: statements.nonces } : {}),
      get origins() {
        return ctx.http.origins;
      },
      ...(statements.dev !== undefined ? { dev: statements.dev } : {}),
      get storage() {
        return ctx.get("records")?.storage;
      },
      services: this.services,
    });
  }
}
