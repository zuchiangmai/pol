import { cell, derive, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { sentence, withSaid } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { Ev, EventsFormsSnap, EventsModel, Picture } from "../model.ts";
import { EventsCard, type EventsCardFace, EventsFeatured, EventsSeasons, nextOptions } from "./card.tsx";
import { CardEventFootprint, type CardFootprintFace } from "./card-footprint.tsx";
import { type Dump, type EventsActions, type EventsDevice, type EventsFace, eventsUiStore, type NameOf } from "./kit.ts";
import { EventsPage } from "./page.tsx";
import { SeasonsSection } from "./seasons-section.tsx";

const EMPTY_FORMS: Source<EventsFormsSnap> = cell<EventsFormsSnap>({ loaded: true, defs: new Map(), entries: [] });

export const inject = ["slots", "model.events"];

const PLACES = {
  "events.strip": { kind: "list", scope: "root" },
  "events.next": { kind: "list", scope: "root" },
  "events.promote": { kind: "list", scope: "root" },
  "events.recap": { kind: "list", scope: "root" },
  "events.toolbox": { kind: "list", scope: "root" },
  "events.banner": { kind: "list", scope: "root" },
  "events.duties": { kind: "list", scope: "root" },
  "events.out": { kind: "list", scope: "root" },
  "events.new": { kind: "list", scope: "root" },
  "events.guest": { kind: "list", scope: "root" },
  "events.person": { kind: "list", scope: "root" },
} as const;

function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "events.minute");
  return now;
}

function namesOf(ctx: Context): Source<NameOf> {
  const lookup = (): NameOf => {
    const names = ctx.get("names", false) as NameService | undefined;
    const fn = (did: string, fallback?: string): string => {
      if (did !== "" && !did.startsWith("did:")) return did;
      return names?.of(did) ?? (fallback || shortName(did));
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
function site(): { canonical: string; aliases: string[] } | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(SITE) ?? "null") as { at?: unknown; canonical?: unknown; aliases?: unknown } | null;
    if (v && v.at === location.origin && typeof v.canonical === "string" && ORIGIN.test(v.canonical) && Array.isArray(v.aliases)) {
      return { canonical: v.canonical, aliases: v.aliases.filter((s): s is string => typeof s === "string" && ORIGIN.test(s)) };
    }
  } catch {}
  return undefined;
}
const publicUrl = (path: string): string => new URL(path, `${site()?.canonical ?? location.origin}/`).href;
const ours = (url: string): boolean => {
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  const known = site();
  return origin === location.origin || origin === known?.canonical || !!known?.aliases.includes(origin);
};

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  const was = document.activeElement;
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  if (was instanceof HTMLElement) was.focus({ preventScroll: true });
  return ok;
}

const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

