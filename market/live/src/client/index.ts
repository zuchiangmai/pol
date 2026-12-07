import { type ActionOutcome, backTo, cell } from "@pol/app-kit";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { LiveModel } from "../model.ts";
import { LiveNext, LiveRecap, LiveReview, LiveStrip } from "./boxes.tsx";
import { type LiveFace, LivePage } from "./page.tsx";
import { liveStore } from "./store.ts";

export const inject = ["slots", "model.live"];

const TICK = 30_000;
const POLL = 10_000;
const BUSY = 5_000;

async function unwrap<T>(pending: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await pending;
  if (res.ok) return res.data;
  throw new Error(res.error.messageKey);
}

function follower(model: LiveModel, held: Set<() => void>): (id: string) => () => void {
  return (id) => {
    let on = true;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const now = () => model.sources.live.getSnapshot();
    const ai = (): boolean => now().ai;
    const shown = (): boolean => document.visibilityState !== "hidden";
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
    void model.prepare?.(id);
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
  const cmds = bindCommands(model.commands, "live");

  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), TICK);
    return () => clearInterval(timer);
  }, "live.now");

  const held = new Set<() => void>();
  ctx.effect(
    () => () => {
      for (const stop of [...held]) stop();
    },
    "live.follow",
  );

  const face: LiveFace = {
    hooks: { live: model.sources.live, now },
    say: async (event, text, options) => {
      await unwrap(
        cmds.ask({
          event,
          text,
          ...(options?.named !== undefined ? { named: options.named } : {}),
          ...(options?.re !== undefined ? { re: options.re } : {}),
        }),
      );
    },
    like: async (event, thought, on) => {
      await unwrap(cmds.lean({ event, thought, on }));
    },
    hide: async (event, thought) => {
      await unwrap(cmds.hide({ event, thought }));
    },
    restore: async (event, thought) => {
      await unwrap(cmds.restore({ event, thought }));
    },
    mark: async (event, thought, as, of) => {
      await unwrap(cmds.mark({ event, thought, as, ...(of !== undefined ? { of } : {}) }));
    },
    unmark: async (event, thought) => {
      await unwrap(cmds.unmark({ event, thought }));
    },
    seal: async (event, input) => {
      await unwrap(
        cmds.seal({
          event,
          ...(input?.title !== undefined ? { title: input.title } : {}),
          ...(input?.about !== undefined ? { about: input.about } : {}),
        }),
      );
    },
    draftAbout: async (event) => {
      const out = await unwrap(cmds.draftAbout({ event }));
      return out.about;
    },
    follow: follower(model, held),
    backTo,
  };
  const store = liveStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "live", locale: "live", store, inject: () => face }, LivePage));
  const places = [
    ["events.strip", LiveStrip],
    ["events.next", LiveNext],
    ["events.recap", LiveRecap],
  ] as const;
  for (const [name, part] of places)
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: "live", order: 10, locale: "live", inject: () => face }, part));
  ctx.slots.inject("curate.review", () =>
    ctx.slots.register({ name: "curate.review", id: "live", order: 10, locale: "live", inject: () => face }, LiveReview),
  );
}
