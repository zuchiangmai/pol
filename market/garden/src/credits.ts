import {
  type CityView,
  type Creator,
  cell,
  derive,
  isCreatorDid,
  localReady,
  normalizeCreatorRoleLabel,
  resolveCityDid,
  resolvePersonSlug,
  type Source,
} from "@pol/app-kit";
import { publicReader, type WatchPortfolio } from "./portfolio.ts";
import type { Ctx } from "./site-helpers.ts";
import { type GardenSlice, gardenCreditsUnit, gardenSiteRouteOf } from "./units.ts";

function normalizeCreators(creator: readonly Creator[] | undefined): readonly Creator[] | undefined {
  if (!creator) return undefined;
  let changed = false;
  const next = creator.map((c) => {
    if (c.roleName === undefined) return c;
    const normalized = normalizeCreatorRoleLabel(c.roleName);
    if (!normalized || normalized === c.roleName) return c;
    changed = true;
    return { ...c, roleName: normalized };
  });
  return changed ? next : creator;
}

function profileOwner(target: string, names: ReadonlyMap<string, string>, city: CityView, people: readonly string[]): string | undefined {
  const name = target.trim().replace(/^@/, "").toLowerCase();
  for (const [did, handle] of names) {
    if (handle.toLowerCase() === name) return resolveCityDid(city, did);
  }
  if (!name.startsWith("u-") && !isCreatorDid(name)) return undefined;
  const candidates = new Set([...city.residents, ...names.keys(), ...Object.keys(city.seatDids ?? {}), ...people]);
  const did = resolvePersonSlug(name, candidates);
  return did !== undefined && candidates.has(did) ? resolveCityDid(city, did) : undefined;
}

export function gardenCredits(ctx: Ctx, city: string, sites: Source<GardenSlice>) {
  const revision = cell(0);
  const start = () => {
    const records = ctx.projections.register(gardenCreditsUnit(city));
    const refresh = () => revision.set(revision.getSnapshot() + 1);
    ctx.effect(() => {
      const stop = [records.subscribe(refresh), sites.subscribe(refresh), ctx.city.source.subscribe(refresh)];
      return () => {
        for (const off of stop) off();
      };
    }, "garden.credits");
    const index = derive([records, ctx.city.source, sites], (folded, view, slice) =>
      folded.resolve(view, {
        siteOfDid: (did) => gardenSiteRouteOf(slice, resolveCityDid(view, did)) ?? gardenSiteRouteOf(slice, did),
      }),
    );
    const publicIndex = derive([records, ctx.city.source, sites], (folded, view, slice) =>
      folded.publicIndex(view, {
        siteOfDid: (did) => gardenSiteRouteOf(slice, resolveCityDid(view, did)) ?? gardenSiteRouteOf(slice, did),
      }),
    );
    return { records, index, publicIndex };
  };
  let catalogue: ReturnType<typeof start> | undefined;
  const index = async () => {
    catalogue ??= start();
    await localReady(catalogue.records);
    return catalogue.index.getSnapshot();
  };
  const find = (target: string, people: readonly string[]) =>
    profileOwner(target, sites.getSnapshot().names, ctx.city.source.getSnapshot(), people);
  const watchPortfolio: WatchPortfolio = (owner, update) => {
    catalogue ??= start();
    const { records, publicIndex } = catalogue;
    const nameOf = (did: string) => {
      const slice = sites.getSnapshot();
      const subject = resolveCityDid(ctx.city.source.getSnapshot(), did);
      const card = slice.people.get(subject)?.card?.body.name?.trim() || slice.people.get(did)?.card?.body.name?.trim();
      if (card && !card.startsWith("did:")) return card;
      const handle = slice.names.get(subject)?.trim() || slice.names.get(did)?.trim();
      if (handle && !handle.startsWith("did:") && !/^[0-9a-f]{16}$/.test(handle)) return handle;
      return undefined;
    };
    const reader = publicReader(ctx, owner, update, { nameOf });
    const send = () => {
      const { ready, error } = records.status.getSnapshot();
      if (!ready && error === undefined) return;
      void reader.refresh(error === undefined ? publicIndex.getSnapshot() : undefined);
    };
    const stop = [
      publicIndex.subscribe(send),
      records.status.subscribe(send),
      sites.subscribe(send),
      ctx.files.watch((cid) => {
        if (reader.fileArrived(cid)) send();
      }),
    ];
    send();
    return () => {
      reader.close();
      for (const off of stop) off();
    };
  };
  return {
    revision,
    watchPortfolio,
    async owner(target: string) {
      return find(target, target.startsWith("u-") || isCreatorDid(target) ? (await index()).people : []);
    },
    async read(id: string) {
      const reading = (await index()).read(id);
      if (!reading) return undefined;
      const creator = normalizeCreators(reading.creator);
      return creator !== reading.creator ? { ...reading, ...(creator ? { creator } : {}) } : reading;
    },
    async profile(target: string) {
      const current = await index();
      const owner = find(target, current.people);
      if (!owner) return undefined;
      const items = current.profile(owner).map((item) => {
        const creator = normalizeCreators(item.creator);
        return creator !== item.creator ? { ...item, ...(creator ? { creator } : {}) } : item;
      });
      return { owner, handle: sites.getSnapshot().names.get(owner) ?? "", items };
    },
  };
}
