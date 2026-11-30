import { CAPABILITY_IDS, type CapabilityId, isCapabilityId } from "@pol/app-kit";
import { type InternalRoute, isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import type { AppEntry } from "@pol/ui";
import { type CapabilityStatus, type CheckinMode, DRAFT_MAX, type Ev, PLAN_MAX, type Scope } from "../model.ts";
import type { DraftAgendaRow, RepeatState } from "./create-parts.tsx";
import type { Draft } from "./form.tsx";

/**
 * One capability an event may switch on: the app that brings it, whether it is one of the two basic ones (beside
 * check-in) or a plugin's, and whether it is a service the city runs, offered only once the city has it.
 */
export interface CapabilityMeta {
  readonly id: CapabilityId;
  readonly app: string;
  readonly group: "basic" | "plugin";
  readonly city: boolean;
}

const meta = (id: CapabilityId, group: CapabilityMeta["group"], city = false): CapabilityMeta => ({ id, app: id, group, city });

/** Every capability, in the settings order. */
export const CAPABILITY_META: Readonly<Record<CapabilityId, CapabilityMeta>> = {
  live: meta("live", "basic"),
  poap: meta("poap", "plugin"),
  archive: meta("archive", "plugin"),
  zutalk: meta("zutalk", "plugin"),
  sola: meta("sola", "plugin", true),
  echo: meta("echo", "plugin", true),
  post: meta("post", "plugin"),
  podcast: meta("podcast", "plugin"),
};

/** Whether the app `name` is on this device and turned on. */
export const hasApp = (apps: readonly AppEntry[], name: string): boolean => apps.some((a) => a.name === name && a.enabled);

/**
 * Whether `id` is switched on for `e`, as the fold says. Live with no record of its own follows the event's live flag,
 * which the fold reads as proof of it; the two are kept in step by saveRules and setCapability.
 */
export function capabilityOn(e: Ev, id: CapabilityId): boolean {
  const state = e.capabilities[id];
  return id === "live" && state.source === "default" ? state.enabled || !!e.live : state.enabled;
}

/**
 * Each capability as the create and settings pages list it: ready when its app is here; required (offered, with the
 * way to the workshop) when it is not; unavailable, and not listed, for a city's service the city does not run.
 */
export function capabilityStatuses(apps: readonly AppEntry[], enabled: (id: CapabilityId) => boolean): readonly CapabilityStatus[] {
  return CAPABILITY_IDS.map((id) => {
    const { app, city } = CAPABILITY_META[id];
    const installed = hasApp(apps, app);
    return { id, installed, enabled: enabled(id), setup: installed ? "ready" : city ? "unavailable" : "required" };
  });
}

/** The workshop page of `app`, carrying the page to come back to once it is installed; an unsafe one is dropped. */
export function installAddress(app: string, from: string): InternalRoute {
  const page: InternalRoute = `/workshop/${encodeURIComponent(app)}`;
  return isSafeInternalRoute(from) ? withFrom(page, from) : page;
}

/** Where a form's draft is kept for the trip: the new event, or a copy of `like`. */
export const draftKeyOf = (like: string | undefined): string => (like === undefined ? "new" : `copy:${like}`);

/** The create form as it was when the person went to install an app, and which capability row to come back to. */
export interface CreateDraft {
  readonly v: 1;
  readonly form: Draft;
  readonly agenda: readonly DraftAgendaRow[];
  readonly repeat: RepeatState;
  readonly scope: Scope | null;
  readonly hosts: readonly string[];
  readonly rules: Readonly<{ approve: boolean; plan: number | null }>;
  readonly checkin: CheckinMode;
  readonly selected: readonly CapabilityId[];
  readonly style: Readonly<{ tint: string; motif: string }>;
  readonly cover: Readonly<{ cid: string; type: string }> | null;
  readonly focus: CapabilityId;
}

export const encodeDraft = (draft: CreateDraft): string => JSON.stringify(draft);

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 4000): v is string => typeof v === "string" && v.length <= max;
const isStrs = (v: unknown, max: number): v is readonly string[] => Array.isArray(v) && v.length <= max && v.every((x) => isStr(x, 200));
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isScope = (v: unknown): v is Scope => v === "public" || v === "polis" || v === "link";
const isCheckin = (v: unknown): v is CheckinMode => v === "off" || v === "self" || v === "host";
const isRepeatMode = (v: unknown): v is RepeatState["mode"] => v === "none" || v === "daily" || v === "weekly";
const isCapability = (v: unknown): v is CapabilityId => typeof v === "string" && isCapabilityId(v);
const optional = (v: unknown, is: (x: unknown) => boolean): boolean => v === undefined || is(v);

