import { backTo, unwrapOutcome } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { hueOf } from "./lib/ev.ts";
import { type EchoFace, EchoPage } from "./page.tsx";
import { EchoRecapLine } from "./recap.tsx";
import { echoStore } from "./store.ts";

export const inject = ["slots", "model.echo"];

export function apply(ctx: Context): void {
  const model = ctx["model.echo"];
  const echo = model.sources.echo;
  const cmds = bindCommands(model.commands, "echo");

  ctx.effect(() => {
    void cmds.quota({ refresh: true }, { silent: true });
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
    setPref: async (key, value) => {
      await unwrapOutcome(
        cmds.setPref(
          key === "period"
            ? { period: value as "30d" | "90d" | "all" }
            : key === "sort"
              ? { sort: value as "start" | "came" | "city" | "out" }
              : { intro: Boolean(value) },
        ),
      );
    },
    saveSeed: async (event, patch) => {
      await unwrapOutcome(cmds.saveSeed({ event, ...patch }));
    },
    saveWatch: async (input, existingId) => {
      const out = await unwrapOutcome(cmds.saveWatch({ ...input, ...(existingId !== undefined ? { id: existingId } : {}) }));
      return out.id;
    },
    saveEventStructure: async (target, patch) => {
      await unwrapOutcome(cmds.saveStructure({ target, ...patch }));
    },
    addLink: async (target, url, opts) => {
      await unwrapOutcome(cmds.addLink({ target, url, ...(opts ?? {}) }));
    },
    judge: async (target, keys, verdict, role, meta) => {
      await unwrapOutcome(cmds.judge({ target, keys, verdict, ...(role !== undefined ? { role } : {}), ...(meta ?? {}) }));
    },
    revisit: async (target) => {
      const out = await unwrapOutcome(cmds.revisit({ target }));
      return out.updated;
    },
    keep: async (target, keys, hide) => {
      await unwrapOutcome(cmds.keep({ target, keys, hide }));
    },
    saveNote: async (target, text) => {
      await unwrapOutcome(cmds.saveNote({ target, text }));
    },
    publishNote: async (target, title, text) => {
      await unwrapOutcome(cmds.publishNote({ target, title, text }));
    },
    suggest: async (target, terms) => {
      const out = await unwrapOutcome(cmds.suggest({ target, terms }));
      return [...out.queries];
    },
    listen: async (target, seed, maxCalls) => {
      await unwrapOutcome(cmds.listen({ target, maxCalls, ...seed }));
    },
    listenWatch: async (target, maxCalls) => {
      await unwrapOutcome(cmds.listen({ target, maxCalls }));
    },
    stop: async (target) => {
      await unwrapOutcome(cmds.stop({ target }));
    },
    refreshService: async () => {
      await unwrapOutcome(cmds.quota({ refresh: true }, { silent: true }));
    },
    setProviderKey: async (provider, key) => {
      await unwrapOutcome(cmds.setProviderKey({ provider, key }));
    },
    saveCaps: async (run, month) => {
      await unwrapOutcome(cmds.setQuota({ run, month }));
    },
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
    backTo,
  };

  const store = echoStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "echo", locale: "echo", store, inject: () => face }, EchoPage));
  ctx.slots.inject("events.recap", () =>
    ctx.slots.register({ name: "events.recap", id: "echo", order: 30, locale: "echo", inject: () => face }, EchoRecapLine),
  );
}
