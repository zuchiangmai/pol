import { type CityView, type FileRef, fileCid, ref } from "@pol/app-kit";
import type { PoapDrop, PoapEventOption, PoapFrame, PoapHolder, PoapImage, PoapMark, PoapMode, PoapOrigin, PoapSnap } from "./model.ts";
import type { PoapSlice } from "./units.ts";

/** Where a drop's record lives, so the model can rewrite or remove it. */
export interface DropPath {
  readonly by: string;
  readonly key: string;
  readonly event: string;
}

interface PoapFold {
  readonly me: string;
  readonly city: NonNullable<PoapSnap["city"]>;
  readonly drops: readonly PoapDrop[];
  readonly events: readonly PoapEventOption[];
  readonly marks: ReadonlyMap<string, PoapMark>;
  readonly paths: ReadonlyMap<string, DropPath>;
  readonly files: readonly FileRef[];
}

/** Compares claim codes the way people type them: trimmed, case-insensitive. */
export const normCode = (s: string): string => s.trim().toLowerCase();

const imageOf = (file: FileRef | undefined): PoapImage | null =>
  file ? { cid: fileCid(file), type: file.mime, size: Number(file.size) } : null;

/**
 * The drops of the city as `view.me` sees them. Pure, and linear in the records: claims and grants are grouped by
 * drop once. A check-in claim counts when its signer is checked in, or was until a host undid it; a manager's latest
 * revoke of a person outweighs any claim of theirs. A drop's code and its holders are kept only for those who manage it;
 * anyone else reads how many hold it and whether they do.
 */
