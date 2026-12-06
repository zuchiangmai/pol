import { type Seat, seatState } from "@pol/app-kit";
import { heldAt, type OfficeTerm, officeTerms, PROPOSAL_MS, type Role } from "@pol/zu";
import { type CardRead, cardNow, type KeyChange } from "./card.ts";
import type { Elsewhere } from "./elsewhere.ts";
import { type History, historyOf } from "./history.ts";
import type { EmbassyCity, EmbassyInvite, EmbassyMotion, EmbassyRecord, LogEntry, OfficeStep } from "./model.ts";
import { holders, needed, openProposals, type Town, waiting } from "./town.ts";

/** Every version of each invitation path, oldest first: what was opened, and what was withdrawn since. */
export interface InviteVersion {
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  readonly to: string | undefined;
  readonly at: number;
  /** A removal: the invitation was withdrawn. */
  readonly removed: boolean;
  readonly pending: boolean;
  /** The handle a reserved visa holds (its key `seat:<name>`). */
  readonly name?: string;
  /** When a reserved visa ends unclaimed. */
  readonly until?: number;
}

const NOTHING_ELSEWHERE: Elsewhere = { reviews: [], apps: [] };

/** What a reading gives the page: the city, and its log. */
export interface Read {
  readonly city: EmbassyCity;
  readonly log: readonly LogEntry[];
  readonly history: History;
}

export function cityOf(
  town: Town,
  invites: readonly InviteVersion[],
  label: string,
  now: number,
  card?: CardRead,
  keyChanges: readonly KeyChange[] = [],
  elsewhere: Elsewhere = NOTHING_ELSEWHERE,
  seats: readonly Seat[] = [],
): Read {
  const did = town.did;
  const history = historyOf(did, town.chain, town.invitations, town.state);
  const known = history.agrees;
  const pendingOf = new Map<string, boolean>();

  const stepsOf = (role: Role): Map<string, OfficeStep[]> => {
    const out = new Map<string, OfficeStep[]>();
    if (!known) return out;
    for (const c of history.changed) {
      if (c.role !== role) continue;
      out.set(c.who, [...(out.get(c.who) ?? []), { id: c.id, at: c.at, by: c.by, on: c.on }]);
    }
    return out;
  };

  const joinRecord = (cid: string, who: string, at: number, note?: string): EmbassyRecord => ({
    id: cid,
    type: "polis/join",
    by: who,
    at,
    links: [did, cid, who],
    ...(note ? { note } : {}),
    pending: pendingOf.get(cid) ?? false,
  });
  const pending = waiting(town).map((j) => {
    const id = j.cid.toString();
    return joinRecord(id, j.header.by, Number(j.header.at), town.notes?.get(id));
  });
  const admits: EmbassyRecord[] = known
    ? history.admitted.map((a) => ({
        id: a.id,
        type: "polis/admit",
        by: a.by,
        at: a.at,
        links: [did, a.join, a.who],
        pending: pendingOf.get(a.id) ?? false,
      }))
    : [];

  const usedBy = new Map<string, string[]>();
  for (const a of history.admitted) if (a.invite !== undefined) usedBy.set(a.invite, [...(usedBy.get(a.invite) ?? []), a.who]);
  const paths = new Map<string, InviteVersion[]>();
  for (const v of invites) {
    if (v.to !== did) continue;
    const path = `${v.by}\u0000${v.key}`;
    paths.set(path, [...(paths.get(path) ?? []), v]);
  }
  const inviteList: EmbassyInvite[] = [];
  const withdrawn = new Map<string, number>();
  for (const versions of paths.values()) {
    const last = versions.at(-1) as InviteVersion;
    const signed = [...versions].reverse().find((v) => !v.removed);
    if (!signed) continue;
    const removal = last.removed ? last : undefined;
    if (removal) withdrawn.set(signed.cid, removal.at);
    const held = signed.name === undefined ? undefined : seats.find((s) => s.cid === signed.cid);
    const until = held?.until ?? signed.until ?? 0;
    inviteList.push({
      id: signed.cid,
      key: signed.cid,
      by: signed.by,
      at: signed.at,
      used: usedBy.get(signed.cid) ?? [],
      revoked: removal !== undefined,
      revokeRec: removal?.cid ?? "",
      pending: (removal ?? signed).pending,
      ...(signed.name === undefined
        ? {}
        : {
            seat: {
              name: signed.name,
              until,
              state: held ? seatState(held, now) : now > until ? "expired" : "open",
              ...(held?.claim ? { claimer: held.claim.by } : {}),
            },
          }),
    });
  }
  inviteList.sort((a, b) => b.at - a.at);

  const coords = new Set(holders(town, "coordinator"));
  const openers = new Map(town.chain.map((r) => [r.cid.toString(), r.header.by]));
  const motions: EmbassyMotion[] = openProposals(town, now)
    .filter((p) => (p.kind === "resident" ? town.state.residents.has(p.who) : p.ok !== coords.has(p.who)))
    .map((p) => ({
      id: p.cid.toString(),
      kind: p.kind === "resident" ? "remove" : "coord",
      who: p.who,
      on: p.ok,
      by: openers.get(p.cid.toString()) ?? "",
      at: p.at,
      until: p.at + PROPOSAL_MS,
      n: p.n,
      need: needed(p),
      votes: p.votes,
      why: "",
    }));

  const shown = card ? cardNow(card, (who) => coords.has(who)) : undefined;
  const city: EmbassyCity = {
    id: did,
    name: shown?.name || label,
    at: Number(town.chain[0]?.header.at ?? 0),
    tagline: shown?.tagline ?? "",
    about: shown?.about ?? "",
    logo: shown?.logo ?? "",
    open: shown?.listed ?? true,
    admit: shown?.admit ?? "",
    closed: shown?.closed ?? 0,
    members: town.state.residents,
    coords,
    curators: new Set(holders(town, "curator")),
    inviters: new Set(holders(town, "inviter")),
    coordLog: stepsOf("coordinator"),
    curatorLog: stepsOf("curator"),
    inviterLog: stepsOf("inviter"),
    pending,
    admits,
    invites: inviteList,
    motions,
  };
  const terms = known ? officeTerms(did, town.chain, town.invitations) : [];
  return { city, log: known ? logOf(history, inviteList, withdrawn, motions, now, card, keyChanges, elsewhere, terms) : [], history };
}

