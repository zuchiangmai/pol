// Social Layer: which of the city's approved events go to its Social Layer
// group, and which of the groups it follows it takes events in from. The
// record types are in records.ts; anyone can sign any of them, so only those
// signed by someone who is a coordinator or a curator now are read, and the
// newest such record decides.
//
// This is the app's object layer, run in its compartment: it reads and writes
// the records and hands the page its model (model.ts): what its parts in
// 活动, 策展 and 大使馆 read (layer.ts) and what its own page reads
// (board.ts). What the page draws is the app's interface plugin (client/),
// which came with pol. Sending goes through the city's Social Layer service
// (svc.sola), which the app can do without. The automatic intake is a grant
// (sola/auto) a reviewer signs for the city's host, which takes the group's
// events in as the city.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { boardOf } from "./board.ts";
import { layerOf, OPTIONAL } from "./layer.ts";
import type { SolaModel } from "./model.ts";
import { SIGNS } from "./records.ts";

export { types } from "./types.ts";

export const name = "sola";
export const inject = { required: PAGE_SERVICES, optional: OPTIONAL } as const;
export const grants: Grants = { keys: { types: [...SIGNS] } };

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;

export function apply(ctx: Ctx): void {
  const { layer, refresh, ...acts } = layerOf(ctx);
  const { board, load, save, choose } = boardOf(ctx);
  const model: SolaModel = {
    sources: { layer, board },
    ...acts,
    save,
    choose,
    async refresh() {
      await Promise.all([refresh(), load()]);
    },
  };
  ctx.views.show("sola", model);
}
