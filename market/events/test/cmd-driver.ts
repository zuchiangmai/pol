import { type ActionOutcome, unwrapOutcome } from "@pol/app-kit";
import type {
  BatchGuestsOutcome,
  CapabilityId,
  CoverChoice,
  Created,
  DecideInput,
  Ev,
  EventsModel,
  EvFields,
  GuestsInput,
  Picture,
  SaveRulesInput,
  SetCapabilityInput,
  SubmitEventFormOptions,
} from "../src/model.ts";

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

const unwrap = unwrapOutcome;

const idOf = (target: Ev | string): string => (typeof target === "string" ? target : target.id);

export interface EventsDriver {
  readonly sources: EventsModel["sources"];
  readonly tile: EventsModel["tile"];
  readonly commands: EventsModel["commands"];
  inRange(from: number, until: number, limit?: number): Promise<readonly Ev[]>;
  setPref(key: string, value: string): Promise<void>;
  look(event: Ev | string): Promise<void>;
  create(fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  copy(event: Ev | string, fields: EvFields, capabilities?: readonly CapabilityId[]): Promise<Created>;
  edit(event: Ev | string, patch: EvFields): Promise<void>;
  state(event: Ev | string, to: "upcoming" | "live" | "ended" | "cancelled" | "removed"): Promise<void>;
  setHosts(event: Ev | string, hosts: readonly string[]): Promise<void>;
  pickSeason(event: Ev | string, season: string): Promise<void>;
  hostNow(event: Ev | string): Promise<boolean>;
  join(event: Ev | string): Promise<void>;
  leave(event: Ev | string): Promise<void>;
  decide(input: DecideInput): Promise<BatchGuestsOutcome>;
  checkIn(
    event: Ev | string,
    who: string,
    how?: { readonly ticketCode?: string; readonly ok?: boolean; readonly add?: boolean },
  ): Promise<void>;
  selfCheckIn(event: Ev | string, code: string): Promise<void>;
  checkInMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  undoCheck(event: Ev | string, who: string): Promise<void>;
  uncheck(event: Ev | string, who: string): Promise<void>;
  uncheckMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  ticket(event: Ev | string): Promise<string>;
  readTicket(
    event: Ev | string,
    code: string,
  ): Promise<{ readonly valid: boolean; readonly who: string; readonly why: string; readonly code: string }>;
  uploadCover(event: Ev | string | null, picture: Picture): Promise<string>;
  covers(event: Ev | string): Promise<readonly CoverChoice[]>;
  linkCard(url: string): Promise<{ readonly title: string; readonly image: string; readonly site: string }>;
  places(q: string, lang: string): Promise<readonly { readonly label: string; readonly place: string }[]>;
  importFrom(source: "sola" | "luma", url: string): Promise<readonly string[]>;
  setCapability(input: SetCapabilityInput): Promise<ActionOutcome>;
  saveRules(input: SaveRulesInput): Promise<ActionOutcome>;
  keepDraft(key: string, text: string): Promise<void>;
  draft(key: string): Promise<string>;
  submitForm(options: SubmitEventFormOptions): Promise<{ readonly id: string; readonly key: string }>;
}

export function driveEvents(model: EventsModel): EventsDriver {
  const c = model.commands;
  return {
    sources: model.sources,
    tile: model.tile,
    commands: c,
    async inRange(from, until, limit) {
      const out = await unwrap(c.list.run({ from, until, includeSeasons: true, ...(limit !== undefined ? { limit } : {}) }));
      const world = model.sources.events.getSnapshot().world;
      return out.items.flatMap((item) => {
        const ev = world.get(item.id);
        return ev ? [ev] : [];
      });
    },
    async setPref(key, value) {
      await unwrap(c.setPref.run({ key, value }));
    },
    async look(event) {
      await unwrap(c.look.run({ event: idOf(event) }));
    },
    async create(fields, capabilities) {
      const out = await unwrap(
        c.create.run({
          ...fieldArgs(fields),
          title: fields.title ?? "",
          start: fields.start ?? 0,
          ...(capabilities !== undefined ? { capabilities } : {}),
        }),
      );
      return { id: out.id, unfinished: out.unfinished };
    },
    async copy(event, fields, capabilities) {
      const out = await unwrap(
        c.copy.run({
          event: idOf(event),
          ...fieldArgs(fields),
          ...(capabilities !== undefined ? { capabilities } : {}),
        }),
      );
      return { id: out.id, unfinished: out.unfinished };
    },
    async edit(event, patch) {
      await unwrap(c.update.run({ event: idOf(event), ...fieldArgs(patch) }));
    },
    async state(event, to) {
      await unwrap(c.setState.run({ event: idOf(event), state: to }));
    },
    async setHosts(event, hosts) {
      await unwrap(c.setHosts.run({ event: idOf(event), hosts }));
    },
    async pickSeason(event, season) {
      await unwrap(c.pickSeason.run({ event: idOf(event), season }));
    },
    async hostNow(event) {
      return (await unwrap(c.refreshHost.run({ event: idOf(event) }))).isHost;
    },
    async join(event) {
      await unwrap(c.join.run({ event: idOf(event) }));
    },
    async leave(event) {
      await unwrap(c.leave.run({ event: idOf(event) }));
    },
    async decide(input) {
      const raw = input as unknown as {
        readonly key?: { readonly city?: unknown; readonly event?: unknown };
        readonly whos?: readonly unknown[];
        readonly decision?: unknown;
        readonly reason?: unknown;
        readonly uncheck?: unknown;
      };
      if (!Array.isArray(raw?.whos)) return { items: [] };
      const whos = raw.whos;
      const key = raw?.key;
      if (typeof key !== "object" || key === null || typeof key.city !== "string" || typeof key.event !== "string" || key.event === "") {
        return {
          items: whos.map((who) => ({
            who: typeof who === "string" ? who : "",
            status: "failed" as const,
            error: { code: "invalid" as const, field: "key", retryable: false, messageKey: "Invalid event key." },
          })),
        };
      }
      const event = key.event;
      const city = key.city;
      const worldEv = model.sources.events.getSnapshot().world.get(event);
      if (worldEv && city !== "" && worldEv.polis !== city) {
        return {
          items: [...new Set(whos)].map((who) => ({
            who: typeof who === "string" ? who : "",
            status: "failed" as const,
            error: { code: "not_found" as const, retryable: false, messageKey: "Event not found" },
          })),
        };
      }
      if (whos.some((w) => typeof w !== "string")) {
        return {
          items: whos.map((who) => ({
            who: typeof who === "string" ? who : "",
            status: "failed" as const,
            error: { code: "invalid" as const, field: "whos", retryable: false, messageKey: "Invalid person id." },
          })),
        };
      }
      const res = await c.decide.run({
        event,
        whos: whos as readonly string[],
        decision: raw.decision as "approve" | "decline",
        ...(raw.reason !== undefined ? { reason: raw.reason as string } : {}),
        ...(raw.uncheck !== undefined ? { uncheck: raw.uncheck as boolean } : {}),
      });
      if (res.ok) return res.data;
      return { items: [...new Set(whos as readonly string[])].map((who) => ({ who, status: "failed" as const, error: res.error })) };
    },
    async checkIn(event, who, how = {}) {
      await unwrap(
        c.checkin.run({
          event: idOf(event),
          who,
          ...(how.ticketCode !== undefined ? { ticketCode: how.ticketCode } : {}),
          ...(how.ok !== undefined ? { approve: how.ok } : {}),
          ...(how.add !== undefined ? { addWalkin: how.add } : {}),
        }),
      );
    },
    async selfCheckIn(event, code) {
      await unwrap(c.selfCheckin.run({ event: idOf(event), code }));
    },
    async checkInMany(input) {
      const raw = input as unknown as {
        readonly key?: { readonly city?: unknown; readonly event?: unknown };
        readonly whos?: readonly unknown[];
      };
      if (!Array.isArray(raw?.whos)) return { items: [] };
      const whos = raw.whos;
      const key = raw?.key;
      if (typeof key !== "object" || key === null || typeof key.city !== "string" || typeof key.event !== "string" || key.event === "") {
        return {
          items: whos.map((who) => ({
            who: typeof who === "string" ? who : "",
            status: "failed" as const,
            error: { code: "invalid" as const, field: "key", retryable: false, messageKey: "Invalid event key." },
          })),
        };
      }
      const worldEv = model.sources.events.getSnapshot().world.get(key.event);
      if (worldEv && key.city !== "" && worldEv.polis !== key.city) {
        return {
          items: [...new Set(whos)].map((who) => ({
            who: typeof who === "string" ? who : "",
            status: "failed" as const,
            error: { code: "not_found" as const, retryable: false, messageKey: "Event not found" },
          })),
        };
      }
      if (whos.some((w) => typeof w !== "string")) {
        return {
          items: whos.map((who) => ({
            who: typeof who === "string" ? who : "",
            status: "failed" as const,
            error: { code: "invalid" as const, field: "whos", retryable: false, messageKey: "Invalid person id." },
          })),
        };
      }
      const res = await c.checkinMany.run({ event: key.event, whos: whos as readonly string[] });
      if (res.ok) return res.data;
      return { items: [...new Set(whos as readonly string[])].map((who) => ({ who, status: "failed" as const, error: res.error })) };
    },
    async undoCheck(event, who) {
      await unwrap(c.uncheck.run({ event: idOf(event), who }));
    },
    async uncheck(event, who) {
      await unwrap(c.uncheck.run({ event: idOf(event), who }));
    },
    async uncheckMany(input) {
      const raw = input as unknown as {
        readonly key?: { readonly city?: string; readonly event?: string };
        readonly whos?: readonly string[];
      };
      const whos = Array.isArray(raw?.whos) ? raw.whos : [];
      const event = typeof raw?.key?.event === "string" ? raw.key.event : "";
      const res = await c.uncheckMany.run({ event, whos });
      if (res.ok) return res.data;
      return { items: [...new Set(whos)].map((who) => ({ who, status: "failed" as const, error: res.error })) };
    },
    async ticket(event) {
      return (await unwrap(c.ticket.run({ event: idOf(event) }))).code;
    },
    readTicket: (event, code) => unwrap(c.readTicket.run({ event: idOf(event), code })),
    async uploadCover(event, pic) {
      return (await unwrap(c.uploadCover.run({ ...(event !== null ? { event: idOf(event) } : {}), ...pic }))).cid;
    },
    async covers(event) {
      return (await unwrap(c.covers.run({ event: idOf(event) }))).items;
    },
    linkCard: (url) => unwrap(c.linkCard.run({ url })),
    async places(query, lang) {
      return (await unwrap(c.places.run({ query, lang }))).items;
    },
    async importFrom(source, url) {
      return (await unwrap(c.importFrom.run({ source, url }))).imported;
    },
    async setCapability(input) {
      const raw: {
        readonly key?: { readonly city?: unknown; readonly event?: unknown };
        readonly capability?: unknown;
        readonly enabled?: unknown;
      } = Object(input);
      if (typeof input !== "object" || input === null) {
        return { ok: false, error: { code: "invalid", field: "key", retryable: false, messageKey: "Invalid event key." } };
      }
      const key = raw.key;
      if (typeof key !== "object" || key === null || typeof key.city !== "string" || typeof key.event !== "string" || key.event === "") {
        return { ok: false, error: { code: "invalid", field: "key", retryable: false, messageKey: "Invalid event key." } };
      }
      const worldEv = model.sources.events.getSnapshot().world.get(key.event);
      if (worldEv && key.city !== "" && worldEv.polis !== key.city) {
        return { ok: false, error: { code: "not_found", retryable: false, messageKey: "Event not found" } };
      }
      const res = await c.setCapability.run({
        event: key.event,
        capability: raw.capability as CapabilityId,
        enabled: raw.enabled as boolean,
      });
      return res.ok ? { ok: true, data: undefined } : res;
    },
    async saveRules(input) {
      const raw = input as unknown as {
        readonly key?: { readonly city?: unknown; readonly event?: unknown };
        readonly patch?: Readonly<Record<string, unknown>>;
      };
      if (typeof raw !== "object" || raw === null) {
        return { ok: false, error: { code: "invalid", field: "key", retryable: false, messageKey: "Invalid event key." } };
      }
      const key = raw.key;
      if (typeof key !== "object" || key === null || typeof key.city !== "string" || typeof key.event !== "string" || key.event === "") {
        return { ok: false, error: { code: "invalid", field: "key", retryable: false, messageKey: "Invalid event key." } };
      }
      const p = raw.patch;
      if (typeof p !== "object" || p === null || Array.isArray(p)) {
        return {
          ok: false,
          error: { code: "invalid", field: "patch", retryable: false, messageKey: "This can’t be changed in the rules." },
        };
      }
      const allowed = new Set(["approve", "plan", "checkin", "live"]);
      for (const field of Object.keys(p)) {
        if (!allowed.has(field)) {
          return { ok: false, error: { code: "invalid", field, retryable: false, messageKey: "This can’t be changed in the rules." } };
        }
      }
      if ("approve" in p && typeof p.approve !== "boolean") {
        return { ok: false, error: { code: "invalid", field: "approve", retryable: false, messageKey: "Invalid approve value." } };
      }
      if ("live" in p && typeof p.live !== "boolean") {
        return { ok: false, error: { code: "invalid", field: "live", retryable: false, messageKey: "Invalid live value." } };
      }
      if ("checkin" in p && p.checkin !== "off" && p.checkin !== "self" && p.checkin !== "host") {
        return { ok: false, error: { code: "invalid", field: "checkin", retryable: false, messageKey: "Invalid checkin mode." } };
      }
      if ("plan" in p && p.plan !== null && (typeof p.plan !== "number" || !Number.isInteger(p.plan) || p.plan < 1 || p.plan > 999_999)) {
        return { ok: false, error: { code: "invalid", field: "plan", retryable: false, messageKey: "Invalid plan value." } };
      }
      const worldEv = model.sources.events.getSnapshot().world.get(key.event);
      if (worldEv && key.city !== "" && worldEv.polis !== key.city) {
        return { ok: false, error: { code: "not_found", retryable: false, messageKey: "Event not found" } };
      }
      const res = await c.saveRules.run({
        event: key.event,
        ...(p.approve !== undefined ? { approve: p.approve as boolean } : {}),
        ...(p.plan === null ? { clearPlan: true } : p.plan !== undefined ? { plan: p.plan as number } : {}),
        ...(p.checkin !== undefined ? { checkin: p.checkin as "off" | "self" | "host" } : {}),
        ...(p.live !== undefined ? { live: p.live as boolean } : {}),
      });
      return res.ok ? { ok: true, data: undefined } : res;
    },
    async keepDraft(key, text) {
      await unwrap(c.keepDraft.run({ key, text }));
    },
    async draft(key) {
      return (await unwrap(c.draft.run({ key }))).text;
    },
    submitForm: (options) => unwrap(c.submitForm.run(options)),
  };
}
