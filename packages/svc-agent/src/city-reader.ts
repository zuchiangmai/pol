import { type CityReader, type CityView, citySeatMaps, readCityCardLocal, readCityLocal } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { decode, isHeldBack, isValueMap, type Role, resolvePath, type ValueMap } from "@pol/zu";
import { classifyRecordScope } from "./record-scope.ts";

function isPrivateType(type: string): boolean {
  return type === "me" || type.startsWith("me/");
}

export function recordVisibleTo(asker: string, by: string, type: string, body: ValueMap | undefined): boolean {
  const { readers } = classifyRecordScope({ by, type, ...(body ? { body: body as Record<string, unknown> } : {}) });
  return readers === "public" || readers.has(asker);
}

export function createStorageCityReader(
  storage: Storage,
  asker: string,
  nowMs: number,
): {
  readonly reader: CityReader;
  queryMany(queries: readonly RecordQuery[]): Promise<HeldRecord[]>;
} {
  const nowInt = Math.trunc(nowMs);
  const activeLookup = (id: string) => storage.activeLookup(id, nowInt);

  const decodeHeldBody = (did: string, bodyCid: HeldRecord["cid"] | null): ValueMap | undefined => {
    if (!bodyCid) return undefined;
    const store = storage.existing(did);
    if (!store) return undefined;
    const bytes = store.getBody(bodyCid);
    if (!bytes) return undefined;
    try {
      const decoded = decode(bytes);
      return isValueMap(decoded) ? decoded : undefined;
    } catch {
      return undefined;
    }
  };

  const querySingle = async (filter: RecordQuery): Promise<HeldRecord[]> => {
    if (filter.type !== undefined && isPrivateType(filter.type) && filter.by !== asker) {
      return [];
    }

    const stores =
      filter.by !== undefined
        ? [storage.existing(filter.by)].filter((s): s is NonNullable<typeof s> => s !== undefined)
        : storage.holders({
            ...(filter.to !== undefined ? { to: filter.to } : {}),
            ...(filter.type !== undefined ? { type: filter.type } : {}),
            ...(filter.key !== undefined ? { key: filter.key } : {}),
            ...(filter.since !== undefined ? { since: filter.since } : {}),
            ...(filter.until !== undefined ? { until: filter.until } : {}),
            includePrivate: false,
          });

    const out: HeldRecord[] = [];
    const seenCids = new Set<string>();

    for (const store of stores) {
      const allowPrivate = store.did === asker;
      const rows = store.select({
        ...(filter.to !== undefined ? { to: filter.to } : {}),
        ...(filter.type !== undefined ? { type: filter.type } : {}),
        ...(filter.key !== undefined ? { key: filter.key } : {}),
        ...(filter.since !== undefined ? { since: filter.since } : {}),
        ...(filter.until !== undefined ? { until: filter.until } : {}),
        includePrivate: allowPrivate,
      });

      if (filter.all === true) {
        for (const row of rows) {
          if (isHeldBack(row.header.at, nowInt)) continue;
          if (!allowPrivate && isPrivateType(row.header.type)) continue;
          if (filter.to !== undefined && row.header.to !== filter.to) continue;
          const cidStr = row.cid.toString();
          if (seenCids.has(cidStr)) continue;
          seenCids.add(cidStr);
          const body = decodeHeldBody(store.did, row.header.body);
          if (!recordVisibleTo(asker, store.did, row.header.type, body)) continue;
          out.push({ cid: row.cid, header: row.header, body });
        }
        continue;
      }

      const paths = new Set<string>();
      for (const row of rows) {
        if (!allowPrivate && isPrivateType(row.header.type)) continue;
        paths.add(`${row.header.type}\u0000${row.header.key}`);
      }

      for (const composite of paths) {
        const sep = composite.indexOf("\u0000");
        const recType = composite.slice(0, sep);
        const recKey = composite.slice(sep + 1);
        const candidates = store.atPath(recType, recKey).filter((r) => !isHeldBack(r.header.at, nowInt));
        if (candidates.length === 0) continue;
        const winner = resolvePath(candidates, activeLookup).refersTo;
        if (!winner || winner.header.body === null) continue;
        if (filter.to !== undefined && winner.header.to !== filter.to) continue;
        if (filter.since !== undefined && BigInt(winner.header.at) < BigInt(filter.since)) continue;
        if (filter.until !== undefined && BigInt(winner.header.at) >= BigInt(filter.until)) continue;
        const cidStr = winner.cid.toString();
        if (seenCids.has(cidStr)) continue;
        seenCids.add(cidStr);
        const body = decodeHeldBody(store.did, winner.header.body);
        if (!recordVisibleTo(asker, store.did, winner.header.type, body)) continue;
        out.push({ cid: winner.cid, header: winner.header, body });
      }
    }

    out.sort((a, b) => Number(b.header.at) - Number(a.header.at) || compareCid(b.cid, a.cid));
    if (filter.limit !== undefined && filter.limit >= 0) {
      return out.slice(0, filter.limit);
    }
    return out;
  };

  const queryMany = async (queries: readonly RecordQuery[]): Promise<HeldRecord[]> => {
    const byCid = new Map<string, HeldRecord>();
    for (const q of queries) {
      const batch = await querySingle(q);
      for (const rec of batch) {
        byCid.set(rec.cid.toString(), rec);
      }
    }
    return [...byCid.values()].sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
  };

  return {
    reader: {
      query: querySingle,
      localQuery: querySingle,
    },
    queryMany,
  };
}

