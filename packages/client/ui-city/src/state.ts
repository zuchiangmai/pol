import { cell, type Source } from "@pol/app-kit/source";
import type { LinkState, SyncStatus } from "@pol/device";
import type { Place } from "@pol/places";
import { originOf } from "./cities.ts";
import type { CityLine, CityMark, CityModel, CitySheet, CityStanding, CityWord, FoundCity, OtherCity, Wrong } from "./model.ts";
import { lineOf, noteOf, type Way, wordOf } from "./status.ts";
import { steady } from "./steady.ts";

const WAIT = 1500;
const DONE = 1200;
const SENT = 1200;
/** A first read is over once no set has been read for the first time for this long, ms. */
export const SETTLE = 2500;
const TYPING = 250;

/** The city as this device works it out (ctx.city.now()); undefined when nothing on the page reads it. */
export interface CityView {
  readonly me?: string | undefined;
  readonly loaded: boolean;
  readonly resident: boolean;
  readonly roles: readonly string[];
}

/** What the model reads and does: the kernel's services, and what touches the browser (index.ts). */
export interface CityEnv {
  /** The city the page shows, by its DID. */
  readonly did: string;
  /** How the page stands with the city's host now. */
  status(): SyncStatus;
  view(): CityView | undefined;
  /** The cities this device keeps (ctx.places); none when there is no such service. */
  places(): readonly Place[];
  /** The city's name as the shell shows it (empty while it has none). */
  name(): string;
  /** The person has asked to join this city and is not let in yet. */
  waits(): boolean;
  /** Shows another city: the page loads again at its address. */
  show(did: string): void;
  /** Goes to the city at a typed address; false when the address is no city's site. */
  add(address: string): Promise<boolean>;
  /** The cities the city index finds for a name, best first; undefined when it cannot be reached. */
  search(q: string): Promise<readonly FoundCity[] | undefined>;
  /** Keeps a city the index found, and shows it. */
  pick(found: FoundCity): void;
  forget(did: string): void;
  /** Signs a join of this city; fails with what to say when it cannot be signed. */
  apply(note?: string): Promise<void>;
  /** How joins to this city are admitted, when known. */
  admit?(): "open" | "manual" | undefined;
  /** Opens the identity flow for someone signed out on this device. */
  signIn?(): void;
  /** Tells whoever asks the person for their recovery key that something they pressed needs it (ctx.registration). */
  need(): void;
}

