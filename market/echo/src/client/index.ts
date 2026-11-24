// 回声's interface plugin, as DeepSeek Harness writes one: it injects the slot
// registry and the model the door provides for the app (packages/device
// views.ts show), registers 回声's page under its name in `main`, and its
// block in the place an event's page leaves for it (events.echo). What
// touches the browser is here, in `apply`, not in a component (dsh's
// interface adapter; zumind 0160): drawing the share card on a canvas, and
// hearing the page's keys for the review. The components are given them as
// actions and draw. When the app unloads, the model goes, this plugin stops,
// and its registrations with it.

import { withSaid } from "@pol/ui/helpers";
import { domain } from "@pol/locale/words";
import type { Context } from "cordis";
import { EchoBlock } from "./block.tsx";
import type { BlockFace, EchoFace } from "./face.ts";
import { dayOf, hueOf } from "./lib/ev.ts";
import { EchoPage } from "./page.tsx";

export const inject = ["slots", "model.echo"];

export function apply(ctx: Context): void {
  const model = ctx["model.echo"];
  const echo = model.sources.echo;
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
  const actions = withSaid(
    {
      setPref: model.setPref,
      setCat: model.setCat,
      note: model.note,
      keep: model.keep,
      listen: model.listen,
      stop: model.stop,
      verdict: model.verdict,
      suggest: model.suggest,
      addLink: model.addLink,
      saveSettings: model.saveSettings,
    },
    "echo",
  );
  const face: EchoFace = {
    hooks: { echo, pref: model.sources.pref },
    ...actions,
    async shareCard(m) {
      // The card's code (a canvas, the city's mark) is loaded when a card is first drawn.
      const { shareCard } = await import("./lib/card.ts");
      const age = dayOf(Date.now(), m.e);
      const t = domain("echo");
      return shareCard({
        e: m.e,
        m,
        city: echo.getSnapshot().city,
        hue: hueOf(m.e),
        mark: age >= 30 ? "" : t("截至第 {n} 天", { n: Math.max(0, age) }),
        domain: location.host,
        t,
      });
    },
    keys(heard) {
      document.addEventListener("keydown", heard);
      return () => document.removeEventListener("keydown", heard);
    },
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "echo", locale: "echo", inject: () => face }, EchoPage));

  // 活动's page of one event leaves the place events.echo (market/events model.ts EventsPlaces): the block goes there.
  const block: BlockFace = { hooks: { echo } };
  ctx.slots.inject("events.echo", () =>
    ctx.slots.register({ name: "events.echo", id: "echo", order: 10, locale: "echo", inject: () => block }, EchoBlock),
  );
}