function logOf(
  history: History,
  invites: readonly EmbassyInvite[],
  withdrawn: ReadonlyMap<string, number>,
  motions: readonly EmbassyMotion[],
  now: number,
  card: CardRead | undefined,
  keyChanges: readonly KeyChange[],
  elsewhere: Elsewhere,
  terms: readonly OfficeTerm[],
): LogEntry[] {
  const out: LogEntry[] = [];
  const viaInvite = new Set(history.admitted.filter((a) => a.invite !== undefined).map((a) => a.join));
  for (const j of history.joins) {
    const id = j.cid.toString();
    if (!viaInvite.has(id)) out.push({ id, type: "polis/join", at: Number(j.header.at), by: j.header.by, kind: "gate" });
  }
  for (const a of history.admitted) {
    if (a.invite !== undefined) out.push({ id: a.id, type: "polis/admit", at: a.at, by: a.who, kind: "gate", via: "link" });
    else out.push({ id: a.id, type: "polis/admit", at: a.at, by: a.by, kind: "gate", who: a.who });
  }
  for (const l of history.left) if (!l.voted) out.push({ id: `${l.id}~left`, type: "polis/leave", at: l.at, by: l.who, kind: "gate" });
  const settledBy = new Set(history.counted.map((c) => c.id));
  for (const c of history.changed) {
    if (c.role === "coordinator" && settledBy.has(c.id)) continue;
    if (history.left.some((l) => l.id === c.id)) continue;
    const by = c.by === c.who && !c.on ? c.who : c.by;
    const type = c.role === "coordinator" ? "polis/coord" : c.role === "curator" ? "polis/curator" : "polis/inviter";
    const kind = c.role === "coordinator" ? "coord" : c.role === "curator" ? "events" : "invite";
    out.push({ id: `${c.id}~${c.role}`, type, at: c.at, by, kind, who: c.who, on: c.on });
  }
  const open = new Set(motions.filter((m) => now <= m.until).map((m) => m.id));
  for (const v of history.counted) {
    const live = open.has(v.proposal) || history.passed.has(v.proposal);
    if (!live) continue;
    const type = v.kind === "resident" ? "polis/remove" : "polis/coord";
    const kind = v.kind === "resident" ? "gate" : "coord";
    const entry: LogEntry = v.opened
      ? { id: v.id, type, at: v.at, by: v.by, kind, who: v.who, on: v.ok, ...(open.has(v.proposal) ? { pending: true } : {}) }
      : { id: v.id, type, at: v.at, by: v.by, kind, who: v.who, on: v.ok, approve: true };
    out.push(entry);
  }
  for (const inv of invites) {
    out.push({ id: inv.id, type: "polis/invite", at: inv.at, by: inv.by, kind: "invite" });
    if (inv.revoked) out.push({ id: inv.revokeRec, type: "polis/revoke", at: withdrawn.get(inv.id) ?? inv.at, by: inv.by, kind: "invite" });
  }
  for (const ask of card?.asks ?? []) {
    const fields = (["name", "about"] as const).filter((f) => ask.change[f] !== undefined);
    if (fields.length > 0) out.push({ id: ask.id, type: "polis/edit", at: ask.at, by: ask.by, kind: "look", fields });
    if (ask.change.admit !== undefined)
      out.push({ id: `${ask.id}~admit`, type: "pol/admit", at: ask.at, by: ask.by, kind: "gate", on: ask.change.admit === "open" });
    if (ask.change.listed !== undefined)
      out.push({ id: `${ask.id}~listed`, type: "polis/open", at: ask.at, by: ask.by, kind: "coord", open: ask.change.listed });
    if (ask.change.logo !== undefined)
      out.push({ id: `${ask.id}~logo`, type: "polis/logo", at: ask.at, by: ask.by, kind: "look", on: ask.change.logo !== "" });
  }
  for (const k of keyChanges) out.push({ id: k.id, type: "polis/keys", at: k.at, by: k.by, kind: "server", what: k.what, on: k.on });
  for (const r of elsewhere.reviews) {
    if (!heldAt(terms, r.by, "curator", r.at) && !heldAt(terms, r.by, "coordinator", r.at)) continue;
    out.push({ id: r.id, type: "polis/review", at: r.at, by: r.by, kind: "events", on: r.ok, title: r.title });
  }
  for (const w of elsewhere.apps) {
    if (!heldAt(terms, w.by, "coordinator", w.at)) continue;
    const type = w.what === "default" ? "polis/default" : "polis/delist";
    out.push({ id: w.id, type, at: w.at, by: w.by, kind: "apps", on: w.ok, name: w.name });
  }
  return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
}
