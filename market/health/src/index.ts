import { type AppContext, type Grants, local, type Schema, s } from "@pol/app-kit";
import { healthOf } from "./space.ts";

export { types } from "./types.ts";

export const name = "health";
export const inject = ["views", "clock", "data", "random"] as const;
export const grants: Grants = {
  data: {
    read: ["health/secret", "health/scratch"],
    write: ["health/secret", "health/scratch"],
  },
};

const bytes32: Schema<Uint8Array> = { is: (x: unknown): x is Uint8Array => x instanceof Uint8Array && x.length === 32 };
const Secrets = local("health/secret", s.object({ key: bytes32 }));
const Scratch = local("health/scratch", s.object({ json: s.string(1_000_000) }));

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("health", healthOf(ctx, { Secrets, Scratch }));
}