/** The model, with what its owner does with it: `again` when what it reads changed, `dispose` with the page. */
export interface CityState extends CityModel {
  again(): void;
  dispose(): void;
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const kept = <T>(prev: T, next: T): T => (same(prev, next) ? prev : next);

/** How the person stands here, from the city as this device works it out; undefined with no identity here. */
export function standingOf(view: CityView | undefined, waits: boolean): CityStanding | undefined {
  if (view?.me === undefined) return undefined;
  if (view.roles.includes("coordinator")) return "coordinator";
  if (view.roles.includes("curator")) return "curator";
  if (view.resident) return "resident";
  return waits ? "waiting" : "visitor";
}

const otherOf = (p: Place): OtherCity => ({
  did: p.did,
  name: p.name || p.handle || `…${p.did.slice(-6)}`,
  standing: p.standing,
  fresh: p.fresh,
  member: p.own || (p.standing !== undefined && p.standing !== "visitor"),
  ...(p.closed === undefined ? {} : { closed: p.closed }),
});

const linkOf = (way: Way): LinkState => (way === "back" ? "retrying" : way);

export function cityState(env: CityEnv): CityState {
  let pendingSince: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let wasFirst = false;
  let lastFirst: SyncStatus["first"];
  let firstGone: number | undefined;
  let firstTimer: ReturnType<typeof setTimeout> | undefined;
  const firstNow = (first: SyncStatus["first"], now: number): SyncStatus["first"] => {
    if (first) {
      lastFirst = first;
      firstGone = undefined;
      return first;
    }
    if (lastFirst === undefined) return undefined;
    firstGone ??= now;
    if (now - firstGone < SETTLE) {
      clearTimeout(firstTimer);
      firstTimer = setTimeout(read, firstGone + SETTLE - now + 50);
      return lastFirst;
    }
    lastFirst = undefined;
    firstGone = undefined;
    return undefined;
  };
  let doneUntil = 0;
  let doneTimer: ReturnType<typeof setTimeout> | undefined;
  let wasSending = false;
  let sentUntil = 0;
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  const way = steady(env.status().link);
  let wayTimer: ReturnType<typeof setTimeout> | undefined;
  const wayNow = (link: LinkState, now: number): Way => {
    const shown = way.read(link, now);
    clearTimeout(wayTimer);
    wayTimer = way.due === undefined ? undefined : setTimeout(read, way.due - now + 50);
    return shown === "down" ? "down" : shown === "back" ? "back" : link === "down" ? "retrying" : link;
  };
  const saidOf = (status: SyncStatus, now: number): Omit<SyncStatus, "link"> & { readonly link: Way } => ({
    ...status,
    link: wayNow(status.link, now),
    first: firstNow(status.first, now),
  });
  let open = false;
  let joining = false;
  let joinFailed: string | undefined;
  let found: readonly FoundCity[] | undefined;
  let foundFor = "";
  let wrong: Wrong | undefined;
  let going = false;
  let asked = 0;
  let typing: ReturnType<typeof setTimeout> | undefined;

  const visiting = (view: CityView | undefined): boolean => view?.me !== undefined && view.loaded && !view.resident;

  const markNow = (status: Omit<SyncStatus, "link"> & { readonly link: Way }, now: number): CityMark => {
    const busy = status.pending > 0 || status.held === "registering";
    if (!busy) pendingSince = undefined;
    else pendingSince ??= now;
    const waited = status.link === "down" || (pendingSince !== undefined && now - pendingSince >= WAIT);
    if (busy && !waited && again === undefined) {
      again = setTimeout(() => {
        again = undefined;
        read();
      }, WAIT + 100);
    }
    const fresh = env.places().some((p) => !p.shown && p.fresh);
    const word: CityWord | undefined = wordOf(status, waited) ?? (fresh ? { text: "", tone: "dot" } : undefined);
    if (status.first) wasFirst = true;
    else if (wasFirst && status.link !== "down") {
      wasFirst = false;
      doneUntil = now + DONE;
      clearTimeout(doneTimer);
      doneTimer = setTimeout(read, DONE + 50);
    }
    const said = lineOf(status, now, waited);
    if (said?.flow === "send") wasSending = true;
    else if (wasSending) {
      wasSending = false;
      if (status.pending === 0 && status.link !== "down" && status.link !== "back") {
        sentUntil = now + SENT;
        clearTimeout(sentTimer);
        sentTimer = setTimeout(read, SENT + 50);
      }
    }
    const line: CityLine | undefined =
      said ?? (now < doneUntil ? { text: "", flow: "done" } : now < sentUntil ? { text: "", flow: "sent" } : undefined);
    const view = env.view();
    const visit = visiting(view) ? (env.waits() ? "waiting" : "visitor") : undefined;
    return { word, line, visit, link: linkOf(status.link) };
  };

  const sheetNow = (status: Omit<SyncStatus, "link"> & { readonly link: Way }, now: number): CitySheet => {
    const view = env.view();
    const signedOut = view?.me === undefined && env.did !== "" && env.signIn !== undefined;
    const manualJoin = env.admit?.() === "manual";
    return {
      open,
      here: { did: env.did, name: env.name() },
      standing: standingOf(view, env.waits()),
      others: env
        .places()
        .filter((p) => !p.shown)
        .map(otherOf),
      note: noteOf(status, now),
      held: status.link !== "down" && status.held === "unregistered",
      visiting: visiting(view),
      ...(signedOut ? { signedOut: true } : {}),
      ...(manualJoin ? { manualJoin: true } : {}),
      waiting: env.waits(),
      joining,
      joinFailed,
      found,
      wrong,
      going,
    };
  };

  const first = saidOf(env.status(), Date.now());
  const mark = cell(markNow(first, Date.now()));
  const sheet = cell(sheetNow(first, Date.now()));

  function read(): void {
    const now = Date.now();
    const status = saidOf(env.status(), now);
    const m = markNow(status, now);
    const was = mark.getSnapshot();
    const nextMark: CityMark = { word: kept(was.word, m.word), line: kept(was.line, m.line), visit: m.visit, link: m.link };
    if (!same(was, nextMark)) mark.set(nextMark);
    const s = sheetNow(status, now);
    const before = sheet.getSnapshot();
    const nextSheet: CitySheet = {
      ...s,
      here: kept(before.here, s.here),
      others: kept(before.others, s.others),
      found: kept(before.found, s.found),
    };
    if (!same(before, nextSheet)) sheet.set(nextSheet);
  }

  const ask = async (q: string): Promise<void> => {
    const n = ++asked;
    const answers = await env.search(q).catch(() => undefined);
    if (n !== asked) return;
    found = answers?.length ? answers : undefined;
    foundFor = q;
    read();
  };

  return {
    sources: { mark: mark as Source<CityMark>, sheet: sheet as Source<CitySheet> },
    again: read,
    open() {
      open = true;
      read();
    },
    close() {
      open = false;
      read();
    },
    go: (did) => env.show(did),
    forget: (did) => env.forget(did),
    pick: (one) => {
      if (one.did !== env.did) env.pick(one);
    },
    look(text) {
      wrong = undefined;
      clearTimeout(typing);
      asked++;
      const q = text.trim();
      if (q === "") {
        found = undefined;
        foundFor = "";
      } else typing = setTimeout(() => void ask(q), TYPING);
      read();
    },
    async goTo(text) {
      const q = text.trim();
      if (q === "" || going) return;
      clearTimeout(typing);
      going = true;
      wrong = undefined;
      read();
      try {
        if (originOf(q) !== undefined) {
          if (!(await env.add(q))) wrong = "address";
          return;
        }
        if (foundFor !== q) await ask(q);
        if (foundFor !== q) return;
        const other = found?.find((x) => x.did !== env.did);
        if (other) env.pick(other);
        else if (!found?.length) wrong = "name";
      } finally {
        going = false;
        read();
      }
    },
    need() {
      open = false;
      read();
      env.need();
    },
    signIn() {
      open = false;
      read();
      env.signIn?.();
    },
    async join(note) {
      if (joining) return;
      joining = true;
      joinFailed = undefined;
      read();
      try {
        await env.apply(note);
      } catch (err) {
        joinFailed = err instanceof Error ? err.message : String(err);
      } finally {
        joining = false;
        read();
      }
    },
    dispose() {
      clearTimeout(again);
      clearTimeout(doneTimer);
      clearTimeout(wayTimer);
      clearTimeout(sentTimer);
      clearTimeout(firstTimer);
      clearTimeout(typing);
    },
  };
}