function formOf(v: unknown): Draft | undefined {
  if (!isObj(v)) return undefined;
  const { title, start, end, tz, place, about, tags, allDay, link, space } = v;
  if (!(isStr(title) && isStr(start, 40) && isStr(end, 40) && isStr(tz, 64) && isStr(place) && isStr(about) && isStrs(tags, 50)))
    return undefined;
  if (!optional(allDay, (x) => typeof x === "boolean") || !optional(link, isStr) || !optional(space, isStr)) return undefined;
  return {
    title,
    start,
    end,
    tz,
    place,
    about,
    tags: [...tags],
    ...(typeof allDay === "boolean" ? { allDay } : {}),
    ...(isStr(link) ? { link } : {}),
    ...(isStr(space) ? { space } : {}),
  };
}

function agendaOf(v: unknown): DraftAgendaRow[] | undefined {
  if (!Array.isArray(v) || v.length > 50) return undefined;
  const out: DraftAgendaRow[] = [];
  for (const row of v) {
    if (!isObj(row)) return undefined;
    const { id, time, title, who, by } = row;
    if (!(isStr(id, 80) && isStr(time, 10) && isStr(title) && isStr(who)) || !optional(by, isStr)) return undefined;
    out.push({ id, time, title, who, ...(isStr(by) ? { by } : {}) });
  }
  return out;
}

/** The draft in `text`; undefined for none, another version, or anything not of its shape. Unknown capabilities are dropped. */
export function decodeDraft(text: string): CreateDraft | undefined {
  if (text === "" || text.length > DRAFT_MAX) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObj(raw) || raw.v !== 1) return undefined;
  const form = formOf(raw.form);
  const agenda = agendaOf(raw.agenda);
  const cover = coverOf(raw.cover);
  const { repeat, scope, hosts, rules, checkin, selected, style, focus } = raw;
  if (!form || !agenda || cover === undefined || !isObj(repeat) || !isObj(rules) || !isObj(style) || !Array.isArray(selected))
    return undefined;
  if (!(isRepeatMode(repeat.mode) && isInt(repeat.count, 1, 60) && isStrs(repeat.skipped, 60))) return undefined;
  if (!(typeof rules.approve === "boolean" && (rules.plan === null || isInt(rules.plan, 1, PLAN_MAX)))) return undefined;
  if (!(isStr(style.tint, 40) && isStr(style.motif, 40))) return undefined;
  if (!(scope === null || isScope(scope)) || !isStrs(hosts, 20) || !isCheckin(checkin) || !isCapability(focus)) return undefined;
  return {
    v: 1,
    form,
    agenda,
    repeat: { mode: repeat.mode, count: repeat.count, skipped: [...repeat.skipped] },
    scope,
    hosts: [...hosts],
    rules: { approve: rules.approve, plan: rules.plan },
    checkin,
    selected: selected.filter(isCapability),
    style: { tint: style.tint, motif: style.motif },
    cover,
    focus,
  };
}
function coverOf(v: unknown): CreateDraft["cover"] | undefined {
  if (v === null) return null;
  if (!isObj(v) || !isStr(v.cid, 200) || !isStr(v.type, 80)) return undefined;
  return { cid: v.cid, type: v.type };
}
