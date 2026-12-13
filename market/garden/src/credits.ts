import { type CityView, cell, derive, isCreatorDid, localReady, resolveCityDid, resolvePersonSlug, type Source } from "@pol/app-kit";
import type { Ctx } from "./site-helpers.ts";
import { type GardenSlice, gardenCreditsUnit } from "./units.ts";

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
    const index = derive([records, ctx.city.source], (folded, view) => folded.resolve(view));
    return { records, index };
  };
  let catalogue: ReturnType<typeof start> | undefined;
  const index = async () => {
    catalogue ??= start();
    await localReady(catalogue.records);
    return catalogue.index.getSnapshot();
  };
  const find = (target: string, people: readonly string[]) =>
    profileOwner(target, sites.getSnapshot().names, ctx.city.source.getSnapshot(), people);
  return {
    revision,
    async owner(target: string) {
      return find(target, target.startsWith("u-") || isCreatorDid(target) ? (await index()).people : []);
    },
    async read(id: string) {
      return (await index()).read(id);
    },
    async profile(target: string) {
      const current = await index();
      const owner = find(target, current.people);
      if (!owner) return undefined;
      return { owner, handle: sites.getSnapshot().names.get(owner) ?? "", items: current.profile(owner) };
    },
  };
}
