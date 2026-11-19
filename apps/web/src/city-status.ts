// How the page stands with the city's host, said in one place: beside the
// city's mark.
//
// The page works from what the device holds, so most of the time there is
// nothing to say and nothing is shown. Two things get a word beside the
// mark: there is no way to the city (「离线」; the page goes on working), and
// records are on their way (「送出 2」). Pressing the mark opens the city's
// sheet: whether the city answers, when the device and the city last agreed,
// and how much waits here. Under a page's bar, one line says how old what the
// page shows is while the city cannot be reached, or how far a first read is.
// What one record waits for is said on that record, in the page that lists it.

import type { SyncStatus } from "@pol/device";
import { domain, fmt } from "@pol/ui/words";
import type { Context } from "cordis";

const tShell = domain("pol-shell");
const tPassport = domain("passport");
const tKernel = domain("kernel");

export interface CityWord {
  readonly text: string;
  readonly tone: "quiet" | "busy";
}

/**
 * The word beside the city's mark; undefined when there is nothing a person needs to know.
 * `waited`: the records on their way have been so for a moment (most are gone before anyone could read a word).
 */
export function wordOf(status: Pick<SyncStatus, "link" | "pending">, waited: boolean): CityWord | undefined {
  if (status.link === "down") return { text: tPassport("离线"), tone: "quiet" };
  if (status.pending > 0 && waited) return { text: tShell("送出 {n, number}", { n: status.pending }), tone: "busy" };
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
  return fmt.dateTime(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** When the device and the city last agreed, for the sheet. */
export function agreedOf(syncedAt: number | undefined, now: number): string {
  if (syncedAt === undefined) return tShell("还没有");
  return now - syncedAt < 60_000 ? tShell("刚刚") : clockOf(syncedAt, now);
}

/** The line under a page's bar; undefined when the page is as new as the city and nothing is being read for the first time. */
export function lineOf(
  status: Pick<SyncStatus, "link" | "syncedAt" | "first">,
  now: number,
): { readonly text: string; readonly share?: number } | undefined {
  if (status.first)
    return {
      text: tShell("正在取 · {done, number} / {of, number}", { done: status.first.done, of: status.first.of }),
      share: status.first.done / Math.max(1, status.first.of),
    };
  if (status.link === "down" && status.syncedAt !== undefined)
    return { text: tShell("截至 {time}", { time: clockOf(status.syncedAt, now) }) };
  return undefined;
}

export interface CityStatus {
  /** The word beside the city's mark, kept current for as long as it is on the page; hidden when there is none. */
  word(): HTMLElement;
  /** The line under a page's bar, kept current; hidden when there is nothing to say. */
  line(): HTMLElement;
  /** Opens the city's sheet. */
  open(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Starts the status for the life of the page. `name` and `sigil` are the city's as the shell shows them now.
 * The page's root says how the link stands (`data-link` on <html>), for what only needs a style: a button marked
 * `net` is one that needs the city's answer, and while the city cannot be reached it is not pressed.
 */
export function mountCityStatus(ctx: Context, city: { name(): string; sigil(size: number): Node }): CityStatus {
  const sync = ctx.get("sync");
  const read = (): SyncStatus =>
    sync?.status() ?? { link: "up", live: false, syncing: false, syncedAt: undefined, first: undefined, pending: 0, refused: [], cut: [] };

  const words = new Set<HTMLElement>();
  const lines = new Set<HTMLElement>();
  /** Nodes that have been on the page: one of them that is off the page again belongs to a page that was left. */
  const shown = new WeakSet<HTMLElement>();
  const left = (set: Set<HTMLElement>, node: HTMLElement): boolean => {
    if (node.isConnected) shown.add(node);
    else if (shown.has(node)) set.delete(node);
    return !node.isConnected && shown.has(node);
  };
  const sheet = el("dialog", "city-sheet");
  document.body.append(sheet);
  // A press outside the sheet's own box closes it, as the key Escape does.
  sheet.addEventListener("click", (event) => {
    if (event.target === sheet) sheet.close();
  });

  let pendingSince: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;

  const drawSheet = (status: SyncStatus): void => {
    const now = Date.now();
    sheet.setAttribute("aria-label", tShell("本城"));
    const head = el("div", "city-sheet-head");
    const mark = el("i", "city-sheet-mark");
    mark.append(city.sigil(44));
    const link = el("span", `city-word ${status.link === "up" ? "busy" : "quiet"}`);
    link.textContent = status.link === "up" ? tShell("连上了") : status.link === "retrying" ? tShell("正在连") : tShell("连不上");
    head.append(mark, el("h2", "", city.name()), link);

    const rows = el("dl", "city-sheet-rows");
    const row = (name: string, value: string): void => {
      const line = el("div", "");
      line.append(el("dt", "", name), el("dd", "", value));
      rows.append(line);
    };
    row(tShell("这台设备"), status.first ? tShell("正在取") : tShell("全部都在"));
    row(tShell("上次对齐"), agreedOf(status.syncedAt, now));
    row(tShell("待送出"), tShell("{n, number} 条", { n: status.pending }));

    const ok = el("button", "city-sheet-ok", tKernel("确定"));

    ok.type = "button";
    ok.onclick = () => sheet.close();
    sheet.replaceChildren(el("span", "city-sheet-grip"), head, rows, ok);
  };

  const draw = (): void => {
    const status = read();
    const now = Date.now();
    document.documentElement.dataset.link = status.link;
    // Records on their way are worth a word only when they take a moment.
    if (status.pending === 0) pendingSince = undefined;
    else pendingSince ??= now;
    const waited = status.link === "down" || (pendingSince !== undefined && now - pendingSince >= 1500);
    if (status.pending > 0 && !waited && again === undefined) {
      again = setTimeout(() => {
        again = undefined;
        draw();
      }, 1600);
    }
    const word = wordOf(status, waited);
    for (const node of words) {
      if (left(words, node)) continue;
      node.hidden = word === undefined;
      node.textContent = word?.text ?? "";
      node.className = `city-word ${word?.tone ?? ""}`.trim();
    }
    const line = lineOf(status, now);
    for (const node of lines) {
      if (left(lines, node)) continue;
      node.hidden = line === undefined;
      node.replaceChildren();
      if (!line) continue;
      node.append(el("span", "", line.text));
      if (line.share !== undefined) {
        const bar = el("i", "city-line-bar");
        bar.style.setProperty("--p", String(line.share));
        node.append(bar);
      }
    }
    if (sheet.open) drawSheet(status);
  };

  ctx.on("sync/status", draw);
  ctx.on("link/state", draw);
  // A button that needs the city's answer is not pressed while the city cannot be reached.
  document.addEventListener(
    "click",
    (event) => {
      if (document.documentElement.dataset.link !== "down") return;
      if (!(event.target as Element | null)?.closest?.(".net")) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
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
  };
}
