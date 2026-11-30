import { readSafeFrom } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { EchoFace } from "./face.ts";
import { hueOf } from "./lib/ev.ts";
import { EchoPage } from "./page.tsx";
import { EchoRecapLine } from "./recap.tsx";
import { echoStore } from "./store.ts";

export const inject = ["slots", "model.echo"];

export function apply(ctx: Context): void {
  const model = ctx["model.echo"];
  const echo = model.sources.echo;

  const actions = withSaid(
    {
      setPref: model.setPref,
      saveSeed: model.saveSeed,
      saveWatch: model.saveWatch,
      saveEventStructure: model.saveEventStructure,
      addLink: model.addLink,
      judge: model.judge,
      revisit: model.revisit,
      keep: model.keep,
      saveNote: model.saveNote,
      publishNote: model.publishNote,
      suggest: model.suggest,
      listen: model.listen,
      listenWatch: model.listenWatch,
      stop: model.stop,
      refreshService: model.refreshService,
      setProviderKey: model.setProviderKey,
      saveCaps: model.saveCaps,
    },
    "echo",
  );

  ctx.effect(() => {
    void model.refreshService();
    const timer = setInterval(() => {
      const snap = echo.getSnapshot();
      for (const [targetId, job] of snap.jobs) {
        if (job.state === "running" || job.state === "judging") {
          void model.pollJob(targetId);
        }
      }
    }, 2_500);
    return () => clearInterval(timer);
  });

  const face: EchoFace = {
    hooks: { echo, pref: model.sources.pref, recap: model.sources.recap },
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
    backTo: (fallback) => readSafeFrom(location.search, fallback),
  };

  const store = echoStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "echo", locale: "echo", store, inject: () => face }, EchoPage));
  ctx.slots.inject("events.recap", () =>
    ctx.slots.register({ name: "events.recap", id: "echo", order: 30, locale: "echo", inject: () => face }, EchoRecapLine),
  );
}
