import { backTo } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { bindUnwrappedCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { hueOf } from "./lib/ev.ts";
import { type EchoFace, EchoPage } from "./page.tsx";
import { EchoRecapLine } from "./recap.tsx";
import { echoStore } from "./store.ts";

export const inject = ["slots", "model.echo"];

export function apply(ctx: Context): void {
  const model = ctx["model.echo"];
  const echo = model.sources.echo;
  const cmds = bindUnwrappedCommands(model.commands, "echo");

  ctx.effect(() => {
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
      await cmds.setPref(
        key === "period"
          ? { period: value as "30d" | "90d" | "all" }
          : key === "sort"
            ? { sort: value as "start" | "came" | "city" | "out" }
            : key === "dismissedJobAt"
              ? { dismissedJobAt: Math.round(Number(value)) }
              : { intro: Boolean(value) },
      );
    },
    saveSeed: async (event, patch) => {
      await cmds.saveSeed({ event, ...patch });
    },
    saveWatch: async (input, existingId) =>
      (await cmds.saveWatch({ ...input, ...(existingId !== undefined ? { id: existingId } : {}) })).id,
    deleteWatch: async (target) => {
      await cmds.deleteWatch({ target });
    },
    saveAccount: async (input) =>
      await cmds.saveAccount({
        handles: [...input.accounts],
        ...(input.entityIds ? { entityIds: [...input.entityIds] } : {}),
        ...(input.newEntityTitle !== undefined ? { newEntityTitle: input.newEntityTitle } : {}),
      }),
    setAccountEntities: async (input) =>
      await cmds.setAccountEntities({
        accountKey: input.accountKey,
        entityIds: [...input.entityIds],
        ...(input.newEntityTitle !== undefined ? { newEntityTitle: input.newEntityTitle } : {}),
      }),
    removeAccount: async (accountKey) => {
      await cmds.removeAccount({ accountKey });
    },
    saveEventStructure: async (target, patch) => {
      await cmds.saveStructure({ target, ...patch });
    },
    addLink: async (target, url, opts) => {
      await cmds.addLink({ target, url, ...(opts ?? {}) });
    },
    judge: async (target, keys, verdict, role, meta) => {
      await cmds.judge({ target, keys, verdict, ...(role !== undefined ? { role } : {}), ...(meta ?? {}) });
    },
    revisit: async (target) => (await cmds.revisit({ target })).updated,
    keep: async (target, keys, hide) => {
      await cmds.keep({ target, keys, hide });
    },
    saveNote: async (target, text, credits) => {
      await cmds.saveNote({ target, text, ...credits });
    },
    publishNote: async (target, title, text, credits) => {
      await cmds.publishNote({ target, title, text, ...credits });
    },
    suggest: async (target, terms) => [...(await cmds.suggest({ target, terms })).queries],
    listen: async (target, seed, maxCalls) => {
      await cmds.listen({ target, maxCalls, ...seed });
    },
    listenWatch: async (target, maxCalls) => {
      await cmds.listen({ target, maxCalls });
    },
    stop: async (target) => {
      await cmds.stop({ target });
    },
    refreshService: async () => {
      await cmds.quota({ refresh: true }, { silent: true });
    },
    setProviderKey: async (provider, key) => {
      await cmds.setProviderKey({ provider, key });
    },
    saveCaps: async (run, month) => {
      await cmds.setQuota({ run, month });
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
