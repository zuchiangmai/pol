// 健康: the person's own health data, kept on this device in an encrypted database the page holds (client/). This
// is the app's object layer, run in its compartment: it hands the page its model (model.ts, space.ts), who the person
// is and in which city, with the health space's secret and scratch on this device only. The database, the health
// backend, the camera and files touch the page, which a compartment cannot see: they are the interface plugin's
// (client/), which came with pol. Nothing here signs a record.

import { type AppContext, type Grants, local, type Schema, s } from "@pol/app-kit";
import { healthOf } from "./space.ts";

export { types } from "./types.ts";

export const name = "health";
export const inject = ["views", "store", "city", "clock", "data", "random"] as const;
export const grants: Grants = {
  data: {
    read: ["health/secret", "health/scratch"],
    write: ["health/secret", "health/scratch"],
  },
};

const bytes32: Schema<Uint8Array> = { is: (x: unknown): x is Uint8Array => x instanceof Uint8Array && x.length === 32 };
/** The health space's secret, the page's box key is made from. */
export const Secrets = local("health/secret", s.object({ key: bytes32 }));
/** The page's scratch: a value as JSON text under its key. */
export const Scratch = local("health/scratch", s.object({ json: s.string(1_000_000) }));

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("health", healthOf(ctx, { Secrets, Scratch }));
}
