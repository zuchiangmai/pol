// The city as V0.2's embassy views read it (@pol/app-kit/views/embassy),
// built from the chain and the invitations this app reads (town.ts) and what
// happened on the chain (history.ts). Who is a resident and who holds what is
// cityState's answer; history only says since when and by whom. The log also
// says what the city's officers signed in other apps (elsewhere.ts).

import type { AppServices } from "@pol/app-kit";
import {
  type EmbassyCity,
  type EmbassyInvite,
  type EmbassyMotion,
  type EmbassyRecord,
  FOREVER,
  type LogEntry,
  type OfficeStep,
} from "@pol/app-kit/views/embassy";
import { heldAt, INVITE_TYPE, type OfficeTerm, officeTerms, PROPOSAL_MS, type Role } from "@pol/zu";
import { type CardRead, cardNow, type KeyChange } from "./card.ts";
import type { Elsewhere } from "./elsewhere.ts";
import { type History, historyOf } from "./history.ts";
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
}

/** Reads every version of the city's invitations, removals included. */
export async function readInvites(store: AppServices["store"], did: string): Promise<InviteVersion[]> {
  const held = await store.query({ to: did, type: INVITE_TYPE, all: true });
  return held
    .map((r) => {
      const header = r.header as { by: string; key: string; to?: string; at: number | bigint; body?: unknown };
      return {
        cid: r.cid.toString(),
        by: header.by,
        key: header.key,
        to: header.to,
        at: Number(header.at),
        removed: header.body === null || (r.body === undefined && header.body === undefined),
        pending: r.pending === true,
      };
    })
    .sort((a, b) => a.at - b.at);
}

const NONE = new Map<string, never>();
const NO_ONE = new Set<string>();
const NOTHING_ELSEWHERE: Elsewhere = { reviews: [], apps: [] };

