import { cell, derive, isImageFileLike, type Source, unwrapCommands } from "@pol/app-kit";
import { qrFigure } from "@pol/contract/view";
import { bindCommands, drawOrientedImageOnCanvas, namesCell, prepareCameraImageBlob, sentence } from "@pol/ui/helpers";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { Ev, EventsFormsSnap, EventsModel, EvFields, Picture } from "../model.ts";
import {
  EventsCard,
  type EventsCardFace,
  EventsFeatured,
  EventsFeaturedQuick,
  EventsNextQuick,
  EventsSeasons,
  EventsSeasonsQuick,
  EventsTimeline,
  EventsTimelineQuick,
  EventsWeek,
  EventsWeekQuick,
  nextOptions,
} from "./card.tsx";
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

const namesOf = (ctx: Context): Source<NameOf> =>
  namesCell(ctx, (n) =>
    Object.assign((did: string, fallback?: string) => n.of(did, fallback), {
      handle: (did: string) => n.handle(did),
      known: n.known(),
    }),
  );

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

async function saveQrImage(url: string, name: string): Promise<void> {
  const { size, path } = qrFigure(url);
  const scale = Math.ceil(1024 / size);
  const canvas = document.createElement("canvas");
  canvas.width = size * scale;
  canvas.height = size * scale;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Canvas unavailable");
  g.scale(scale, scale);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, size, size);
  g.fillStyle = "#0a1d15";
  g.fill(new Path2D(path));

  const png = canvas.toDataURL("image/png");
  const base64 = png.split(",")[1];
  if (!base64) throw new Error("Missing PNG");
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (touch && typeof navigator.share === "function" && typeof navigator.canShare === "function") {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const files = [new File([bytes], name, { type: "image/png" })];
    try {
      if (navigator.canShare({ files })) {
        await navigator.share({ files });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  const link = document.createElement("a");
  link.href = png;
  link.download = name;
  link.click();
}

async function picture(file: File): Promise<Picture> {
  if (!isImageFileLike(file)) throw new Error("Images only");
  const prepared = await prepareCameraImageBlob(file, file.name, { neutralizeExif: true }).catch(() => {
    throw new Error("Couldn’t read this image.");
  });
  const url = URL.createObjectURL(prepared.blob);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error("Couldn’t read this image."));
      i.src = url;
    });
    const k = Math.min(1, 1200 / Math.max(1, img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    drawOrientedImageOnCanvas(c, img, img.naturalWidth * k, img.naturalHeight * k, prepared.orientation);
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

function fieldArgs(fields: EvFields) {
  return {
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    ...(fields.start !== undefined ? { start: fields.start } : {}),
    ...(fields.end !== undefined && fields.end !== null ? { end: fields.end } : {}),
    ...(fields.tz !== undefined ? { tz: fields.tz } : {}),
    ...(fields.place !== undefined ? { place: fields.place } : {}),
    ...(fields.about !== undefined ? { about: fields.about } : {}),
    ...(fields.link !== undefined ? { link: fields.link } : {}),
    ...(fields.allDay !== undefined ? { allDay: fields.allDay } : {}),
    ...(fields.live !== undefined ? { live: fields.live } : {}),
    ...(fields.series !== undefined ? { series: fields.series } : {}),
    ...(fields.space !== undefined ? { space: fields.space } : {}),
    ...(fields.hosts !== undefined ? { hosts: fields.hosts } : {}),
    ...(fields.scope !== undefined ? { scope: fields.scope } : {}),
    ...(fields.agenda !== undefined ? { agenda: fields.agenda } : {}),
    ...(fields.contributor ? { contributor: fields.contributor } : {}),
    ...(fields.agent ? { agent: fields.agent } : {}),
    ...(fields.clearContributions ? { clearContributions: true } : {}),
    ...(fields.cover !== undefined ? { cover: fields.cover } : {}),
    ...(fields.tint !== undefined ? { tint: fields.tint } : {}),
    ...(fields.motif !== undefined ? { motif: fields.motif } : {}),
    ...(fields.crew !== undefined ? { crew: fields.crew } : {}),
    ...(fields.mods !== undefined ? { mods: fields.mods } : {}),
    ...(fields.guests !== undefined ? { guests: fields.guests } : {}),
    ...(fields.plan === null ? { clearPlan: true } : fields.plan !== undefined ? { plan: fields.plan } : {}),
    ...(fields.approve !== undefined ? { approve: fields.approve } : {}),
    ...(fields.checkin !== undefined ? { checkin: fields.checkin } : {}),
    ...(fields.checkinCode !== undefined ? { checkinCode: fields.checkinCode } : {}),
    ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
    ...(fields.kind !== undefined ? { kind: fields.kind } : {}),
    ...(fields.season !== undefined ? { season: fields.season } : {}),
  };
}

export function apply(ctx: Context): void {
  const model: EventsModel = ctx["model.events"];
  const rawCmds = bindCommands(model.commands, "events");
  const cmds = unwrapCommands(rawCmds);
  const actions: EventsActions = {
    setPref: async (key, value) => void (await cmds.setPref({ key, value })),
    previewEvent: (slug) => cmds.preview({ slug }),
    look: async (eventId) => void (await cmds.look({ event: eventId })),
    async create(fields, file, capabilities) {
      const cover = file ? (await cmds.uploadCover(await picture(file))).cid : "";
      const next = cover ? { ...fields, cover } : fields;
      const out = await cmds.create({
        ...fieldArgs(next),
        title: next.title ?? "",
        start: next.start ?? Date.now(),
        ...(capabilities !== undefined ? { capabilities } : {}),
      });
      return { id: out.id, unfinished: out.unfinished };
    },
    async copy(eventId, fields, file, capabilities) {
      const cover = file ? (await cmds.uploadCover(await picture(file))).cid : "";
      const next = cover ? { ...fields, cover } : fields;
      const out = await cmds.copy({
        event: eventId,
        ...fieldArgs(next),
        ...(capabilities !== undefined ? { capabilities } : {}),
      });
      return { id: out.id, unfinished: out.unfinished };
    },
    edit: async (eventId, patch) => void (await cmds.update({ event: eventId, ...fieldArgs(patch) })),
    state: async (eventId, to) => void (await cmds.setState({ event: eventId, state: to })),
    setHosts: async (eventId, hosts) => void (await cmds.setHosts({ event: eventId, hosts })),
    pickSeason: async (eventId, season) => void (await cmds.pickSeason({ event: eventId, season })),
    hostNow: async (eventId) => (await cmds.refreshHost({ event: eventId })).isHost,
    join: async (eventId) => void (await cmds.join({ event: eventId })),
    leave: async (eventId) => void (await cmds.leave({ event: eventId })),
    async decide(input) {
      const res = await rawCmds.decide({
        event: input.key.event,
        whos: input.whos,
        decision: input.decision,
        ...(input.decision === "decline" && input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.decision === "decline" && input.uncheck !== undefined ? { uncheck: input.uncheck } : {}),
      });
      return res.ok ? res.data : { items: input.whos.map((who) => ({ who, status: "failed" as const, error: res.error })) };
    },
    checkIn: async (eventId, who, how = {}) =>
      void (await cmds.checkin({
        event: eventId,
        who,
        ...(how.ticketCode !== undefined ? { ticketCode: how.ticketCode } : {}),
        ...(how.ok !== undefined ? { approve: how.ok } : {}),
        ...(how.add !== undefined ? { addWalkin: how.add } : {}),
      })),
    selfCheckIn: async (eventId, code) => void (await cmds.selfCheckin({ event: eventId, code })),
    async checkInMany(input) {
      const res = await rawCmds.checkinMany({ event: input.key.event, whos: input.whos });
      return res.ok ? res.data : { items: input.whos.map((who) => ({ who, status: "failed" as const, error: res.error })) };
    },
    undoCheck: async (eventId, who) => void (await cmds.uncheck({ event: eventId, who })),
    uncheck: async (eventId, who) => void (await cmds.uncheck({ event: eventId, who })),
    async uncheckMany(input) {
      const res = await rawCmds.uncheckMany({ event: input.key.event, whos: input.whos });
      return res.ok ? res.data : { items: input.whos.map((who) => ({ who, status: "failed" as const, error: res.error })) };
    },
    ticket: async (eventId) => (await cmds.ticket({ event: eventId })).code,
    readTicket: (eventId, code) => cmds.readTicket({ event: eventId, code }),
    uploadCover: async (eventId, pic) => (await cmds.uploadCover({ ...(eventId !== null ? { event: eventId } : {}), ...pic })).cid,
    covers: async (eventId) => (await cmds.covers({ event: eventId })).items,
    linkCard: (url) => cmds.linkCard({ url }),
    places: async (query, lang) => (await cmds.places({ query, lang })).items,
    importFrom: async (source, url) => (await cmds.importFrom({ source, url })).imported,
    async setCapability(input) {
      const res = await rawCmds.setCapability({ event: input.key.event, capability: input.capability, enabled: input.enabled });
      return res.ok ? { ok: true, data: undefined } : res;
    },
    async saveRules(input) {
      const p = input.patch;
      const res = await rawCmds.saveRules({
        event: input.key.event,
        ...(p.approve !== undefined ? { approve: p.approve } : {}),
        ...(p.plan === null ? { clearPlan: true } : p.plan !== undefined ? { plan: p.plan } : {}),
        ...(p.checkin !== undefined ? { checkin: p.checkin } : {}),
        ...(p.live !== undefined ? { live: p.live } : {}),
      });
      return res.ok ? { ok: true, data: undefined } : res;
    },
    keepDraft: async (key, text) => void (await cmds.keepDraft({ key, text })),
    draft: async (key) => (await cmds.draft({ key })).text,
    submitForm: (opts) =>
      typeof cmds.submitForm === "function" ? cmds.submitForm(opts) : Promise.reject(new Error("Form submission is unavailable.")),
  };
  const device: EventsDevice = {
    wide: () => typeof matchMedia === "function" && matchMedia("(min-width: 1024px)").matches,
    publicUrl,
    copyText,
    canShare: () => typeof navigator.share === "function",
    share: async (title, url) => {
      await navigator.share({ title, url }).catch(() => undefined);
    },
    saveQrImage,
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
  const cardFace: Required<EventsCardFace> = {
    hooks: { events: model.sources.events, clock },
    join: actions.join,
    leave: actions.leave,
  };
  const featured: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
    page: "events",
    what: () => sentence("events", "Live venues and the next session under way"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "events/featured",
        label: () => sentence("events", "City Now"),
        order: 0,
        locale: "events",
        inject: () => ({ ...cardFace, widget: featured }),
      },
      EventsFeatured,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "events/featured",
        order: 0,
        locale: "events",
        inject: () => cardFace,
      },
      EventsFeaturedQuick,
    ),
  );
  const week: DeskWidget = {
    shape: "medium",
    shapes: ["large"],
    page: "events",
    what: () => sentence("events", "Seven-day rhythm of one-off talks and recurring series"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "events/week",
        label: () => sentence("events", "This Week"),
        order: 10,
        locale: "events",
        inject: () => ({ ...cardFace, widget: week }),
      },
      EventsWeek,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "events/week",
        order: 10,
        locale: "events",
        inject: () => cardFace,
      },
      EventsWeekQuick,
    ),
  );
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const next: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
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
        order: 20,
        locale: "events",
        inject: () => ({ ...cardFace, widget: next }),
      },
      EventsCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "events/next",
        order: 20,
        locale: "events",
        inject: () => cardFace,
      },
      EventsNextQuick,
    ),
  );
  const timeline: DeskWidget = {
    shape: "wide",
    shapes: ["large", "medium"],
    page: "events",
    what: () => sentence("events", "Today’s concurrency curve and venue timeline"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "events/timeline",
        label: () => sentence("events", "Today’s Pulse"),
        order: 30,
        locale: "events",
        inject: () => ({ ...cardFace, widget: timeline }),
      },
      EventsTimeline,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "events/timeline",
        order: 30,
        locale: "events",
        inject: () => cardFace,
      },
      EventsTimelineQuick,
    ),
  );
  const seasons: DeskWidget = {
    shape: "medium",
    shapes: ["wide", "row"],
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
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "events/seasons",
        order: 40,
        locale: "events",
        inject: () => cardFace,
      },
      EventsSeasonsQuick,
    ),
  );
}
