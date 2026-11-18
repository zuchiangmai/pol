// The one place the page says how it stands with the city's host: a small
// pill at the foot of the page, and a sheet behind it.
//
// The page works from what the device holds, so most of the time there is
// nothing to say and the pill is not there. It appears for four things, each
// in the person's words: there is no network (and the page goes on working);
// records are on their way; the host would not keep something; the network is
// back and everything is in line. It never stands in the way of the page.

import { type SyncStatus, sentenceOf } from "@pol/device";
import type { Context } from "cordis";

type Tone = "quiet" | "busy" | "warn" | "good";

interface Pill {
  readonly tone: Tone;
  readonly text: string;
}

const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Whether the browser itself says there is no network, as against a network on which the city does not answer. */
const noNetwork = (): boolean => navigator.onLine === false;

/** What the pill says for a status; undefined when there is nothing a person needs to know. */
export function pillOf(status: SyncStatus, justBack: boolean, offline = noNetwork()): Pill | undefined {
  if (status.refused.length > 0) return { tone: "warn", text: `${status.refused.length} 条没有送到，点开看看` };
  if (status.link === "down") {
    const why = offline ? "没有联网" : "连不上本城";
    return status.pending > 0
      ? { tone: "quiet", text: `${why} · ${status.pending} 条等连上后送出` }
      : { tone: "quiet", text: `${why} · 可以照常使用` };
  }
  if (status.pending > 0) return { tone: "busy", text: `正在送出 ${status.pending} 条` };
  if (justBack) return { tone: "good", text: "已经和本城对齐" };
  return undefined;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Puts the pill and its sheet on the page, for as long as the page lives. */
export function mountStatus(ctx: Context): void {
  const sync = ctx.get("sync");
  if (!sync) return;

  const pill = el("button", "sync-pill");
  pill.type = "button";
  pill.hidden = true;
  pill.setAttribute("aria-live", "polite");
  const sheet = el("div", "sync-sheet");
  sheet.hidden = true;
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-label", "和本城的同步");
  document.body.append(pill, sheet);

  let backUntil = 0;
  let wasDown = sync.status().link === "down";
  let pendingSince: number | undefined;

  const drawSheet = (status: SyncStatus): void => {
    const head = el("div", "sync-head");
    const title = el(
      "strong",
      "",
      status.link === "down"
        ? noNetwork()
          ? "现在没有联网"
          : "现在连不上本城"
        : status.link === "retrying"
          ? "正在连本城…"
          : "已经连上本城",
    );
    const close = el("button", "sync-close", "关上");
    close.type = "button";
    close.onclick = () => {
      sheet.hidden = true;
    };
    head.append(title, close);

    const lines = el("div", "sync-lines");
    lines.append(
      el(
        "p",
        "",
        status.link === "down"
          ? "页面用的是这台设备上存着的内容，可以照常看、照常写。写下的东西先存在这里，连上以后自己送到本城。"
          : "页面先读这台设备上存着的内容，再在后面和本城对齐。",
      ),
    );
    if (status.syncedAt !== undefined) lines.append(el("p", "sync-muted", `上次对齐：${day.format(new Date(status.syncedAt))}`));
    if (status.pending > 0) {
      lines.append(
        el("p", "", `${status.pending} 条写在这台设备上，还没有送到本城。${status.link === "down" ? "连上后自己送出。" : "正在送。"}`),
      );
    }

    const list = el("ul", "sync-refused");
    for (const r of status.refused) {
      const item = el("li", "");
      const what = el("div", "");
      what.append(el("span", "sync-type", r.type), document.createTextNode(` · ${clock.format(new Date(r.at))}`));
      const why = el("div", "sync-why", sentenceOf(r.word));
      const acts = el("div", "sync-acts");
      const again = el("button", "btn", "再送一次");
      again.type = "button";
      again.onclick = () => void sync.retry(r.cid);
      const drop = el("button", "btn", "丢掉");
      drop.type = "button";
      drop.onclick = () => void sync.forget(r.cid);
      acts.append(again, drop);
      item.append(what, why, acts);
      list.append(item);
    }
    const foot = el("div", "sync-acts");
    const now = el("button", "btn", "现在对齐一次");
    now.type = "button";
    now.disabled = status.link === "down";
    now.onclick = () => void sync.now();
    foot.append(now);

    sheet.replaceChildren(head, lines, ...(status.refused.length > 0 ? [el("h3", "", "本城没有收下的"), list] : []), foot);
  };

  const draw = (): void => {
    const status = sync.status();
    const now = Date.now();
    if (status.link === "down") wasDown = true;
    else if (wasDown && status.link === "up" && status.pending === 0 && !status.syncing) {
      wasDown = false;
      backUntil = now + 2500;
      setTimeout(draw, 2600);
    }
    // Records on their way are worth a word only when they take a moment; most are gone before anyone could read it.
    if (status.pending === 0) pendingSince = undefined;
    else pendingSince ??= now;
    const waited = pendingSince !== undefined && now - pendingSince >= 1500;
    if (status.pending > 0 && status.link !== "down" && !waited) setTimeout(draw, 1600);
    const quiet: SyncStatus = status.link !== "down" && !waited ? { ...status, pending: 0 } : status;
    const said = pillOf(quiet, now < backUntil);
    pill.hidden = said === undefined;
    // While the pill shows, the page keeps room under its last line, so nothing stays behind the pill.
    document.body.classList.toggle("has-sync-pill", said !== undefined);
    if (said) {
      pill.dataset.tone = said.tone;
      pill.textContent = said.text;
    }
    if (!sheet.hidden) drawSheet(status);
  };

  pill.onclick = () => {
    sheet.hidden = !sheet.hidden;
    if (!sheet.hidden) drawSheet(sync.status());
  };
  ctx.on("sync/status", draw);
  ctx.on("link/state", draw);
  draw();
}
