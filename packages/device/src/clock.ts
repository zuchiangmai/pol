// The time, `ctx.clock`. An app's compartment has no clock of its own (SES
// leaves it none, zumind 0132), so an app that shows or compares times asks
// here. It tells the time, and lets an app that has much to read stop for a
// moment (`pause`), so that the page answers a tap in between.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppClock } from "@pol/contract/app";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    clock: ClockService;
  }
}

export class ClockService extends Service implements AppFacing, AppClock {
  static readonly about = { title: "时钟", summary: "告诉应用现在几点", version: VERSION };

  readonly [appSurface] = ["now", "zone", "pause"];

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

  /**
   * Resolves in a later task, `ms` milliseconds on at the most (up to a second): whatever the page has waiting, a
   * tap or a frame, is done first. With no `ms`, the browser's own yield where it has one (scheduler.yield).
   */
  pause(ms = 0): Promise<void> {
    const wait = Math.max(0, Math.min(1000, Number.isFinite(ms) ? ms : 0));
    const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (wait === 0 && typeof scheduler?.yield === "function") return scheduler.yield();
    return new Promise((resolve) => setTimeout(resolve, wait));
  }
}
