// How the page stands with the city's host, said in one place: beside the
// city's mark. Drawn by hand, as it was in apps/web (city-status.ts), until P2
// rewrites it as components; the city's sheet is put on the page by whoever
// mounts it (ui-city puts it in shell.overlay, index.ts).
//
// The page works from what the device holds, so most of the time there is
// nothing to say and nothing is shown. Two things get a word beside the
// mark: there is no way to the city (「离线」; the page goes on working), and
// records are on their way (「正在发送 2 项」). Pressing the mark opens the
// city's sheet, which lists the cities to switch to and finds another by its
// name or address; it says how the link stands only when something is not as
// it should be. Under a page's bar, a thin line moves while the device and
// the city fill in each other's records (「同步中」 on a first read), stands
// dashed while the city cannot be reached (「更新于 今天 21:24」), and is
// gone the rest of the time. What one record waits
// for is said on that record, in the page that lists it.
//
// The sheet also introduces the city (what its card says it is, under its
// name) and, for a visitor, asks to join it: one press signs the join (the
// passport's, through the shell), and from then on the sheet says the join
// waits for a coordinator (待准入) in place of the button.

import type { SyncStatus } from "@pol/device";
import { clockOpts, domain, fmt } from "@pol/ui/words";
import type { Context } from "cordis";
import { type FoundCity, originOf } from "./cities.ts";

const tShell = domain("pol-shell");
const tPassport = domain("passport");
// The passport's own sentence for a join that waits, said the same way here.
const tPolPassport = domain("pol-passport");
const tKernel = domain("kernel");
const tOs = domain("os");

export interface CityWord {
  readonly text: string;
  /** `bad`: something only the person can put right. */
  readonly tone: "quiet" | "busy" | "bad";
}

/**
 * The word beside the city's mark; undefined when there is nothing a person needs to know.
 * `waited`: the records on their way have been so for a moment (most are gone before anyone could read a word).
 */
export function wordOf(
  status: Pick<SyncStatus, "link" | "pending"> & Partial<Pick<SyncStatus, "held">>,
  waited: boolean,
): CityWord | undefined {
  if (status.link === "down") return { text: tPassport("离线"), tone: "quiet" };
  // The directory does not have the person's identity (ctx.registration): nothing they write is sent until it is
  // registered again, so that is what is said, not how many records wait.
  if (status.held === "unregistered") return { text: tShell("身份未注册"), tone: "bad" };
  if (status.held === "registering") return waited ? { text: tShell("正在 PLC 注册"), tone: "busy" } : undefined;
  if (status.pending > 0 && waited) return { text: tShell("正在发送 {n, number} 项", { n: status.pending }), tone: "busy" };
  return undefined;
}

/** A time as a person says it on the day `now`, in the person's language: 今天 21:24, 昨天 21:24, 11月16日 21:24. */
export function clockOf(at: number, now: number): string {
  const clock = fmt.time(at);
  const day = (ms: number): number => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return tShell("今天 {time}", { time: clock });
  if (days === 1) return tShell("昨天 {time}", { time: clock });
  return fmt.dateTime(at, { month: "short", day: "numeric", ...clockOpts() });
}

/** How old what the device holds is while the city cannot be reached: 更新于 今天 21:24. */
const updatedAt = (syncedAt: number, now: number): string => tShell("更新于 {time}", { time: clockOf(syncedAt, now) });

/**
 * What the city's sheet says about the link; undefined when all is as it should be, which is most of the time.
 * One line: 离线 with how old what is here is, 正在连接…, and what has not been sent.
 */
