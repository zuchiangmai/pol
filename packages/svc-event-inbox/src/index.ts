import {
  calendarOf,
  Edits,
  type EventBody,
  Events,
  eventRecordsOf,
  HostLists,
  IntakeGrants,
  isPublicCalendarEvent,
  paginateEventItems,
  parseRef,
  Reviews,
  SourceAccounts,
  seasonRefsOf,
  Trash,
  VisitorPolicy,
} from "@pol/app-kit/kinds";
import { type CityView, citySeatMaps } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { decodedRest, recordCodeMap } from "@pol/contract/routes";
import type { MadeBlobs, Stat, Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/records";
import { Allowance, type CallContext, provider, SvcFailure, ward } from "@pol/svc-kit";
import { bodyCid, Cid, decode, decodeHeader, isValueMap, RAW, type Ret, type Role, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { description } from "./contract.ts";
import { archiveRecord, bad, type Material, numberOf } from "./material.ts";
import { InboxStore, keyOf } from "./store.ts";

export { description };
export const name = "eventinbox";
export const inject = ["svc", "cities", "records"];

interface Options {
  city: string;
  storage: Storage;
  made: MadeBlobs;
  getView: () => CityView;
  putCityRecord: (type: string, key: string, body: ValueMap) => Promise<Stat>;
}

const calendarTypes = [
  Events.type,
  Edits.type,
  HostLists.type,
  IntakeGrants.type,
  Reviews.type,
  SourceAccounts.type,
  Trash.type,
  VisitorPolicy.type,
  "v02/link",
];

function uploadEvent(slug: string, codes: ReadonlyMap<string, string | null>) {
  const raw = decodedRest(slug).trim();
  if (raw.includes("~")) return raw;
  if (!/^[a-z0-9_-]+$/i.test(raw)) return;
  let suffix = raw.toLowerCase();
  for (;;) {
    const hit = codes.get(suffix);
    if (hit !== undefined) return hit;
    const dash = suffix.indexOf("-");
    if (dash < 0) return;
    suffix = suffix.slice(dash + 1);
  }
}

function publicDetails(body: EventBody): NonNullable<Ret<typeof description, "resolve">["details"]> {
  const { start, end, tz, place, state, allDay, tint, motif, coverFile, image } = body;
  const picture = body.src && image && URL.canParse(image) ? new URL(image) : undefined;
  return {
    start,
    ...(end > start ? { end } : {}),
    tz: tz ?? "UTC",
    place,
    state: state ?? "",
    ...(allDay !== undefined ? { allDay } : {}),
    ...(tint ? { tint } : {}),
    ...(motif ? { motif } : {}),
    ...(coverFile && Cid.isCid(coverFile.ref) && coverFile.ref.codec === RAW && /^image\/(png|jpeg|gif|webp|avif)$/.test(coverFile.mime)
      ? { cover: coverFile.ref.toString(), coverType: coverFile.mime }
      : {}),
    ...(picture?.protocol === "https:" && !picture.username && !picture.password ? { image: picture.href } : {}),
  };
}

function calendarAccess({ storage, city, getView }: Options) {
  let stamp = "";
  let open = new Map<string, { body: EventBody; hosts: readonly string[] }>();
  const codes = new Map<string, string | null>();
  return (target: string, caller: CallContext, action: "resolve" | "submit" | "review", details = false) => {
    const { asker } = caller;
    if (caller.to !== city || caller.holder !== undefined || caller.cap !== undefined || (action !== "review" && asker !== undefined))
      throw new SvcFailure("deny");
    if (action === "resolve") {
      if (!target || target.length > 600) throw new SvcFailure("deny");
    } else if (!target || target.length > 600 || !parseRef(target)) bad();
    storage.releaseHeldBack();
    const view = getView();
    if (view.did !== city || view.closed !== undefined) throw new SvcFailure("deny");
    if (!view.loaded) throw new SvcFailure(action === "resolve" ? "busy" : "deny");
    const version = JSON.stringify([view, calendarTypes.map((type) => storage.catalog.version(city, type))]);
    if (stamp !== version) {
      const held: HeldRecord[] = [];
      for (const type of calendarTypes) {
        let cursor: { at: bigint; cid: Uint8Array } | undefined;
        for (;;) {
          const page = storage.catalog.recentCurrent({ to: city, type }, 256, cursor);
          for (const row of page) {
            const header = decodeHeader(row.header);
            if (typeof header === "string" || !header.body) continue;
            if (!row.body) throw new SvcFailure("busy", "Waiting for calendar data.");
            const body = decode(row.body);
            if (isValueMap(body)) held.push({ header, cid: Cid.fromBytes(row.cid), body });
          }
          cursor = page.at(-1);
          if (!cursor || page.length < 256) break;
        }
      }
      const records = eventRecordsOf(held, city);
      const events = calendarOf(view, records);
      open = new Map(
        events
          .filter((e) => isPublicCalendarEvent(e) && e.standing === "on" && !e.archived)
          .map((e) => [e.ref, { body: e.body, hosts: e.hosts ?? [e.host] }]),
      );
      codes.clear();
      for (const [ref, code] of recordCodeMap([...events.map((e) => e.ref), ...seasonRefsOf(view, records)])) {
        codes.set(code, open.has(ref) && !codes.has(code) ? ref : null);
      }
      stamp = version;
    }
    const event = action === "resolve" ? uploadEvent(target, codes) : target;
    if (!event) throw new SvcFailure("deny");
    const entry = open.get(event);
    if (
      !entry ||
      (action === "review" && (!asker || asker === city || (!entry.hosts.includes(asker) && !view.holders.coordinator.includes(asker))))
    )
      throw new SvcFailure("deny");
    return { event, title: entry.body.title, ...(details ? { details: publicDetails(entry.body) } : {}) };
  };
}

export function eventInbox(options: Options) {
  const { storage, city, made, putCityRecord } = options;
  const store = new InboxStore(storage.root, city);
  const limits = new Allowance(60_000, storage.now);
  const check = calendarAccess(options);
  const signedIn = ward((asker) => !!asker, ["authenticated"], "Sign in as a host or coordinator to review guest uploads.");
  let active: { key: string; approve: boolean; done: Promise<void> } | undefined;
  const sweep = () => store.sweep(storage.now(), active?.key ?? "");
  const published = (key: string) => {
    const owner = storage.existing(city);
    return owner?.current("arc/item", key) ?? owner?.current("arc/file", key);
  };
  async function decide(event: string, key: string, approve: boolean) {
    const entry = store.complete(key);
    if (entry.decision !== null) {
      if (entry.decision !== Number(approve)) bad();
      return;
    }
    const previous = published(key);
    if (approve) {
      const item: Material = JSON.parse(entry.metadata);
      const bytes = item.size ? store.file(key, item.size) : undefined;
      const { type, body } = archiveRecord(event, item, bytes);
      if (previous) {
        if (previous.header.type !== type || previous.header.body?.toString() !== bodyCid(body).toString()) bad();
      } else if ((await putCityRecord(type, key, body)) !== "ok") throw new SvcFailure("busy", "Could not publish this submission.");
      if (bytes) made.put(bytes, storage.now());
    } else if (previous) bad();
    store.finish(key, approve, storage.now());
  }
  const api = provider(
    description,
    {
      async resolve({ slug, details }, ctx) {
        limits.take(["resolve", 600]);
        return check(slug, ctx, "resolve", details);
      },
      async submit(input, ctx) {
        limits.take(["city", 600]);
        check(input.event, ctx, "submit");
        limits.take([`event:${input.event}`, 180]);
        sweep();
        const key = keyOf(input.event, input.id);
        return store.submit(input, key, storage.now(), !!published(key));
      },
      async list({ event, limit, cursor }, ctx) {
        check(event, ctx, "review");
        sweep();
        const page = paginateEventItems(
          store.list(event),
          limit === undefined ? undefined : numberOf(limit, 256),
          cursor,
          (item) => item.id,
        );
        return { items: [...page.items], ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
      },
      async read({ event, id, offset }, ctx) {
        check(event, ctx, "review");
        sweep();
        return { bytes: store.read(keyOf(event, id), numberOf(offset)) };
      },
      async review({ event, id, approve }, ctx) {
        check(event, ctx, "review");
        sweep();
        const key = keyOf(event, id);
        if (active) {
          if (key !== active.key || approve !== active.approve) throw new SvcFailure("busy");
          await active.done;
        } else {
          active = { key, approve, done: decide(event, key, approve) };
          try {
            await active.done;
          } finally {
            active = undefined;
          }
        }
        return { ok: true };
      },
    },
    undefined,
    { list: signedIn, read: signedIn, review: signedIn },
  );
  return { api, sweep, close: () => store.close() };
}

export function apply(ctx: Context) {
  const city = ctx.cities.city();
  if (!city) return;
  const inbox = eventInbox({
    city,
    storage: ctx.records.storage,
    made: ctx.records.madeBlobs("eventinbox-blobs"),
    putCityRecord: (type, key, body) => ctx.cities.put(type, key, body),
    getView() {
      const state = ctx.cities.state(city);
      const holding = (role: Role) => [...state.roles].flatMap(([did, roles]) => (roles.has(role) ? [did] : []));
      const closed = ctx.cities.closedAt();
      return {
        did: city,
        label: "",
        me: undefined,
        residents: [...state.residents],
        holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: holding("inviter") },
        roles: [],
        resident: false,
        terms: ctx.cities.terms(city),
        loaded: ctx.cities.city() === city,
        ...citySeatMaps(state),
        ...(closed === undefined ? {} : { closed }),
      };
    },
  });
  ctx.effect(() => {
    const timer = setInterval(() => {
      try {
        inbox.sweep();
      } catch {
        ctx.logger("eventinbox").warn("Could not expire guest submissions.");
      }
    }, 15 * 60_000);
    timer.unref();
    return () => {
      clearInterval(timer);
      inbox.close();
    };
  }, "guest submission retention");
  ctx.svc.provide(city, inbox.api);
}