/** What the views get from a reading: the city, and its log. */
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
): Read {
  const did = town.did;
  const history = historyOf(did, town.chain, town.invitations, town.state);
  const known = history.agrees;
  // Governance records are delivered before they count (the kernel writes them confirmed): none waits on the device.
  const pendingOf = new Map<string, boolean>();

  // Offices: who holds which now (cityState), and since when (the walk).
  const stepsOf = (role: Role): Map<string, OfficeStep[]> => {
    const out = new Map<string, OfficeStep[]>();
    if (!known) return out;
    for (const c of history.changed) {
      if (c.role !== role) continue;
      out.set(c.who, [...(out.get(c.who) ?? []), { id: c.id, at: c.at, by: c.by, on: c.on }]);
    }
    return out;
  };

  const joinRecord = (cid: string, who: string, at: number): EmbassyRecord => ({
    id: cid,
    type: "polis/join",
    by: who,
    at,
    links: [did, cid, who],
    body: {},
    pending: pendingOf.get(cid) ?? false,
  });
  const joins = history.joins.map((j) => joinRecord(j.cid.toString(), j.header.by, Number(j.header.at)));
  const pending = waiting(town).map((j) => joinRecord(j.cid.toString(), j.header.by, Number(j.header.at)));
  const admits: EmbassyRecord[] = known
    ? history.admitted.map((a) => ({
        id: a.id,
        type: "polis/admit",
        by: a.by,
        at: a.at,
        links: [did, a.join, a.who],
        body: {},
        pending: pendingOf.get(a.id) ?? false,
      }))
    : [];

  // Invitations: one per path, as first signed; withdrawn when the path's latest version is a removal.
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
    inviteList.push({
      id: signed.cid,
      key: signed.cid,
      by: signed.by,
      at: signed.at,
      n: 1,
      until: FOREVER,
      used: usedBy.get(signed.cid) ?? [],
      revoked: removal !== undefined,
      revokeRec: removal?.cid ?? "",
      name: undefined,
      claimed: undefined,
      pending: (removal ?? signed).pending,
    });
  }
  inviteList.sort((a, b) => b.at - a.at);

  // Open proposals about coordinators, as motions; one that would change nothing is left out (V0.2 did the same).
  const coords = new Set(holders(town, "coordinator"));
  const openers = new Map(town.chain.map((r) => [r.cid.toString(), r.header.by]));
  const motions: EmbassyMotion[] = openProposals(town, now)
    .filter((p) => p.ok !== coords.has(p.who))
    .map((p) => ({
      id: p.cid.toString(),
      kind: "coord",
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

  // The card as the city's host will sign it with every word for it here (card.ts).
  const shown = card ? cardNow(card, (who) => coords.has(who)) : undefined;
  const city: EmbassyCity = {
    id: did,
    name: shown?.name || label,
    at: Number(town.chain[0]?.header.at ?? 0),
    founder: "",
    founderOn: false,
    about: shown?.about ?? "",
    logo: shown?.logo ?? "",
    home: "",
    slug: "",
    // On the public list unless the card says otherwise (zumind 0153: the owner's choice; V0.2 kept a city off its door until a coordinator put it on).
    open: shown?.listed ?? true,
    applyNote: "",
    admit: shown?.admit ?? "",
    members: town.state.residents,
    coords,
    curators: new Set(holders(town, "curator")),
    inviters: new Set(holders(town, "inviter")),
    coordLog: stepsOf("coordinator"),
    curatorLog: stepsOf("curator"),
    inviterLog: stepsOf("inviter"),
    pending,
    joins,
    admits,
    invites: inviteList,
    motions,
    programs: NONE,
    reviews: [],
    rekeys: [],
    rekeyed: NO_ONE,
    allies: NONE,
    names: NONE,
  };
  const terms = known ? officeTerms(did, town.chain, town.invitations) : [];
  return { city, log: known ? logOf(history, inviteList, withdrawn, motions, now, card, keyChanges, elsewhere, terms) : [], history };
}

/** The city's log (城志): every record on the chain that took effect, and the invitations opened and withdrawn, newest first. */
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
  for (const l of history.left) out.push({ id: `${l.id}~left`, type: "polis/leave", at: l.at, by: l.who, kind: "gate" });
  // Offices given and ended. A coordinator's office that a proposal settled is logged with the votes below.
  const settledBy = new Set(history.counted.map((c) => c.id));
  for (const c of history.changed) {
    if (c.role === "coordinator" && settledBy.has(c.id)) continue;
    // Leaving ends every office; the log says so once, as leaving.
    if (history.left.some((l) => l.id === c.id)) continue;
    const by = c.by === c.who && !c.on ? c.who : c.by;
    const type = c.role === "coordinator" ? "polis/coord" : c.role === "curator" ? "polis/curator" : "polis/inviter";
    const kind = c.role === "coordinator" ? "coord" : c.role === "curator" ? "events" : "invite";
    out.push({ id: `${c.id}~${c.role}`, type, at: c.at, by, kind, who: c.who, on: c.on });
  }
  // Votes: those that opened a proposal still open or passed, and those that joined one.
  const open = new Set(motions.filter((m) => now <= m.until).map((m) => m.id));
  for (const v of history.counted) {
    const live = open.has(v.proposal) || history.passed.has(v.proposal);
    if (!live) continue;
    const entry: LogEntry = v.opened
      ? {
          id: v.id,
          type: "polis/coord",
          at: v.at,
          by: v.by,
          kind: "coord",
          who: v.who,
          on: v.ok,
          ...(open.has(v.proposal) ? { pending: true } : {}),
        }
      : { id: v.id, type: "polis/coord", at: v.at, by: v.by, kind: "coord", who: v.who, on: v.ok, approve: true };
    out.push(entry);
  }
  for (const inv of invites) {
    out.push({ id: inv.id, type: "polis/invite", at: inv.at, by: inv.by, kind: "invite", n: inv.n });
    if (inv.revoked) out.push({ id: inv.revokeRec, type: "polis/revoke", at: withdrawn.get(inv.id) ?? inv.at, by: inv.by, kind: "invite" });
  }
  // Words for the city's card, as V0.2 logged polis/edit, polis/logo and polis/open; its name, description and logo under 外观, as V0.2 filed them.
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
  // Signed in other apps: a review counts from a curator or coordinator, an app word from a coordinator, in office when they signed it.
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