export function noteOf(
  status: Pick<SyncStatus, "link" | "syncedAt" | "pending"> & Partial<Pick<SyncStatus, "held">>,
  now: number,
): string | undefined {
  const parts: string[] = [];
  if (status.link === "down") parts.push(tPassport("离线"), ...(status.syncedAt === undefined ? [] : [updatedAt(status.syncedAt, now)]));
  else if (status.link === "retrying") parts.push(tShell("正在连接…"));
  if (status.link !== "down" && status.held === "unregistered") parts.push(tShell("身份未注册"));
  if (status.pending > 0) parts.push(tShell("{n, number} 项未发送", { n: status.pending }));
  return parts.length ? parts.join(" · ") : undefined;
}

/**
 * How the line under a page's bar moves: `both`, two lights crossing, while the device and the city compare and fill
 * in each other's records (sync.md, set reconciliation); `send`, one light towards the city, while records of the
 * person's are on their way; `done`, green for a moment once a first read is over; `off`, a still dashed line with no
 * way to the city.
 */
export type Flow = "both" | "send" | "done" | "off";

/** The line under a page's bar; undefined when the page is as new as the city and nothing is on its way. */
export function lineOf(
  status: Pick<SyncStatus, "link" | "syncedAt" | "first"> & Partial<Pick<SyncStatus, "pending" | "held">>,
  now: number,
  waited = false,
): { readonly text: string; readonly flow: Flow } | undefined {
  if (status.link === "down") return { text: status.syncedAt === undefined ? "" : updatedAt(status.syncedAt, now), flow: "off" };
  // The word beside the city's mark already says how many records are on their way; the line only moves.
  if (status.first) return { text: tShell("同步中"), flow: "both" };
  // Held (the person's identity is not in the directory): nothing is on its way.
  if ((status.pending ?? 0) > 0 && waited && status.held === undefined) return { text: "", flow: "send" };
  return undefined;
}

/**
 * The cities the sheet lists to switch to (cities.ts), as V0.2's switcher did: this one with how the person
 * stands in it, the other cities' sites this device knows, and a way to find another by its name or its address.
 */
/** Another city this device keeps (ctx.places, zumind 0157), as the sheet lists it. */
export interface OtherCity {
  readonly did: string;
  readonly name: string;
  /** How the person stands there (协调者, 居民, 待准入, 参观…), when known. */
  readonly role?: string;
  /** Something new there since the person last looked. */
  readonly fresh?: boolean;
  /** The person lives there or waits to: it leaves the list only when they leave the city. */
  readonly member?: boolean;
}

export interface CityPlaces {
  /** This city's DID. */
  here(): string;
  /** How the person stands in this city (协调者, 策展人, 居民, 待准入, 参观); undefined with no identity on this device. */
  role(): string | undefined;
  /** The person is here as a visitor and may ask to join. */
  visiting(): boolean;
  /** The person has asked to join and a coordinator has not admitted them yet. */
  waiting(): boolean;
  /** The other cities this device keeps, in the order of the city list. */
  known(): readonly OtherCity[];
  /** Something new in a city the person is not looking at. */
  fresh(): boolean;
  sigil(did: string, size: number): Node;
  /** Shows a city on this page. */
  go(did: string): void;
  /** Goes to the city at a typed address; resolves to false when the address is no city's site. */
  add(address: string): Promise<boolean>;
  /** The cities the city index finds for a name, best first; undefined when the index cannot be reached. */
  search(q: string): Promise<readonly FoundCity[] | undefined>;
  /** Goes to a city the index found. */
  pick(found: FoundCity): void;
  forget(did: string): void;
  /** Asks to join this city: signs the join. Resolves once it is signed; fails with what to say when it cannot be. */
  apply(): Promise<void>;
}

