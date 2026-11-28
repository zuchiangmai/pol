// The time, `ctx.clock`. An app's compartment has no clock of its own (SES
// leaves it none, zumind 0132), so an app that shows or compares times asks
// here. It tells the time, exposes `day` as a reactive local-day source, and
// lets an app that has much to read stop for a moment (`pause`), so that the
// page answers a tap in between.

import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppClock } from "@pol/contract/app";
import { batch, cell, type Source } from "@pol/contract/source";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    clock: ClockService;
  }
}

const DAY_MS = 86_400_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

interface ScheduledEvent {
  readonly atMs: number;
  readonly seq: number;
  readonly task: () => void;
  cancelled: boolean;
}

function compareEvent(a: ScheduledEvent, b: ScheduledEvent): number {
  return a.atMs - b.atMs || a.seq - b.seq;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}

function localDay(now: number, zoneMinutes: number): readonly [from: number, to: number] {
  const shift = zoneMinutes * 60_000;
  const from = Math.floor((now + shift) / DAY_MS) * DAY_MS - shift;
  return [from, from + DAY_MS];
}

export class ClockService extends Service implements AppFacing, AppClock {
  static readonly about = { title: "时钟", summary: "告诉应用现在几点", version: VERSION };

  readonly [appSurface] = ["now", "zone", "pause", "day"];
  readonly day: Source<readonly [from: number, to: number]>;
  private readonly home: Context;
  private readonly heap: ScheduledEvent[] = [];
  private nextSeq = 0;
  private virtualNow: number | undefined;
  private alarmTimer: ReturnType<typeof setTimeout> | undefined;
  private alarmAt: number | undefined;
  private draining = false;
  private disposed = false;

  constructor(ctx: Context) {
    super(ctx, "clock");
    this.home = ctx;
    const initialNow = this.now();
    const dayCell = cell(localDay(initialNow, this.zone(initialNow)));
    this.day = {
      getSnapshot: () => dayCell.getSnapshot(),
      subscribe: (listener) => dayCell.subscribe(listener),
    };
    ctx.effect(() => {
      let cancelDay: (() => void) | undefined;
      const arm = (): void => {
        const now = this.now();
        const current = localDay(now, this.zone(now));
        const prev = dayCell.getSnapshot();
        if (prev[0] !== current[0] || prev[1] !== current[1]) dayCell.set(current);
        cancelDay = this.scheduleAt(current[1], arm);
      };
      arm();
      return () => {
        this.disposed = true;
        cancelDay?.();
        this.clearAlarm();
        this.heap.length = 0;
      };
    }, "clock.day");
  }

  /** Milliseconds since the epoch. */
  now(): number {
    return this.virtualNow ?? Date.now();
  }

  /** Minutes this device's time is ahead of UTC at `at`, so an app can show local times. */
  zone(at: number = this.now()): number {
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

  /** Kernel only: schedules `task` on the logical event queue at `atMs` using a single shared physical alarm. */
  scheduleAt(atMs: number, task: () => void): () => void {
    if (this.disposed) return () => {};
    const targetMs = Number.isFinite(atMs) ? Math.trunc(atMs) : this.now();
    const event: ScheduledEvent = {
      atMs: targetMs,
      seq: this.nextSeq++,
      task,
      cancelled: false,
    };
    this.pushEvent(event);
    if (this.virtualNow === undefined) this.armPhysicalAlarm();
    return () => {
      event.cancelled = true;
    };
  }

  /** Kernel only: pins or advances logical time to `atMs`, draining due events tag-by-tag in `(atMs, seq)` order. */
  advanceTo(atMs: number): void {
    if (this.disposed || !Number.isFinite(atMs)) return;
    const truncated = Math.trunc(atMs);
    if (this.virtualNow === undefined) {
      this.clearAlarm();
      this.virtualNow = truncated;
      this.drainDue(truncated);
      this.virtualNow = truncated;
      return;
    }
    const target = Math.max(this.virtualNow, truncated);
    this.drainDue(target);
    this.virtualNow = target;
  }

  /** Kernel only: advances logical time by `ms` milliseconds, draining all due events along the way. */
  advanceBy(ms: number): void {
    if (!Number.isFinite(ms)) return;
    const delta = Math.max(0, Math.trunc(ms));
    this.advanceTo(this.now() + delta);
  }

  private clearAlarm(): void {
    if (this.alarmTimer !== undefined) {
      clearTimeout(this.alarmTimer);
      this.alarmTimer = undefined;
    }
    this.alarmAt = undefined;
  }

  private armPhysicalAlarm(): void {
    if (this.disposed || this.virtualNow !== undefined) return;
    const head = this.peekEvent();
    if (!head) {
      this.clearAlarm();
      return;
    }
    if (this.alarmTimer !== undefined && this.alarmAt !== undefined && head.atMs >= this.alarmAt) return;
    const now = Date.now();
    const delay = Math.max(0, Math.min(MAX_TIMEOUT_MS, head.atMs - now));
    const wakeAt = now + delay;
    if (this.alarmTimer !== undefined && this.alarmAt !== undefined && wakeAt >= this.alarmAt) return;
    this.clearAlarm();
    this.alarmAt = wakeAt;
    const timer = setTimeout(() => {
      this.alarmTimer = undefined;
      this.alarmAt = undefined;
      if (this.disposed || this.virtualNow !== undefined) return;
      this.drainDue(Date.now());
      this.armPhysicalAlarm();
    }, delay);
    unrefTimer(timer);
    this.alarmTimer = timer;
  }

  private drainDue(upToMs: number): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (!this.disposed) {
        const head = this.peekEvent();
        if (!head || head.atMs > upToMs) break;
        const tagMs = head.atMs;
        const due: ScheduledEvent[] = [];
        while (true) {
          const next = this.peekEvent();
          if (!next || next.atMs !== tagMs) break;
          const popped = this.popRaw();
          if (popped && !popped.cancelled) due.push(popped);
        }
        if (this.virtualNow !== undefined) this.virtualNow = tagMs;
        if (due.length === 0) continue;
        batch(() => {
          for (const ev of due) {
            if (ev.cancelled || this.disposed) continue;
            try {
              ev.task();
            } catch (err) {
              this.home.logger("clock").warn(err);
            }
          }
        });
      }
    } finally {
      this.draining = false;
    }
  }

  private peekEvent(): ScheduledEvent | undefined {
    while (this.heap.length > 0) {
      const top = this.heap[0];
      if (top && !top.cancelled) return top;
      this.popRaw();
    }
    return undefined;
  }

  private pushEvent(event: ScheduledEvent): void {
    let idx = this.heap.length;
    this.heap.push(event);
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      const parent = this.heap[parentIdx] as ScheduledEvent;
      if (compareEvent(parent, event) <= 0) break;
      this.heap[idx] = parent;
      idx = parentIdx;
    }
    this.heap[idx] = event;
  }

  private popRaw(): ScheduledEvent | undefined {
    const top = this.heap[0];
    const last = this.heap.pop();
    if (this.heap.length > 0 && last !== undefined) {
      let idx = 0;
      const len = this.heap.length;
      while (true) {
        const left = (idx << 1) + 1;
        if (left >= len) break;
        const right = left + 1;
        let smallest = left;
        if (right < len && compareEvent(this.heap[right] as ScheduledEvent, this.heap[left] as ScheduledEvent) < 0) {
          smallest = right;
        }
        const child = this.heap[smallest] as ScheduledEvent;
        if (compareEvent(last, child) <= 0) break;
        this.heap[idx] = child;
        idx = smallest;
      }
      this.heap[idx] = last;
    }
    return top;
  }
}
