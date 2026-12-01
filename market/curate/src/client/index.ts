import { cell, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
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
};

export function apply(ctx: Context): void {
  const model = ctx["model.curate"];
  const said = withSaid(model, "curate");
  const actions: CurateActions = {
    pass: said.pass,
    decline: said.decline,
    bin: said.bin,
    setHosts: said.setHosts,
    addPlace: said.addPlace,
    removePlace: said.removePlace,
    setAllowVisitors: said.setAllowVisitors,
    reviewEvent: said.reviewEvent,
    reviewApplication: (entryId, status, note) =>
      said.reviewApplication ? said.reviewApplication(entryId, status, note) : Promise.reject(new Error("暂不支持审理申请")),
    setFormOpen: (def, open) => (said.setFormOpen ? said.setFormOpen(def, open) : Promise.reject(new Error("暂不支持调整表单状态"))),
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
  const events: EventsFace = { ...fill, reviewEvent: actions.reviewEvent };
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
