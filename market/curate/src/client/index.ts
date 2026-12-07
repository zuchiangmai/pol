import { type ActionOutcome, cell, isSource, type Source, type Tile, unwrapCommands } from "@pol/app-kit";
import { qrFigure } from "@pol/contract/view";
import { bindCommands, createObjectUrlPool, namesCell, type ObjectUrlPool, sentence } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { ReviewEventInput } from "@pol-market/events";
import type { Context } from "cordis";
import type { CurateFormsSnap } from "../model.ts";
import {
  CurateGapsCard,
  type CurateGapsFace,
  CurateGapsQuick,
  CurateInboxCard,
  type CurateInboxFace,
  CurateInboxQuick,
  type SiblingQueues,
  ZERO_SIBLINGS,
} from "./card.tsx";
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

const SIBLING_MODELS = ["spaces", "archive", "embassy", "echo"] as const;

function tileWaitingOf(tile: Source<Tile> | undefined): number {
  if (!tile) return 0;
  const raw = tile.getSnapshot()?.waiting;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

function siblingQueues(ctx: Context): Source<SiblingQueues> {
  const state = cell<SiblingQueues>(ZERO_SIBLINGS);
  const stops = new Map<string, { readonly tile: Source<Tile>; readonly off: () => void }>();

  const readTile = (name: string): Source<Tile> | undefined => {
    const svc: unknown = ctx.get(`model.${name}`, false);
    if (svc === null || typeof svc !== "object") return undefined;
    const candidate = (svc as { readonly tile?: unknown }).tile;
    return isSource(candidate) ? (candidate as Source<Tile>) : undefined;
  };

  const refresh = (): void => {
    const prev = state.getSnapshot();
    const next: SiblingQueues = {
      spaces: tileWaitingOf(stops.get("spaces")?.tile ?? readTile("spaces")),
      archive: tileWaitingOf(stops.get("archive")?.tile ?? readTile("archive")),
      embassy: tileWaitingOf(stops.get("embassy")?.tile ?? readTile("embassy")),
      echo: tileWaitingOf(stops.get("echo")?.tile ?? readTile("echo")),
    };
    if (prev.spaces === next.spaces && prev.archive === next.archive && prev.embassy === next.embassy && prev.echo === next.echo) {
      return;
    }
    state.set(next);
  };

  const syncOne = (name: (typeof SIBLING_MODELS)[number]): void => {
    const nextTile = readTile(name);
    const held = stops.get(name);
    if (held?.tile === nextTile) {
      refresh();
      return;
    }
    held?.off();
    stops.delete(name);
    if (nextTile) {
      stops.set(name, { tile: nextTile, off: nextTile.subscribe(refresh) });
    }
    refresh();
  };

  ctx.effect(() => {
    for (const name of SIBLING_MODELS) syncOne(name);
    const off = ctx.on("internal/service", (svcName) => {
      for (const name of SIBLING_MODELS) {
        if (svcName === `model.${name}`) syncOne(name);
      }
    });
    return () => {
      off();
      for (const held of stops.values()) held.off();
      stops.clear();
    };
  }, "curate.siblings");

  return state;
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

function deviceOf(ctx: Context, pool: ObjectUrlPool): CurateDevice {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  ctx.effect(
    () => () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
    "curate.qr-timers",
  );
  let seq = 0;
  return {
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
        const lease = pool.acquire(`qr:${++seq}`, blob, "image/png");
        const a = document.createElement("a");
        const safeName = `${title}-${label}`.replace(/[\\/:*?"<>|]+/g, "-").trim() || "qr";
        a.href = lease.url;
        a.download = `${safeName}.png`;
        a.click();
        const timer = setTimeout(() => {
          timers.delete(timer);
          lease.release();
        }, 1000);
        timers.add(timer);
        return true;
      } catch {
        return false;
      }
    },
  };
}

async function runOk(pending: Promise<unknown>): Promise<boolean> {
  await pending;
  return true;
}

export function apply(ctx: Context): void {
  const model = ctx["model.curate"];
  const cmds = bindCommands(model.commands, "curate");
  const api = unwrapCommands(cmds);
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
        : runOk(api.approve({ ids: list.map((e) => e.id), ...(note !== undefined ? { note } : {}) })),
    decline: (list, why, note) =>
      list.length === 0
        ? Promise.resolve(false)
        : runOk(api.reject({ ids: list.map((e) => e.id), reason: why, ...(note !== undefined ? { note } : {}) })),
    bin: (e, on) => runOk(api.bin({ id: e.id, on })),
    setHosts: (e, hosts) => (hosts.length === 0 ? Promise.resolve(false) : runOk(api.setHosts({ id: e.id, hosts }))),
    addPlace: (name) => (name.trim() === "" ? Promise.resolve(false) : runOk(api.addPlace({ name }))),
    removePlace: (name) => runOk(api.removePlace({ name })),
    setAllowVisitors: (on) => runOk(api.setAllowVisitors({ on })),
    reviewEvent,
    reviewApplication: (entryId, status, note) =>
      runOk(api.reviewApplication({ id: entryId, status, ...(note !== undefined ? { note } : {}) })),
    setFormOpen: (def, open) =>
      runOk(api.setFormOpen({ scope: def.scope, target: def.target, open, title: def.title, fields: def.fields })),
  };
  const clock = minute(ctx);
  const names = namesCell(
    ctx,
    (snap): NameOf => Object.assign((did: string) => snap.of(did), { handle: snap.handle, known: snap.known() }),
  );
  const pool = createObjectUrlPool(ctx, "curate.qr-urls");
  const face: CurateFace = {
    hooks: { curate: model.sources.curate, forms: model.sources.forms ?? EMPTY_FORMS, names, clock },
    ...actions,
    ...deviceOf(ctx, pool),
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

  const forms = model.sources.forms ?? EMPTY_FORMS;
  const siblings = siblingQueues(ctx);
  const inboxFace: CurateInboxFace = {
    hooks: { curate: model.sources.curate, forms, siblings, clock },
  };
  const inboxWidget: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
    page: "admin",
    for: ["coordinator", "curator"],
    what: () => sentence("curate", "Pending event reviews and city queues"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "curate/inbox",
        label: () => sentence("curate", "Action Inbox"),
        order: 0,
        locale: "curate",
        inject: () => ({ ...inboxFace, widget: inboxWidget }),
      },
      CurateInboxCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "curate/inbox",
        locale: "curate",
        inject: () => inboxFace,
      },
      CurateInboxQuick,
    ),
  );

  const gapsFace: CurateGapsFace = {
    hooks: { curate: model.sources.curate, clock },
  };
  const gapsWidget: DeskWidget = {
    shape: "medium",
    shapes: ["large"],
    page: "admin",
    for: ["coordinator", "curator"],
    what: () => sentence("curate", "Next 7 days across top venues"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "curate/gaps",
        label: () => sentence("curate", "Schedule Gaps"),
        order: 20,
        locale: "curate",
        inject: () => ({ ...gapsFace, widget: gapsWidget }),
      },
      CurateGapsCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "curate/gaps",
        locale: "curate",
        inject: () => gapsFace,
      },
      CurateGapsQuick,
    ),
  );
}