export async function loadFoldedCityView(
  storage: Storage,
  reader: CityReader,
  cityDid: string,
  asker: string,
  ownerDid: string,
  is?: (did: string | undefined, who: Who) => boolean,
): Promise<{ readonly view: CityView; readonly admit: "open" | "manual"; readonly tagline?: string; readonly about?: string }> {
  const [folded, card] = await Promise.all([readCityLocal(reader, cityDid), readCityCardLocal(reader, cityDid)]);

  const coordinators = new Set<string>();
  const curators = new Set<string>();
  const inviters = new Set<string>();
  const residents = new Set<string>(folded.state.residents);

  for (const [did, held] of folded.state.roles) {
    if (held.has("coordinator")) coordinators.add(did);
    if (held.has("curator")) curators.add(did);
    if (held.has("inviter")) inviters.add(did);
  }

  if (is) {
    const candidateDids = new Set<string>([...storage.dids(), asker, ownerDid]);
    for (const step of folded.chain) {
      if (step.body?.who) candidateDids.add(step.body.who);
    }
    candidateDids.delete("");
    candidateDids.delete(cityDid);
    for (const did of candidateDids) {
      if (is(did, "coordinator")) coordinators.add(did);
      if (is(did, "curator")) curators.add(did);
      if (is(did, "inviter")) inviters.add(did);
      if (is(did, "resident")) residents.add(did);
    }
  }

  const myRoles: Role[] = [];
  if (coordinators.has(asker)) myRoles.push("coordinator");
  if (curators.has(asker)) myRoles.push("curator");
  if (inviters.has(asker)) myRoles.push("inviter");

  const seats = citySeatMaps(folded.state);
  const hasGovernanceChain = folded.chain.length > 0;

  const view: CityView = {
    did: cityDid,
    label: card?.name ?? cityDid,
    me: asker,
    resident: residents.has(asker),
    roles: myRoles,
    residents: [...residents].sort(),
    holders: {
      coordinator: [...coordinators].sort(),
      curator: [...curators].sort(),
      inviter: [...inviters].sort(),
    },
    ...(hasGovernanceChain ? { terms: folded.terms } : {}),
    ...seats,
    loaded: true,
    ...(card?.closed !== undefined ? { closed: card.closed } : {}),
  };

  return {
    view,
    admit: card?.admit ?? "manual",
    ...(card?.tagline ? { tagline: card.tagline } : {}),
    ...(card?.about ? { about: card.about } : {}),
  };
}
