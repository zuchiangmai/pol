// The time, `ctx.clock`. An app's compartment has no clock of its own (SES
// leaves it none, zumind 0132), so an app that shows or compares times asks
// here. It tells the time and nothing else.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    clock: ClockService;
  }
}

export class ClockService extends Service implements AppFacing {
  static readonly about = { title: "时钟", summary: "告诉应用现在几点", version: VERSION };

  readonly [appSurface] = ["now", "zone"];

  constructor(ctx: Context) {
    super(ctx, "clock");
  }

  /** Milliseconds since the epoch. */
  now(): number {
    return Date.now();
  }

  /** Minutes this device's time is ahead of UTC at `at`, so an app can show local times. */
  zone(at: number = Date.now()): number {
    return -new Date(at).getTimezoneOffset();
  }
}
