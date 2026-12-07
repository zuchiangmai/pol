import { type ActionOutcome, backTo } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { hueOf } from "./lib/ev.ts";
import { type EchoFace, EchoPage } from "./page.tsx";
import { EchoRecapLine } from "./recap.tsx";
import { echoStore } from "./store.ts";

export const inject = ["slots", "model.echo"];

async function unwrap<T>(pending: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await pending;
  if (res.ok) return res.data;
  throw new Error(res.error.messageKey);
}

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
      await unwrap(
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
      await unwrap(cmds.saveSeed({ event, ...patch }));
    },
    saveWatch: async (input, existingId) => {
      const out = await unwrap(cmds.saveWatch({ ...input, ...(existingId !== undefined ? { id: existingId } : {}) }));
      return out.id;
    },
    saveEventStructure: async (target, patch) => {
      await unwrap(cmds.saveStructure({ target, ...patch }));
    },
    addLink: async (target, url, opts) => {
      await unwrap(cmds.addLink({ target, url, ...(opts ?? {}) }));
    },
    judge: async (target, keys, verdict, role, meta) => {
      await unwrap(cmds.judge({ target, keys, verdict, ...(role !== undefined ? { role } : {}), ...(meta ?? {}) }));
    },
    revisit: async (target) => {
      const out = await unwrap(cmds.revisit({ target }));
      return out.updated;
    },
    keep: async (target, keys, hide) => {
      await unwrap(cmds.keep({ target, keys, hide }));
    },
    saveNote: async (target, text) => {
      await unwrap(cmds.saveNote({ target, text }));
    },
    publishNote: async (target, title, text) => {
      await unwrap(cmds.publishNote({ target, title, text }));
    },
    suggest: async (target, terms) => {
      const out = await unwrap(cmds.suggest({ target, terms }));
      return [...out.queries];
    },
    listen: async (target, seed, maxCalls) => {
      await unwrap(cmds.listen({ target, maxCalls, ...seed }));
    },
    listenWatch: async (target, maxCalls) => {
      await unwrap(cmds.listen({ target, maxCalls }));
    },
    stop: async (target) => {
      await unwrap(cmds.stop({ target }));
    },
    refreshService: async () => {
      await unwrap(cmds.quota({ refresh: true }, { silent: true }));
    },
    setProviderKey: async (provider, key) => {
      await unwrap(cmds.setProviderKey({ provider, key }));
    },
    saveCaps: async (run, month) => {
      await unwrap(cmds.setQuota({ run, month }));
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