export interface CityStatus {
  /** The word beside the city's mark, kept current for as long as it is on the page; hidden when there is none. */
  word(): HTMLElement;
  /** The line under a page's bar, kept current; hidden when there is nothing to say. */
  line(): HTMLElement;
  /** Opens the city's sheet. */
  open(): void;
  /** Draws the sheet again when it is open: how the person stands in the city has changed. */
  refresh(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Starts the status for the life of the page. `name`, `sigil` and `about` (what the city's card says it is; empty
 * when it says nothing) are the city's as the shell shows them now.
 * The page's root says how the link stands (`data-link` on <html>), for what only needs a style: a button marked
 * `net` is one that needs the city's answer, and while the city cannot be reached it is not pressed.
 */
export function mountCityStatus(
  ctx: Context,
  city: { name(): string; sigil(size: number): Node; about?(): string },
  places?: CityPlaces,
  /** Puts the city's sheet on the page; by default at the end of the body. */
  place: (sheet: HTMLDialogElement) => void = (sheet) => document.body.append(sheet),
): CityStatus {
  const sync = ctx.get("sync");
  const read = (): SyncStatus =>
    sync?.status() ?? {
      link: "up",
      live: false,
      syncing: false,
      syncedAt: undefined,
      first: undefined,
      pending: 0,
      held: undefined,
      refused: [],
      cut: [],
    };

  const words = new Set<HTMLElement>();
  const lines = new Set<HTMLElement>();
  /** Nodes that have been on the page: one of them that is off the page again belongs to a page that was left. */
  const shown = new WeakSet<HTMLElement>();
  /** What each line under a bar says now, so a status that changes nothing for it leaves it alone. */
  const drawn = new Map<HTMLElement, string>();
  const left = (set: Set<HTMLElement>, node: HTMLElement): boolean => {
    if (node.isConnected) shown.add(node);
    else if (shown.has(node)) {
      set.delete(node);
      drawn.delete(node);
    }
    return !node.isConnected && shown.has(node);
  };
  const sheet = el("dialog", "city-sheet");
  place(sheet);
  // A press outside the sheet's own box closes it, as the key Escape does.
  sheet.addEventListener("click", (event) => {
    if (event.target === sheet) sheet.close();
  });

  let pendingSince: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** A first read was under way when the status was last drawn; until when its end shows green. */
  let wasFirst = false;
  let doneUntil = 0;
  let doneTimer: ReturnType<typeof setTimeout> | undefined;

  /** The sheet's field keeps what was typed while the sheet is redrawn (the status changes under it), and so do the answers. */
  let typed = "";
  /** What the last 前往 found wrong: an address that is no city's site, or a name no city has. */
  let wrong: "address" | "name" | undefined;
  /** The city index's answers to `foundFor`; undefined while there are none (nothing typed, none found, no index in reach). */
  let found: readonly FoundCity[] | undefined;
  let foundFor = "";
  /** Counts the questions to the index and the changes to the field: an answer asked before either is stale, and dropped. */
  let asked = 0;
  let typing: ReturnType<typeof setTimeout> | undefined;
  /** The parts of the sheet as it is drawn now, which an answer that comes later updates. */
  let foundList: HTMLUListElement | undefined;
  let sayNow: HTMLElement | undefined;
  /** A join asked for from the sheet is being signed; what the last one that could not be signed said. */
  let joining = false;
  let joinFailed: string | undefined;
  /** The city's name with what it says it is under it, wrapping, when it says something. */
  const nameOf = (): HTMLElement => {
    const name = el("span", "grow", city.name());
    const about = city.about?.() ?? "";
    if (about !== "") name.append(el("span", "city-about", about));
    return name;
  };

  const wrongWord = (kind: "address" | "name" | undefined): string =>
    kind === "name" ? tPassport("未找到此城") : tShell("这个网址不是一座城");
  const showWrong = (kind: "address" | "name" | undefined): void => {
    wrong = kind;
    if (!sayNow) return;
    sayNow.textContent = wrongWord(kind);
    sayNow.hidden = kind === undefined;
  };
  /** The answers under the field, as rows like the known cities'; this city is marked as the current one. */
  const drawFound = (): void => {
    if (!places || !foundList) return;
    foundList.replaceChildren();
    foundList.hidden = !found?.length;
    for (const one of found ?? []) {
      const li = el("li", "");
      const row = one.did === places.here() ? el("div", "city-pick on") : el("button", "city-pick");
      row.append(places.sigil(one.did, 32), el("span", "grow", one.name), el("span", "city-site", new URL(one.origin).host));
      if (row instanceof HTMLButtonElement) {
        row.type = "button";
        row.onclick = () => places.pick(one);
      } else {
        row.setAttribute("aria-current", "true");
        row.append(el("span", "city-check", "✓"));
      }
      li.append(row);
      foundList.append(li);
    }
  };
  /** Asks the city index for the cities a name finds. */
  const ask = async (q: string): Promise<void> => {
    if (!places) return;
    const n = ++asked;
    const answers = await places.search(q).catch(() => undefined);
    if (n !== asked) return;
    found = answers?.length ? answers : undefined;
    foundFor = q;
    drawFound();
  };

  const citiesPart = (): HTMLElement | undefined => {
    if (!places) return undefined;
    const part = el("div", "city-sheet-cities");
    const list = el("ul", "city-list");
    // This city first, as V0.2 listed the current one: how the person stands in it, and the mark of the current one.
    const here = el("li", "");
    const hereRow = el("div", "city-pick on");
    hereRow.setAttribute("aria-current", "true");
    const role = places.role();
    hereRow.append(city.sigil(32), nameOf(), ...(role ? [el("span", "chip", role)] : []), el("span", "city-check", "✓"));
    here.append(hereRow);
    list.append(here);
    // The other cities kept here, as V0.2 listed them: how the person stands in each, a dot where something is new.
    // Only a city the person merely visited leaves the list with ×; one they live in or wait for stays until they leave it.
    for (const other of places.known()) {
      const li = el("li", "");
      const pick = el("button", "city-pick");
      pick.type = "button";
      const name = el("span", "grow", other.name);
      if (other.fresh) name.append(el("i", "city-fresh"));
      pick.append(places.sigil(other.did, 32), name, ...(other.role ? [el("span", "chip", other.role)] : []));
      pick.onclick = () => places.go(other.did);
      li.append(pick);
      if (!other.member) {
        const drop = el("button", "link city-drop", "×");
        drop.type = "button";
        drop.setAttribute("aria-label", tOs("从列表中移除 {name}", { name: other.name }));
        drop.onclick = () => {
          places.forget(other.did);
          li.remove();
        };
        li.append(drop);
      }
      list.append(li);
    }
    // Another city, by its name (the city index finds it as it is typed) or by its site's address.
    const add = el("form", "city-add");
    const field = el("input", "");
    field.type = "search";
    field.enterKeyHint = "go";
    field.autocomplete = "off";
    field.spellcheck = false;
    field.value = typed;
    field.placeholder = tShell("城的名字或网址");
    field.setAttribute("aria-label", tShell("城的名字或网址"));
    field.oninput = () => {
      typed = field.value;
      showWrong(undefined);
      clearTimeout(typing);
      // An answer still on its way is to what was typed before.
      asked++;
      const q = typed.trim();
      if (q === "") {
        // Nothing to find: no list.
        found = undefined;
        foundFor = "";
        drawFound();
        return;
      }
      typing = setTimeout(() => void ask(q), 250);
    };
    const goTo = el("button", "btn", tShell("前往"));
    goTo.type = "submit";
    const say = el("p", "city-add-wrong", wrongWord(wrong));
    say.hidden = wrong === undefined;
    sayNow = say;
    add.onsubmit = (event) => {
      event.preventDefault();
      // What was typed stays in the field when the sheet is drawn again (some keyboards send no input events).
      typed = field.value;
      const text = typed.trim();
      if (text === "") return;
      clearTimeout(typing);
      goTo.disabled = true;
      if (originOf(text) !== undefined) {
        void places.add(field.value).then((ok) => {
          goTo.disabled = false;
          if (!ok) showWrong("address");
        });
        return;
      }
      // A name: the first city found for it that is not this one, asked now if the answers are not for it yet.
      void (foundFor === text ? Promise.resolve() : ask(text)).then(() => {
        goTo.disabled = false;
        // The field changed while the index was asked: the answers are to what is typed now.
        if (foundFor !== text) return;
        const other = found?.find((x) => x.did !== places.here());
        if (other) places.pick(other);
        // Only this city is found: the person is in it already.
        else if (!found?.length) showWrong("name");
      });
    };
    add.append(field, goTo);
    const answers = el("ul", "city-list city-found");
    foundList = answers;
    drawFound();
    part.append(list, add, say, answers);
    return part;
  };

  const drawSheet = (status: SyncStatus): void => {
    const now = Date.now();
    sheet.setAttribute("aria-label", places ? tOs("切换城") : tShell("本城"));
    const head = el("div", "city-sheet-head");
    const about = city.about?.() ?? "";
    if (places) head.append(el("h2", "", tOs("城")));
    else {
      const mark = el("i", "city-sheet-mark");
      mark.append(city.sigil(44));
      head.append(mark, el("h2", "", city.name()));
    }
    // With no list of cities, what the city says it is goes under the heading that names it.
    const aboutLine = !places && about !== "" ? el("p", "city-sheet-about", about) : undefined;
    // Nothing about the link while it is as it should be.
    const said = noteOf(status, now);
    const asks = status.link !== "down" && status.held === "unregistered";
    const note = said === undefined ? undefined : el("p", asks ? "city-sheet-note held" : "city-sheet-note", said);

    const ok = el("button", "city-sheet-ok", tKernel("确定"));

    ok.type = "button";
    ok.onclick = () => sheet.close();
    // A visitor's one main action here is asking to join (V0.2's 申请加入), and one press signs it; then 确定 is the
    // plain one. Once asked, the sheet says the join waits for a coordinator, in place of the button.
    const waiting = places?.waiting() ?? false;
    const join = !waiting && places?.visiting() ? el("button", "city-sheet-ok net", tOs("申请加入")) : undefined;
    if (join && places) {
      join.type = "button";
      join.disabled = joining;
      join.onclick = () => {
        joining = true;
        joinFailed = undefined;
        join.disabled = true;
        const done = (failed: string | undefined): void => {
          joining = false;
          joinFailed = failed;
          if (sheet.open) drawSheet(read());
        };
        places.apply().then(
          () => done(undefined),
          (err: unknown) => done(err instanceof Error ? err.message : String(err)),
        );
      };
      ok.className = "city-sheet-ok plain";
    }
    const wait = waiting ? el("p", "city-sheet-note", tPolPassport("申请已发送，等待协调者准入")) : undefined;
    const failed = join && joinFailed !== undefined ? el("p", "city-sheet-note bad", joinFailed) : undefined;
    const cities = citiesPart();
    sheet.replaceChildren(
      el("span", "city-sheet-grip"),
      head,
      ...(aboutLine ? [aboutLine] : []),
      ...(note ? [note] : []),
      ...(cities ? [cities] : []),
      ...(wait ? [wait] : []),
      ...(join ? [join] : []),
      ...(failed ? [failed] : []),
      ok,
    );
  };

  const draw = (): void => {
    const status = read();
    const now = Date.now();
    // Every write below is made only when it changes something: sync/status comes many times a second while the
    // city is live, and a write of the same value still makes the browser restyle the page, which keeps hiding and
    // showing the tooltip of whatever the pointer rests on (the workshop's picture in the bar flickered so).
    if (document.documentElement.dataset.link !== status.link) document.documentElement.dataset.link = status.link;
    // Held: what the person wrote is not on its way, and the mark on each record says so (city.css).
    const held = status.held ?? "";
    if ((document.documentElement.dataset.held ?? "") !== held) {
      if (held === "") delete document.documentElement.dataset.held;
      else document.documentElement.dataset.held = held;
    }
    // Records on their way are worth a word only when they take a moment.
    // Registering again is worth a word on the same terms.
    const busy = status.pending > 0 || status.held === "registering";
    if (!busy) pendingSince = undefined;
    else pendingSince ??= now;
    const waited = status.link === "down" || (pendingSince !== undefined && now - pendingSince >= 1500);
    if (busy && !waited && again === undefined) {
      again = setTimeout(() => {
        again = undefined;
        draw();
      }, 1600);
    }
    // With nothing to say of this city, a dot says that another city has something new (zumind 0157).
    const word = wordOf(status, waited) ?? (places?.fresh() ? { text: "", tone: "dot" } : undefined);
    for (const node of words) {
      if (left(words, node)) continue;
      const hidden = word === undefined;
      const text = word?.text ?? "";
      const className = `city-word ${word?.tone ?? ""}`.trim();
      if (node.hidden !== hidden) node.hidden = hidden;
      if (node.textContent !== text) node.textContent = text;
      if (node.className !== className) node.className = className;
      if (word?.tone === "dot") node.setAttribute("aria-label", tOs("有新消息"));
      else node.removeAttribute("aria-label");
    }
    // A first read that has just ended shows green for a moment, then the line goes (nothing to say).
    if (status.first) wasFirst = true;
    else if (wasFirst && status.link !== "down") {
      wasFirst = false;
      doneUntil = now + 1200;
      clearTimeout(doneTimer);
      doneTimer = setTimeout(draw, 1250);
    }
    const line = lineOf(status, now, waited) ?? (now < doneUntil ? { text: "", flow: "done" as const } : undefined);
    for (const node of lines) {
      if (left(lines, node)) continue;
      const said = line ? `${line.text}\n${line.flow}` : "";
      if (drawn.get(node) === said) continue;
      drawn.set(node, said);
      node.hidden = line === undefined;
      node.replaceChildren();
      if (!line) continue;
      if (line.text !== "") node.append(el("span", "", line.text));
      node.append(el("i", `city-line-bar ${line.flow}`));
    }
    if (sheet.open) drawSheet(status);
  };

  ctx.on("sync/status", draw);
  ctx.on("link/state", draw);
  ctx.on("places/changed", draw);
  // A button that needs the city's answer is not pressed while the city cannot be reached. And while the directory
  // does not have the person's identity and only they can put it back (ctx.registration), a press on such a button,
  // or on the words that say so (beside the city's name, in the city's sheet), asks them for the recovery key instead.
  const guard = (event: MouseEvent): void => {
    const target = event.target as Element | null;
    const root = document.documentElement.dataset;
    if (root.link !== "down" && root.held === "unregistered") {
      if (!target?.closest?.(".net, .city-word.bad, .city-sheet-note.held")) return;
      event.preventDefault();
      event.stopPropagation();
      // The city's sheet is in the top layer; what asks for the key is not.
      if (sheet.open) sheet.close();
      ctx.get("registration")?.need();
      return;
    }
    if (root.link !== "down") return;
    if (!target?.closest?.(".net")) return;
    event.preventDefault();
    event.stopPropagation();
  };
  ctx.effect(() => {
    document.addEventListener("click", guard, true);
    return () => document.removeEventListener("click", guard, true);
  }, "ui-city.net");
  draw();

  return {
    word() {
      const node = el("span", "city-word");
      node.hidden = true;
      node.setAttribute("aria-live", "polite");
      words.add(node);
      draw();
      return node;
    },
    line() {
      const node = el("p", "city-line");
      node.hidden = true;
      lines.add(node);
      draw();
      return node;
    },
    open() {
      drawSheet(read());
      if (!sheet.open) sheet.showModal();
    },
    refresh() {
      if (sheet.open) drawSheet(read());
    },
  };
}
