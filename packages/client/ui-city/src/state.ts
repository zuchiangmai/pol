import { cell, type Source } from "@pol/app-kit/source";
import type { LinkState, SyncStatus } from "@pol/device";
import type { Place } from "@pol/places";
import { originOf } from "./cities.ts";
import type { CityLine, CityMark, CityModel, CitySheet, CityStanding, CityWord, FoundCity, OtherCity, Wrong } from "./model.ts";
import { clockOf, lineOf, noteOf, type Way, wordOf } from "./status.ts";
import { steady } from "./steady.ts";

const WAIT = 1500;
const DONE = 1200;
const SENT = 1200;
export const SETTLE = 2500;
const TYPING = 250;

export interface CityView {
  readonly me?: string | undefined;
  readonly loaded: boolean;
  readonly resident: boolean;
  readonly roles: readonly string[];
}

export interface CityEnv {
  readonly did: string;
  status(): SyncStatus;
  view(): CityView | undefined;
  places(): readonly Place[];
  name(): string;
  waits(): boolean;
  show(did: string): void;
  add(address: string): Promise<boolean>;
  search(q: string): Promise<readonly FoundCity[] | undefined>;
  pick(found: FoundCity): void;
  forget(did: string): void;
  apply(note?: string): Promise<void>;
  admit?(): "open" | "manual" | undefined;
  signIn?(): void;
  need(): void;
}

export interface CityState extends CityModel {
  again(): void;
  dispose(): void;
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const kept = <T>(prev: T, next: T): T => (same(prev, next) ? prev : next);

function standingOf(view: CityView | undefined, waits: boolean): CityStanding | undefined {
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
    const syncedWhen = status.syncedAt === undefined ? undefined : clockOf(status.syncedAt, now);
    const pending = status.pending > 0 ? status.pending : undefined;
    const cut = (status.cut?.length ?? 0) > 0 ? true : undefined;
    return {
      word,
      line,
      visit,
      link: linkOf(status.link),
      ...(syncedWhen === undefined ? {} : { syncedWhen }),
      ...(pending === undefined ? {} : { pending }),
      ...(cut === undefined ? {} : { cut }),
    };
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
    const nextMark: CityMark = {
      word: kept(was.word, m.word),
      line: kept(was.line, m.line),
      visit: m.visit,
      link: m.link,
      ...(m.syncedWhen === undefined ? {} : { syncedWhen: m.syncedWhen }),
      ...(m.pending === undefined ? {} : { pending: m.pending }),
      ...(m.cut === undefined ? {} : { cut: m.cut }),
    };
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