function save(name: string, text: string, type: string): Dump | undefined {
  if (framed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return undefined;
}

async function picture(file: File): Promise<Picture> {
  if (!/^image\//.test(file.type)) throw new Error("Images only");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error("Couldn’t read this image."));
      i.src = url;
    });
    const k = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
    let q = 0.82;
    let src = c.toDataURL("image/jpeg", q);
    while (src.length > 400_000 && q > 0.4) {
      q -= 0.12;
      src = c.toDataURL("image/jpeg", q);
    }
    const [head = "", data = ""] = src.split(",");
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { name: file.name, type: /^data:([^;,]+)/.exec(head)?.[1] ?? "image/jpeg", bytes };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function lens(box: HTMLElement, onCode: (code: string) => void): () => void {
  let stop: (() => void) | undefined;
  let gone = false;
  void import("@pol/qr").then(
    (ui) => {
      if (!gone) stop = ui.lens(box, onCode);
    },
    () => undefined,
  );
  return () => {
    gone = true;
    stop?.();
  };
}

function onEscape(fn: () => void): () => void {
  const on = (k: KeyboardEvent): void => {
    if (k.key !== "Escape" || k.defaultPrevented) return;
    if (document.querySelector('[role="dialog"], [role="alertdialog"], .sheet-wrap, .k-wrap')) return;
    if ((k.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
    k.preventDefault();
    fn();
  };
  document.addEventListener("keydown", on);
  return () => document.removeEventListener("keydown", on);
}

export function apply(ctx: Context): void {
  const model: EventsModel = ctx["model.events"];
  const said = withSaid(model, "events");
  const actions: EventsActions = {
    inRange: said.inRange,
    setPref: said.setPref,
    look: said.look,
    async create(fields, file, capabilities) {
      const cover = file ? await said.uploadCover(null, await picture(file)) : "";
      return said.create(cover ? { ...fields, cover } : fields, capabilities);
    },
    async copy(e, fields, file, capabilities) {
      const cover = file ? await said.uploadCover(null, await picture(file)) : "";
      return said.copy(e, cover ? { ...fields, cover } : fields, capabilities);
    },
    edit: said.edit,
    state: said.state,
    setHosts: said.setHosts,
    pickSeason: said.pickSeason,
    hostNow: said.hostNow,
    join: said.join,
    leave: said.leave,
    decide: said.decide,
    checkIn: said.checkIn,
    selfCheckIn: said.selfCheckIn,
    checkInMany: said.checkInMany,
    undoCheck: said.undoCheck,
    uncheck: said.uncheck,
    uncheckMany: said.uncheckMany,
    ticket: said.ticket,
    readTicket: said.readTicket,
    uploadCover: said.uploadCover,
    covers: said.covers,
    linkCard: said.linkCard,
    places: said.places,
    importFrom: said.importFrom,
    setCapability: said.setCapability,
    saveRules: said.saveRules,
    keepDraft: said.keepDraft,
    draft: said.draft,
    pushTo: said.pushTo,
    submitForm: (opts) => (said.submitForm ? said.submitForm(opts) : Promise.reject(new Error("Form submission is unavailable."))),
  };
  const device: EventsDevice = {
    wide: () => typeof matchMedia === "function" && matchMedia("(min-width: 1024px)").matches,
    publicUrl,
    copyText,
    canShare: () => typeof navigator.share === "function",
    share: async (title, url) => {
      await navigator.share({ title, url }).catch(() => undefined);
    },
    save,
    picture,
    preview: (file) => URL.createObjectURL(file),
    unpreview: (url) => URL.revokeObjectURL(url),
    lens,
    ours,
    openOutside: (url) => void window.open(url, "_blank", "noopener"),
    leavePeek: () => {
      if ((history.state as { from?: unknown } | null)?.from !== "/events") return false;
      history.back();
      return true;
    },
    onEscape,
    query: (name) => new URLSearchParams(location.search).get(name) ?? "",
    latest: (id): Ev | undefined => model.sources.events.getSnapshot().world.get(id),
  };
  const clock = minute(ctx);
  const face: EventsFace = {
    hooks: {
      events: model.sources.events,
      forms: model.sources.forms ?? EMPTY_FORMS,
      names: namesOf(ctx),
      clock,
    },
    ...actions,
    ...device,
  };
  const store = eventsUiStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "events", locale: "events", store, children: PLACES, inject: () => face }, EventsPage),
  );
  const seasonsStore = eventsUiStore();
  ctx.slots.inject("curate.section", () =>
    ctx.slots.register(
      { name: "curate.section", id: "seasons", order: 1, locale: "events", store: seasonsStore, inject: () => face },
      SeasonsSection,
    ),
  );
  const footprintFace: CardFootprintFace = { hooks: { events: model.sources.events } };
  ctx.slots.inject("card.sections", () =>
    ctx.slots.register(
      { name: "card.sections", id: "events", order: 0, locale: "events", inject: () => footprintFace },
      CardEventFootprint,
    ),
  );
  const cardFace: EventsCardFace = { hooks: { events: model.sources.events, clock } };
  const featured: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
    page: "events",
    what: () => sentence("events", "The event under way or the next one, with its poster"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "events/featured",
        label: () => sentence("events", "Next for You"),
        order: 0,
        locale: "events",
        inject: () => ({ ...cardFace, widget: featured }),
      },
      EventsFeatured,
    ),
  );
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const next: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
    page: "events",
    what: () => sentence("events", "What is on next across the city"),
    choose: {
      question: () => sentence("events", "Which events?"),
      options: derive([model.sources.events, clock, words], (snap, now) => nextOptions(snap, now, (s) => sentence("events", s))),
    },
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "events/next",
        label: () => sentence("events", "Up Next"),
        order: 1,
        locale: "events",
        inject: () => ({ ...cardFace, widget: next }),
      },
      EventsCard,
    ),
  );
  const seasons: DeskWidget = {
    shape: "row",
    shapes: ["wide"],
    page: "events",
    what: () => sentence("events", "The city's Seasons on now or coming, with their events"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "events/seasons",
        label: () => sentence("events", "Seasons"),
        order: 40,
        locale: "events",
        inject: () => ({ ...cardFace, widget: seasons }),
      },
      EventsSeasons,
    ),
  );
}
