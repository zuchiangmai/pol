import { type ActionOutcome, cell, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import { qrFigure } from "@pol/contract/view";
import type { NameService } from "@pol/names";
import { bindCommands } from "@pol/ui/helpers";
import type { ReviewEventInput } from "@pol-market/events";
import type { Context } from "cordis";
import type { CurateFormsSnap } from "../model.ts";
import { CurateBanner, CurateDuty, TodayRow } from "./fills.tsx";
import type { CurateActions, CurateDevice, CurateFace, EventsFace, FillFace, NameOf } from "./kit.ts";
import { CuratePage } from "./page.tsx";
import { curateStore } from "./store.ts";

const EMPTY_FORMS: Source<CurateFormsSnap> = cell<CurateFormsSnap>({
  loaded: true,
  online: true,
  defs: new Map(),
  feedback: [],
  applications: [],
  vetting: [],
});

export const inject = ["slots", "model.curate"];

const PLACES = {
  "curate.review": { kind: "list", scope: "root" },
  "curate.row": { kind: "list", scope: "root" },
  "curate.place": { kind: "list", scope: "root" },
  "curate.section": { kind: "list", scope: "root" },
} as const;

function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "curate.minute");
  return now;
}

function namesOf(ctx: Context): Source<NameOf> {
  const lookup = (): NameOf => {
    const names = ctx.get("names", false) as NameService | undefined;
    const fn = (did: string): string => {
      if (did !== "" && !did.startsWith("did:")) return did;
      return names?.of(did) ?? shortName(did);
    };
    return Object.assign(fn, {
      handle: (did: string) => names?.handle(did),
      known: names?.known() ?? [],
    });
  };
  const names = cell<NameOf>(lookup());
  ctx.on("names/changed", () => names.set(lookup()));
  return names;
}

const SITE = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
function canonical(): string {
  try {
    const v = JSON.parse(localStorage.getItem(SITE) ?? "null") as { at?: unknown; canonical?: unknown; aliases?: unknown } | null;
    if (v && v.at === location.origin && typeof v.canonical === "string" && ORIGIN.test(v.canonical) && Array.isArray(v.aliases)) {
      return v.canonical;
    }
  } catch {}
  return location.origin;
}

const device: CurateDevice = {
  publicUrl: (path) => new URL(path, `${canonical()}/`).href,
  async copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },
  async saveQrImage(title, label, url) {
    try {
      const fig = qrFigure(url);
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = 720;
      const g = canvas.getContext("2d");
      if (!g) return false;
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = "#111827";
      g.textAlign = "center";
      g.font = "700 26px system-ui, -apple-system, sans-serif";
      g.fillText(Array.from(title.trim()).slice(0, 20).join(""), 300, 74);
      g.fillStyle = "#6b7280";
      g.font = "600 18px system-ui, -apple-system, sans-serif";
      g.fillText(label, 300, 112);
      const qrBox = 380;
      const cellPx = Math.max(4, Math.floor(qrBox / Math.max(1, fig.size)));
      const side = fig.size * cellPx;
      const ox = Math.floor((canvas.width - side) / 2);
      const oy = 152;
      g.save();
      g.translate(ox, oy);
      g.scale(cellPx, cellPx);
      g.fillStyle = "#111827";
      g.fill(new Path2D(fig.path));
      g.restore();
      g.fillStyle = "#6b7280";
      g.font = "500 15px ui-monospace, Menlo, monospace";
      g.fillText(url.replace(/^https?:\/\//, "").slice(0, 48), 300, oy + side + 54);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) return false;
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safeName = `${title}-${label}`.replace(/[\\/:*?"<>|]+/g, "-").trim() || "qr";
      a.href = href;
      a.download = `${safeName}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      return true;
    } catch {
      return false;
    }
  },
};

async function runOrThrow(pending: Promise<ActionOutcome<unknown>>): Promise<boolean> {
  const out = await pending;
  if (!out.ok) throw new Error(out.error.messageKey);
  return true;
}

export function apply(ctx: Context): void {
  const model = ctx["model.curate"];
  const cmds = bindCommands(model.commands, "curate");
  const reviewEvent = async (input: ReviewEventInput): Promise<ActionOutcome<void>> => {
    const out = await cmds.review({
      id: input.key.event,
      city: input.key.city,
      decision: input.decision,
      ...(input.decision === "decline" ? { reason: input.reason } : {}),
    });
    if (!out.ok) return out;
    return { ok: true, data: undefined };
  };
  const actions: CurateActions = {
    pass: (list, note) =>
      list.length === 0
        ? Promise.resolve(false)
        : runOrThrow(cmds.approve({ ids: list.map((e) => e.id), ...(note !== undefined ? { note } : {}) })),
    decline: (list, why, note) =>
      list.length === 0
        ? Promise.resolve(false)
        : runOrThrow(cmds.reject({ ids: list.map((e) => e.id), reason: why, ...(note !== undefined ? { note } : {}) })),
    bin: (e, on) => runOrThrow(cmds.bin({ id: e.id, on })),
    setHosts: (e, hosts) => (hosts.length === 0 ? Promise.resolve(false) : runOrThrow(cmds.setHosts({ id: e.id, hosts }))),
    addPlace: (name) => (name.trim() === "" ? Promise.resolve(false) : runOrThrow(cmds.addPlace({ name }))),
    removePlace: (name) => runOrThrow(cmds.removePlace({ name })),
    setAllowVisitors: (on) => runOrThrow(cmds.setAllowVisitors({ on })),
    reviewEvent,
    reviewApplication: (entryId, status, note) =>
      runOrThrow(cmds.reviewApplication({ id: entryId, status, ...(note !== undefined ? { note } : {}) })),
    setFormOpen: (def, open) =>
      runOrThrow(cmds.setFormOpen({ scope: def.scope, target: def.target, open, title: def.title, fields: def.fields })),
  };
  const clock = minute(ctx);
  const face: CurateFace = {
    hooks: { curate: model.sources.curate, forms: model.sources.forms ?? EMPTY_FORMS, names: namesOf(ctx), clock },
    ...actions,
    ...device,
  };
  const store = curateStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "curate", locale: "curate", children: PLACES, store, inject: () => face }, CuratePage),
  );

  const fill: FillFace = { hooks: { curate: model.sources.curate, clock } };
  const events: EventsFace = { ...fill, reviewEvent };
  ctx.slots.inject("events.banner", () =>
    ctx.slots.register({ name: "events.banner", id: "curate", order: 10, locale: "curate", inject: () => events }, CurateBanner),
  );
  ctx.slots.inject("events.duties", () =>
    ctx.slots.register({ name: "events.duties", id: "curate", order: 10, locale: "curate", inject: () => events }, CurateDuty),
  );
  ctx.slots.inject("embassy.today", () =>
    ctx.slots.register({ name: "embassy.today", id: "curate", order: 10, locale: "curate", inject: () => fill }, TodayRow),
  );
}
