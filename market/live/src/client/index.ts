// 现场's interface plugin, as DeepSeek Harness writes one: it injects the slot
// registry and the model the door provides for the app (packages/device
// views.ts show), registers 现场's page under its name in `main`, and its
// boxes in the places other apps leave for it, each under the name V0.2
// filled: 想法 and the recap on an event's page (events.says, events.live, 活动
// market/events model.ts), and a line in 策展 (curate.review). When the app
// unloads, the model goes, this plugin stops, and its registrations with it.
//
// What needs a timer or the page is here, in `apply`, not in a component
// (dsh's interface adapter; zumind 0160): the time, told again every half
// minute (what is under way, today, over); and, while a room is shown, keeping
// its summary fresh as V0.2's page did (its watch): looking at once, then
// every ten seconds asking the model whether to poke the city's AI or only
// look (poll), five seconds after it says it is summarising looking again,
// and nothing while the page is hidden. The components are given them as
// sources and a function, and draw.

import { cell } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { LiveModel } from "../model.ts";
import { LiveRecap, LiveReview, LiveSays } from "./boxes.tsx";
import type { LiveFace } from "./face.ts";
import { LivePage } from "./page.tsx";

export const inject = ["slots", "model.live"];

/** How often the time is told again. */
const TICK = 30_000;
/** While a room is shown: how often to ask whether to poke or look; once it says it is summarising, how soon to look again. */
const POLL = 10_000;
const BUSY = 5_000;

/**
 * A registry that takes any place's name: 策展's place is left by its view that came with pol and is not rewritten yet
 * (its `places`), named there and not in dsh's SlotMap, so this entry goes in through it, as the React layer registers
 * that view's. Once 策展 declares its places in its own model, this is the typed register (market/curate).
 */
interface AnyPlace {
  inject(name: string, register: () => () => void): () => void;
  register(options: object, component: unknown): () => void;
}

/**
 * Keeps the summary of event `id`'s room fresh while it is shown, until what it returns is called. Only while the
 * city's AI is here (the model says so): without it there is nothing to ask.
 */
function follower(model: LiveModel, held: Set<() => void>): (id: string) => () => void {
  return (id) => {
    let on = true;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const now = () => model.sources.live.getSnapshot();
    const ai = (): boolean => now().ai;
    const shown = (): boolean => document.visibilityState !== "hidden";
    /** After asking: while the city's AI says it is summarising, look again soon. */
    const then = (): void => {
      clearTimeout(soon);
      if (on && now().rooms.get(id)?.heard === "busy") soon = setTimeout(() => void look(), BUSY);
    };
    const look = async (): Promise<void> => {
      if (!on || !ai() || !shown()) return;
      try {
        await model.ask(id, false);
      } catch {
        return;
      }
      then();
    };
    const poll = async (): Promise<void> => {
      if (!on || !ai() || !shown()) return;
      try {
        await model.poll(id);
      } catch {
        return;
      }
      then();
    };
    void look();
    const timer = setInterval(() => void poll(), POLL);
    const back = (): void => void look();
    document.addEventListener("visibilitychange", back);
    const stop = (): void => {
      on = false;
      clearInterval(timer);
      clearTimeout(soon);
      document.removeEventListener("visibilitychange", back);
      held.delete(stop);
    };
    held.add(stop);
    return stop;
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.live"];
  // What an action throws is in source words (the model's REFUSED); it reaches the page in the person's.
  const acts = withSaid(
    { say: model.say, like: model.like, hide: model.hide, restore: model.restore, seed: model.seed, collect: model.collect },
    "live",
  );

  // The time, told again every half minute while the plugin is up.
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), TICK);
    return () => clearInterval(timer);
  }, "live.now");

  // The rooms being followed stop with the plugin, if a page has not let go of them yet.
  const held = new Set<() => void>();
  ctx.effect(
    () => () => {
      for (const stop of [...held]) stop();
    },
    "live.follow",
  );

  const face: LiveFace = { hooks: { live: model.sources.live, now }, ...acts, follow: follower(model, held) };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "live", locale: "live", inject: () => face }, LivePage));
  // 活动's page of one event leaves events.says and events.live (market/events model.ts EventsPlaces).
  ctx.slots.inject("events.says", () =>
    ctx.slots.register({ name: "events.says", id: "live", order: 10, locale: "live", inject: () => face }, LiveSays),
  );
  ctx.slots.inject("events.live", () =>
    ctx.slots.register({ name: "events.live", id: "live", order: 10, locale: "live", inject: () => face }, LiveRecap),
  );
  const places = ctx.slots as unknown as AnyPlace;
  places.inject("curate.review", () =>
    places.register({ name: "curate.review", id: "live", order: 10, locale: "live", inject: () => face }, LiveReview),
  );
}
