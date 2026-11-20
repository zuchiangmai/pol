// The row ui-identity, as ui-layout's row is written: it provides ctx.uiIdentity
// (the service, ../index.ts: the keys this origin holds and the identity
// pages), and lays over the page the ask for an identity, for when someone
// with none does something that is to be signed (asker.ts, ask.tsx).

import type { Context } from "cordis";
import { UiIdentityService } from "../index.ts";
import type { IdentityConfig } from "../pages.ts";
import { askWhenNeeded } from "./asker.ts";

export const name = "ui-identity";
export const Config = UiIdentityService.Config;

export async function apply(ctx: Context, config: IdentityConfig): Promise<void> {
  await ctx.plugin(UiIdentityService, config);
  ctx.inject(["slots", "layout"], askWhenNeeded);
}
