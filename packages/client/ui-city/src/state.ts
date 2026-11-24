// The city's model (model.ts CityModel): how the page stands with the
// city's host, how the person stands in the city, the other cities kept
// here, finding a city by its name or address, and asking to join, folded
// into two sources and the sheet's actions. It reads what it is given
// (CityEnv: the kernel's services and what touches the browser, from the
// row's service, index.ts) and is told to read again (`again`) when one of
// them says it changed.
//
// sync/status comes many times a second while the city is live. Each source
// is set only when what it says changed, and a part that did not change
// keeps its reference, so a status that changes nothing draws nothing.
//
// Four moments are the model's own. Records on their way get a word only
// once they have taken a moment (most are gone before anyone could read one);
// a first read is over only once no set has been read for the first time for
// a moment (a page reads its sets one after another, each a first read of its
// own, and the line would say 同步中 and green by turns); its end shows green
// for a moment before the line goes; and the way to the city is said only once
// a change has held (steady.ts), so a network that comes and goes does not
// make the page say 离线 and take it back.

import { cell, type Source } from "@pol/app-kit/source";
import type { LinkState, SyncStatus } from "@pol/device";
import type { Place } from "@pol/places";
import { originOf } from "./cities.ts";
import type { CityLine, CityMark, CityModel, CitySheet, CityStanding, CityWord, FoundCity, OtherCity, Wrong } from "./model.ts";
import { lineOf, noteOf, type Way, wordOf } from "./status.ts";
import { steady } from "./steady.ts";

/** Records on their way are worth a word once they have waited this long, ms. */
const WAIT = 1500;
/** The end of a first read shows green this long, ms. */
const DONE = 1200;
/** Records said to be on their way, once they have all arrived, light the road to the city this long, ms. */
const SENT = 1200;
/** A first read is over once no set has been read for the first time for this long, ms. */
export const SETTLE = 2500;
/** What is typed is sent to the city index once typing has paused this long, ms. */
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
  /** The city's name as the shell shows it (empty while it has none), and what it says it is. */
  name(): string;
  about(): string;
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
/** `next`, or `prev` when it says the same: what did not change keeps its reference. */
const kept = <T>(prev: T, next: T): T => (same(prev, next) ? prev : next);

/** How the person stands here, from the city as this device works it out; undefined with no identity here. */
export function standingOf(view: CityView | undefined, waits: boolean): CityStanding | undefined {
  if (view?.me === undefined) return undefined;
  if (view.roles.includes("coordinator")) return "coordinator";
  if (view.roles.includes("curator")) return "curator";
  if (view.resident) return "resident";
  return waits ? "waiting" : "visitor";
}

/** Another kept city as the sheet lists it: not the one shown. */
const otherOf = (p: Place): OtherCity => ({
  did: p.did,
  name: p.name || p.handle || `…${p.did.slice(-6)}`,
  standing: p.standing,
  fresh: p.fresh,
  member: p.own || (p.standing !== undefined && p.standing !== "visitor"),
});

/** What `<html data-link>` says for a way as the page says it: one that came back and is not believed yet is `retrying`. */
const linkOf = (way: Way): LinkState => (way === "back" ? "retrying" : way);

export function cityState(env: CityEnv): CityState {
  // The moments.
  let pendingSince: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let wasFirst = false;
  /** The last first read the device told of, and since when it has told of none. */
  let lastFirst: SyncStatus["first"];
  let firstGone: number | undefined;
  let firstTimer: ReturnType<typeof setTimeout> | undefined;
  /** The first read as the page says it: one that has just ended is still going if another may follow. */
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
  /** The way as the page says it at `now`: the link held steady, a drop not yet said being the link's own `retrying`. */
  const wayNow = (link: LinkState, now: number): Way => {
    const shown = way.read(link, now);
    clearTimeout(wayTimer);
    wayTimer = way.due === undefined ? undefined : setTimeout(read, way.due - now + 50);
    return shown === "down" ? "down" : shown === "back" ? "back" : link === "down" ? "retrying" : link;
  };
  /** The status as the page says it: the link's state replaced by the steady way, read once for each reading. */
  const saidOf = (status: SyncStatus, now: number): Omit<SyncStatus, "link"> & { readonly link: Way } => ({
    ...status,
    link: wayNow(status.link, now),
    first: firstNow(status.first, now),
  });
  // The sheet.
  let open = false;
  let joining = false;
  let joinFailed: string | undefined;
  let found: readonly FoundCity[] | undefined;
  /** What the answers in `found` are to. */
  let foundFor = "";
  let wrong: Wrong | undefined;
  let going = false;
  /** Counts the questions to the index and the changes to the field: an answer asked before either is stale, and dropped. */
  let asked = 0;
  let typing: ReturnType<typeof setTimeout> | undefined;

  const visiting = (view: CityView | undefined): boolean => view?.me !== undefined && view.loaded && !view.resident;

  const markNow = (status: Omit<SyncStatus, "link"> & { readonly link: Way }, now: number): CityMark => {
    // Records on their way, and the person's identity registered again, are worth a word only when they take a
    // moment; the moment is read again then.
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
    // With nothing to say of this city, a dot says that another city has something new (zumind 0157).
    const fresh = env.places().some((p) => !p.shown && p.fresh);
    const word: CityWord | undefined = wordOf(status, waited) ?? (fresh ? { text: "", tone: "dot" } : undefined);
    // A first read that has just ended shows green for a moment, then the line goes.
    if (status.first) wasFirst = true;
    else if (wasFirst && status.link !== "down") {
      wasFirst = false;
      doneUntil = now + DONE;
      clearTimeout(doneTimer);
      doneTimer = setTimeout(read, DONE + 50);
    }
    const said = lineOf(status, now, waited);
    // Records said to be on their way that have all arrived light the road to the city for a moment; ones gone
    // before anything was said, say nothing.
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
      here: { did: env.did, name: env.name(), about: env.about() },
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

  /** Reads everything again; a source is set only when what it says changed, each part kept when it did not. */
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

  /** Asks the city index for the cities a name finds. */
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
      // An answer still on its way is to what was typed before.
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
        // A name: the first city found for it that is not this one, asked now if the answers are not for it yet.
        if (foundFor !== q) await ask(q);
        // The field changed while the index was asked: the answers are to what is typed now.
        if (foundFor !== q) return;
        const other = found?.find((x) => x.did !== env.did);
        if (other) env.pick(other);
        // Only this city is found: the person is in it already.
        else if (!found?.length) wrong = "name";
      } finally {
        going = false;
        read();
      }
    },
    need() {
      // The sheet closes first: what asks for the key is a sheet of its own.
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
