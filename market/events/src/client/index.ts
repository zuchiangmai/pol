// 活动's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the door provides for the app
// (packages/device views.ts show). It registers the app's page under its name
// in `main`, declaring the nine places it leaves for other apps (model.ts
// EventsPlaces); when the app unloads, the model goes, this plugin stops, and
// the registration with it.
//
// What touches the browser is here, in `apply`, not in a component (dsh's
// interface adapter; zumind 0160): the names of people, all at once (the
// page sorts and searches by them; dsh's keyed useName gives one), the
// minute, the clipboard, handing a link to another app, saving a file (or
// showing it to copy in a frame), making a picked picture small, the camera's
// viewfinder, the city's public address, the browser's history for the
// drawer, and Esc. The page is given them as sources and functions, and draws.

import { cell, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { Ev, EventsModel, Picture } from "../model.ts";
import { type Dump, type EventsActions, type EventsDevice, type EventsFace, eventsUiStore, type NameOf } from "./kit.ts";
import { EventsPage } from "./page.tsx";

export const inject = ["slots", "model.events"];

const PLACES = {
  "events.live": { kind: "list", scope: "root" },
  "events.echo": { kind: "list", scope: "root" },
  "events.says": { kind: "list", scope: "root" },
  "events.materials": { kind: "list", scope: "root" },
  "events.curate": { kind: "list", scope: "root" },
  "events.out": { kind: "list", scope: "root" },
  "events.new": { kind: "list", scope: "root" },
} as const;

/** The minute: the page draws again as one passes, for what is under way, today, over. */
function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "events.minute");
  return now;
}

/** What people are called, as ctx.names knows them: a new function each time a name or handle becomes known. */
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

// ---------- the city's address: what is written in links and codes for others ----------

const SITE = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
/** The address the city's site goes by, and those it went by, as its door last told this device (V0.2's address.js). */
function site(): { canonical: string; aliases: string[] } | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(SITE) ?? "null") as { at?: unknown; canonical?: unknown; aliases?: unknown } | null;
    if (v && v.at === location.origin && typeof v.canonical === "string" && ORIGIN.test(v.canonical) && Array.isArray(v.aliases)) {
      return { canonical: v.canonical, aliases: v.aliases.filter((s): s is string => typeof s === "string" && ORIGIN.test(s)) };
    }
  } catch {
    // Not readable: this page's own address.
  }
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

/** Writes the clipboard; where the browser will not (an app's web view, a page without focus), the old way in the same press. */
async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // The old way.
    }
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

/** Whether the page is in a frame, where a browser does not let it download. */
const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

/** Downloads `text` as a file named `name`; in a frame, answers it to be shown and copied instead. */
function save(name: string, text: string, type: string): Dump | undefined {
  if (framed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return undefined;
}

/**
 * A picked picture made small and pressed into JPEG (V0.2's image.js shrink: the long side at most 1200, some
 * 400 KB), as bytes: a record is signed and synced, and its picture goes with it.
 */
async function picture(file: File): Promise<Picture> {
  if (!/^image\//.test(file.type)) throw new Error("仅支持图片");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error("无法读取图片"));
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

/** V0.2's viewfinder (the shell's camera, kept in @pol/ui for now), opened in `box` once it has loaded. */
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

/** Esc pressed on the page: not in a field, not over a sheet or a dialog, and nothing else took it. */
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
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
  const said = withSaid(model, "events");
  const actions: EventsActions = {
    inRange: said.inRange,
    setPref: said.setPref,
    look: said.look,
    async create(fields, file) {
      const cover = file ? await said.uploadCover(null, await picture(file)) : "";
      return said.create(cover ? { ...fields, cover } : fields);
    },
    async copy(e, fields, file) {
      const cover = file ? await said.uploadCover(null, await picture(file)) : "";
      return said.copy(e, cover ? { ...fields, cover } : fields);
    },
    edit: said.edit,
    state: said.state,
    setHosts: said.setHosts,
    hostNow: said.hostNow,
    join: said.join,
    leave: said.leave,
    decide: said.decide,
    checkIn: said.checkIn,
    checkInMany: said.checkInMany,
    undoCheck: said.undoCheck,
    uncheck: said.uncheck,
    uncheckMany: said.uncheckMany,
    review: said.review,
    ticket: said.ticket,
    readTicket: said.readTicket,
    uploadCover: said.uploadCover,
    covers: said.covers,
    medals: said.medals,
    badge: said.badge,
    linkCard: said.linkCard,
    places: said.places,
    importFrom: said.importFrom,
    pushTo: said.pushTo,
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
  const face: EventsFace = { hooks: { events: model.sources.events, names: namesOf(ctx), clock: minute(ctx) }, ...actions, ...device };
  const store = eventsUiStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "events", locale: "events", store, children: PLACES, inject: () => face }, EventsPage),
  );
}
