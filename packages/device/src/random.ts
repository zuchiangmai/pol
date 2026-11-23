// Random bytes, `ctx.random`. An app's compartment has no crypto of its own
// (zumind 0132); an app that makes a secret, such as an invitation's, asks
// here. Bytes only: no keys, nothing the kernel holds.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppRandom } from "@pol/contract/app";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    random: RandomService;
  }
}

const MAX = 64;

export class RandomService extends Service implements AppFacing, AppRandom {
  static readonly about = { title: "随机数", summary: "给应用不可预测的字节", version: VERSION };

  readonly [appSurface] = ["bytes"];

  constructor(ctx: Context) {
    super(ctx, "random");
  }

  /** `count` bytes from the platform's generator, 1 to 64. */
  bytes(count: number): Uint8Array {
    if (!Number.isInteger(count) || count < 1 || count > MAX) throw new RangeError(`random.bytes takes 1 to ${MAX}`);
    return crypto.getRandomValues(new Uint8Array(count));
  }
}
