import {
  type AppContext,
  cell,
  dayBounds,
  derive,
  type Item,
  keepFields,
  localReady,
  newKey,
  type PAGE_SERVICES,
  type RecordType,
  refusal,
} from "@pol/app-kit";
import {
  MAX_GRANT_CENTS,
  MAX_GRANT_DAYS,
  MIN_GRANT_CENTS,
  MIN_GRANT_DAYS,
  type ZutalkDesk,
  type ZutalkEvent,
  type ZutalkGrant,
  type ZutalkMine,
  type ZutalkModel,
} from "./model.ts";
import type { GrantBody } from "./records.ts";
import { isGrantDid, zutalkEvents, zutalkEventsUnit, zutalkUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

const DAY_MS = 86_400_000;

const EMPTY_MINE: ZutalkMine = {
  cents: 0,
  count: 0,
  until: 0,
};

const EMPTY_DESK: ZutalkDesk = {
  loaded: false,
  city: null,
  me: "",
  can: false,
  residents: [],
  activeCents: 0,
  activeRecipients: 0,
  mine: EMPTY_MINE,
  grants: [],
  events: new Map(),
};

const keepDesk = keepFields<ZutalkDesk>;

function sameEvents(was: ReadonlyMap<string, ZutalkEvent>, next: ReadonlyMap<string, ZutalkEvent>): ReadonlyMap<string, ZutalkEvent> {
  if (was.size !== next.size) return next;
  for (const [ref, e] of next) {
    const had = was.get(ref);
    if (!had || had.on !== e.on || had.hosts.join("\n") !== e.hosts.join("\n")) return next;
  }
  return was;
}
const keepMine = keepFields<ZutalkMine>;

export function deskOf(ctx: Ctx, Grants: RecordType<GrantBody>): ZutalkModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(zutalkUnit(cityDid, Grants));
  const held = ctx.projections.register(zutalkEventsUnit(cityDid));
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  void ctx.city.refresh().catch(() => undefined);

  let entries: ReadonlyMap<string, { readonly by: string; readonly key: string }> = new Map();
  let lastMine: ZutalkMine = EMPTY_MINE;
  let last: ZutalkDesk = EMPTY_DESK;

  let lastEvents: ReadonlyMap<string, ZutalkEvent> = EMPTY_DESK.events;
  const desk = derive(
    [slice, slice.status, held, held.status, ctx.city.source, day],
    (data, status, eventsHeld, heldStatus, view): ZutalkDesk => {
      if (!status.ready || !heldStatus.ready) return last;
      const now = ctx.clock.now();
      const me = view.me ?? "";
      const coordinators = new Set(view.holders.coordinator);
      const can = me !== "" && coordinators.has(me);

      const valid = data
        .filter((item: Item<GrantBody>) => coordinators.has(item.by))
        .sort((a, b) => b.at - a.at || (b.key < a.key ? -1 : b.key > a.key ? 1 : 0));

      const nextEntries = new Map<string, { readonly by: string; readonly key: string }>();
      let activeCents = 0;
      const recipients = new Set<string>();
      let mineCents = 0;
      let mineCount = 0;
      let mineUntil = 0;

      const grants = valid.map((item): ZutalkGrant => {
        const id = `${item.by}~${item.key}`;
        nextEntries.set(id, { by: item.by, key: item.key });
        const active = item.body.until > now;
        if (active) {
          activeCents += item.body.cents;
          recipients.add(item.body.to);
          if (me !== "" && item.body.to === me) {
            mineCents += item.body.cents;
            mineCount += 1;
            if (item.body.until > mineUntil) mineUntil = item.body.until;
          }
        }
        return {
          id,
          by: item.by,
          to: item.body.to,
          at: item.at,
          cents: item.body.cents,
          until: item.body.until,
          active,
          pending: item.pending,
          mineToRevoke: can && item.by === me,
        };
      });
      entries = nextEntries;

      lastMine = keepMine(lastMine, { cents: mineCents, count: mineCount, until: mineUntil });
      const residents = [...view.residents].sort();
      lastEvents = sameEvents(lastEvents, zutalkEvents(eventsHeld, view));
      const next: ZutalkDesk = {
        loaded: true,
        city: view.did !== "" ? { id: view.did, name: view.label } : null,
        me,
        can,
        residents,
        activeCents,
        activeRecipients: recipients.size,
        mine: lastMine,
        grants,
        events: lastEvents,
      };
      last = keepDesk(last, next);
      return last;
    },
  );

  const guardCoordinator = (): { readonly city: string; readonly me: string } => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    if (me !== "" && !view.holders.coordinator.includes(me)) {
      throw refusal("仅协调者可分配字幕额度");
    }
    return { city: view.did, me };
  };

  return {
    sources: { desk },
    async grant(to, cents, days) {
      const target = to.trim();
      if (!isGrantDid(target)) return false;
      if (!Number.isSafeInteger(cents) || cents < MIN_GRANT_CENTS || cents > MAX_GRANT_CENTS) return false;
      if (!Number.isSafeInteger(days) || days < MIN_GRANT_DAYS || days > MAX_GRANT_DAYS) return false;
      const { city } = guardCoordinator();
      const now = ctx.clock.now();
      const until = now + days * DAY_MS;
      const key = newKey(now, `${target}:${cents}:${until}`);
      await Grants.put(ctx.store, { key, to: city, body: { to: target, cents, until } });
      return true;
    },
    async revoke(id) {
      await localReady(slice);
      desk.getSnapshot();
      const found = entries.get(id);
      if (found === undefined) return false;
      const { city, me } = guardCoordinator();
      if (me !== "" && found.by !== me) {
        throw refusal("仅签发该额度的协调者可撤回");
      }
      await Grants.remove(ctx.store, { key: found.key, to: city });
      return true;
    },
  };
}
