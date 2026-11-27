// Interface plugin for `@pol-market/echo`:
// - Registers `/echo` into `main` (key `"echo"`) and `EchoBlock` into `events.echo` on event pages;
// - Keeps all browser capabilities (canvas share-card rendering, keyboard shortcut listener,
//   `window.print`, and background polling of active `svc.echo` jobs) inside `apply`,
//   disposing cleanly when the app fiber unloads.

import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { EchoBlock } from "./block.tsx";
import type { BlockFace, EchoFace } from "./face.ts";
import { hueOf } from "./lib/ev.ts";
import { EchoPage } from "./page.tsx";
import { echoStore } from "./store.ts";

export const inject = ["slots", "model.echo"];

export function apply(ctx: Context): void {
  const model = ctx["model.echo"];
  const echo = model.sources.echo;

  const actions = withSaid(
    {
      setPref: model.setPref,
      saveSeed: model.saveSeed,
      addLink: model.addLink,
      judge: model.judge,
      revisit: model.revisit,
      keep: model.keep,
      saveNote: model.saveNote,
      publishNote: model.publishNote,
      suggest: model.suggest,
      listen: model.listen,
      stop: model.stop,
      refreshService: model.refreshService,
      setProviderKey: model.setProviderKey,
      saveCaps: model.saveCaps,
    },
    "echo",
  );

  // Refresh `svc.echo` channel/quota state once when a coordinator or resident opens the app,
  // and poll active discovery jobs every 2.5s while any job is running or judging.
  ctx.effect(() => {
    void model.refreshService();
    const timer = setInterval(() => {
      const snap = echo.getSnapshot();
      for (const [eventId, job] of snap.jobs) {
        if (job.state === "running" || job.state === "judging") {
          void model.pollJob(eventId);
        }
      }
    }, 2_500);
    return () => clearInterval(timer);
  });

  const face: EchoFace = {
    hooks: { echo, pref: model.sources.pref },
    ...actions,
    async shareCard(report, ratio) {
      const { renderShareCard } = await import("./lib/card.ts");
      const t = domain("echo");
      return renderShareCard({
        report,
        ratio,
        city: echo.getSnapshot().city,
        hue: hueOf(report.event),
        domain: location.host,
        t,
      });
    },
    keys(heard) {
      document.addEventListener("keydown", heard);
      return () => document.removeEventListener("keydown", heard);
    },
    print() {
      window.print();
    },
  };

  const store = echoStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "echo", locale: "echo", store, inject: () => face }, EchoPage));

  const blockFace: BlockFace = {
    hooks: { echo },
    addLink: actions.addLink,
  };
  ctx.slots.inject("events.echo", () =>
    ctx.slots.register({ name: "events.echo", id: "echo", order: 10, locale: "echo", inject: () => blockFace }, EchoBlock),
  );
}