export function foldPoap(data: PoapSlice, view: CityView): PoapFold {
  const me = view.me ?? "";
  const coordinators = new Set(view.holders.coordinator);
  const residents = new Set(view.residents);
  const isCoord = me !== "" && coordinators.has(me);
  const isResident = me !== "" && (residents.has(me) || isCoord);
  const happenings = data.events(view);
  const capabilities = data.capabilities(view);
  const unchecked = data.unchecked(view);
  const poapOn = (eventRef: string): boolean => eventRef === "" || (capabilities.get(eventRef)?.poap.enabled ?? false);
  const eventById = new Map(happenings.map((h) => [h.ref, h]));
  const eventSeen = new Map<string, ReadonlySet<string>>();
  const eventHosts = new Map<string, ReadonlySet<string>>();

  for (const h of happenings) {
    eventSeen.set(h.ref, new Set(h.seen));
    eventHosts.set(h.ref, new Set(h.hosts));
  }

  const canManageEvent = (eventRef: string, who: string): boolean => {
    if (who === "") return false;
    if (coordinators.has(who)) return true;
    return eventHosts.get(eventRef)?.has(who) ?? false;
  };

  const canAuthorDrop = (by: string, eventRef: string): boolean => {
    if (eventRef !== "") {
      const h = eventById.get(eventRef);
      if (!h) return coordinators.has(by);
      return coordinators.has(by) || (eventHosts.get(eventRef)?.has(by) ?? false);
    }
    return coordinators.has(by) || residents.has(by);
  };

  const claimsByDrop = new Map<string, (typeof data.claims)[number][]>();
  for (const c of data.claims) {
    const list = claimsByDrop.get(c.key);
    if (list) list.push(c);
    else claimsByDrop.set(c.key, [c]);
  }

  const grantsByDrop = new Map<string, (typeof data.grants)[number][]>();
  for (const g of data.grants) {
    const list = grantsByDrop.get(g.body.drop);
    if (list) list.push(g);
    else grantsByDrop.set(g.body.drop, [g]);
  }

  const nextKeys = new Map<string, DropPath>();
  const files: FileRef[] = [];
  const drops: PoapDrop[] = [];
  const marks = new Map<string, PoapMark>();

  for (const item of data.drops) {
    const eventRef = item.body.event ?? "";
    if (!canAuthorDrop(item.by, eventRef)) continue;
    if (item.body.image) files.push(item.body.image);

    const id = ref(item.by, item.key);
    nextKeys.set(id, { by: item.by, key: item.key, event: eventRef });

    const mode: PoapMode = item.body.mode ?? (eventRef ? "checkin" : "secret");
    const frame: PoapFrame = item.body.frame ?? "stamp";
    const secret = item.body.secret ?? "";
    const active = item.body.active !== false;
    const ev = eventRef ? eventById.get(eventRef) : undefined;
    const seenSet = eventRef ? eventSeen.get(eventRef) : undefined;
    const uncheckedSet = eventRef ? unchecked.get(eventRef) : undefined;
    const capabilityOn = poapOn(eventRef);
    const canGrant = (who: string): boolean => (eventRef ? canManageEvent(eventRef, who) : who === item.by || coordinators.has(who));

    const holdersMap = new Map<string, PoapHolder>();

    const dropClaims = claimsByDrop.get(id) ?? [];
    for (const c of dropClaims) {
      let via: PoapOrigin | null = null;
      if (mode === "checkin") {
        if (seenSet?.has(c.by) || uncheckedSet?.has(c.by)) via = "checkin";
      } else if (mode === "secret") {
        if (secret !== "" && normCode(c.body.code ?? "") === normCode(secret)) via = "secret";
      }
      if (!via) continue;
      const prev = holdersMap.get(c.by);
      if (!prev || c.at >= prev.at) {
        holdersMap.set(c.by, { who: c.by, at: c.at, via, by: c.by, pending: c.pending });
      }
    }

    const dropGrants = [...(grantsByDrop.get(id) ?? [])]
      .filter((g) => canGrant(g.by))
      .sort((a, b) => a.at - b.at || (a.by < b.by ? -1 : 1));
    const latestGrant = new Map<string, (typeof dropGrants)[number]>();
    for (const g of dropGrants) latestGrant.set(g.body.who, g);

    const revokedSet = new Set<string>();
    for (const [who, g] of latestGrant) {
      if (g.body.ok) {
        holdersMap.set(who, { who, at: g.at, via: "grant", by: g.by, pending: g.pending });
      } else {
        holdersMap.delete(who);
        revokedSet.add(who);
      }
    }

    const holders = [...holdersMap.values()].sort((a, b) => b.at - a.at || (a.who < b.who ? -1 : 1));
    const mine = me ? holdersMap.get(me) : undefined;
    const canManage = me !== "" && canGrant(me);
    const revoked = me !== "" && revokedSet.has(me);
    const eligible =
      me !== "" &&
      active &&
      capabilityOn &&
      !mine &&
      !revoked &&
      (mode === "checkin" ? Boolean(seenSet?.has(me)) : mode === "secret" ? secret !== "" : false);

    drops.push({
      id,
      key: item.key,
      by: item.by,
      at: item.at,
      title: item.body.title,
      about: item.body.about ?? "",
      event: eventRef,
      eventTitle: ev?.body.title ?? "",
      eventStart: ev?.body.start ?? 0,
      eventTz: ev?.body.tz ?? "",
      frame,
      image: imageOf(item.body.image),
      mode,
      secret: canManage ? secret : "",
      active,
      pending: item.pending,
      canManage,
      owned: Boolean(mine),
      ownedAt: mine?.at ?? null,
      ownedVia: mine?.via ?? null,
      eligible,
      capabilityOn,
      revoked,
      count: holders.length,
      holders: canManage ? holders : mine ? [mine] : [],
    });
    if (canManage && capabilityOn && eventRef !== "")
      for (const h of holders) {
        const key = `${eventRef}\u0000${h.who}`;
        if (marks.get(key) !== "held") marks.set(key, h.pending ? "pending" : "held");
      }
  }

  drops.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));

  const events: PoapEventOption[] = happenings
    .filter((h) => h.standing === "on" || canManageEvent(h.ref, me))
    .sort((a, b) => b.body.start - a.body.start)
    .map((h) => ({
      id: h.ref,
      title: h.body.title,
      start: h.body.start,
      tz: h.body.tz ?? "",
      canManage: canManageEvent(h.ref, me),
      checkedIn: me !== "" && (eventSeen.get(h.ref)?.has(me) ?? false),
      poapOn: poapOn(h.ref),
    }));
  return {
    me,
    city: { id: view.did, name: view.label, residents: [...view.residents], canIssueCity: isResident },
    drops,
    events,
    marks,
    paths: nextKeys,
    files,
  };
}
