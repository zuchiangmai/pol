/* 助手：雅典替人写诉状的书记（logographos）。居民在一个对话框里说要办的事，助手查本城的数据、在对话里摆出卡片，
   能当场办的点一下就办。设计稿见第 4 版原型（说一句，点一下）。
   - 谁来答：页面所在的服务器替人问大模型（server/aide.py 的 /ai/aide，用这座城自己配的 DeepSeek 钥匙，只给本城居民用）。
     每一轮签一条不进记录的 aide/ask（os.detach），签的是这一轮请求的指纹。
   - 模型能做的只有「调工具」：工具在这里登记（给模型的说明用英文写），查活动、查待办都在这台设备上跑；
     显示卡片的工具把卡片画进对话，模型说不出卡片以外的按钮。
   - 办事经能力（kernel/acts-core.js）：报名、新建活动、下一环节由活动应用登记，助手按名字调（os.act），自己不签这些记录。
     只关乎本人、能撤的（报名）当场办，提示条里能撤销；别人看得到的（新建活动）内核在应用画不到的那一层摆一张卡，本人点了才算；
     证词、治理只给去处。卡片上本人点过的写进下一句的开头（Actions on cards），模型才知道。
   - 只给自己的直接办：提醒只存在这台设备的草稿区（scratch），到点了提示一句。
   - 证词（签收、确认认识）、治理（准入、审核、密钥）只带路：卡片上是浅色带 ↗ 的按钮，打开那个应用由本人办。
   - 对话只在这一次打开里留着（换了城就重来），不写进记录。

   pol: V0.2's src/apps/aide/index.js on the page's side, kept as it was; V0.2 drew it with os.view, here mountAide
   draws it into the element the view (view.jsx) gives it and returns what takes it down. What V0.2 asked of os is
   asked of the app's api (@pol/app-kit/views/aide, market/aide/src/assist.ts):
   - the city's events come folded from the app (api.events), not from os.query; there is no relay to subscribe to;
   - the reminders are kept by the app on this device (api.reminders, api.setReminders), not in os.scratch;
   - the conversation is kept by the app on this device, one per city (api.thread, api.keepThread): it is there again
     the next time the page opens, under a new day's line;
   - the model is asked through api.ask (V0.2: os.detach and a POST to /ai/aide; pol: the city's AI service, with V0.2's
     rules added by the app), whether the city runs it through api.policy (V0.2: the ai service's policy; off: 本城尚未启用助手),
     and other apps' abilities through api.abilities and api.act (V0.2: os.abilities, os.act), which pol does not give apps
     yet: they throw, and the page says what V0.2 said when they failed (助手出错，请稍后重试, the error as a toast);
   - the 待办 count goes on the app's desktop tile too (os.waiting);
   - reminders come due only while the page is drawn: pol runs no timers for an app that is not on the page. */
import { esc } from "../../v02/lib/ui.js";
import { home } from "../../v02/lib/frame.js";
import { art } from "../../v02/lib/art.js";
import { over, phase, endOf, wall, wallFmt, weekday, clock, dayLabel, hueOf, isHost } from "./lib/ev.js";
import { keyGate } from "../../v02/lib/city-off.js";
import { BUILTIN } from "./lib/apps.js";
import { domain, namedIn, locale } from "../../v02/lib/i18n.js";

const t = domain("aide");
const DAY = 864e5, HOUR = 36e5, HIST = 40, ROUNDS = 6;

const GL = {
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  go: '<path d="M8 16L16 8M9.5 8H16v6.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  lock: '<rect x="5" y="11" width="14" height="9.5" rx="2.2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
};
const g = (n) => `<svg class="aide-gl" viewBox="0 0 24 24" aria-hidden="true">${GL[n]}</svg>`;
const manifestOf = (id) => BUILTIN.find((b) => b.manifest.id === id)?.manifest;
const tile = (id, cls = "") => { const m = manifestOf(id); return m ? `<span class="aide-ic${cls ? " " + cls : ""}" style="--c:${m.c}">${art(m.art)}</span>` : ""; };
const btnGo = (label, path) => `<button type="button" class="btn aide-go" data-a="go" data-path="${esc(path)}">${esc(label)}${g("go")}</button>`;
const mark = (text, kind = "ok", icon = "check") => `<span class="aide-mark ${kind}">${icon ? g(icon) : ""}${esc(text)}</span>`;

/* 模型回的字：去掉 markdown，几条的排成列表 */
const fmtText = (s) => {
  const out = [];
  let ol = null;
  for (const line of String(s).replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").trim().split(/\n+/)) {
    const m = line.match(/^\s*(?:\d+[.、)]|[-•·])\s*(.+)$/);
    if (m) { (ol = ol || []).push(`<li>${esc(m[1])}</li>`); continue; }
    if (ol) { out.push(`<ol>${ol.join("")}</ol>`); ol = null; }
    out.push(`<p>${esc(line)}</p>`);
  }
  if (ol) out.push(`<ol>${ol.join("")}</ol>`);
  return out.join("");
};

/* pol: draws the aide into `el`; what it returns takes it down */
export function mountAide(el, os, api) {
  const me = os.me().id;
  let cityId = "", on = null, runs = false, root = null, restored = "";
  let reminders = [...api.reminders()];

  /* 对话：画在屏幕上的（msgs），交给模型的（hist），本人在卡片上点过的（acts），办着时又说的（queue） */
  let K = 0;
  const S = { msgs: [], sugs: [], sheet: false, busy: false, day: "" };
  let hist = [], acts = [], queue = [], ctrl = null, wk = "", undoFn = null, toastT = 0, firstCard = "";
  const msg = (kind, data = {}) => ({ k: "m" + ++K, v: 0, kind, ...data });

  /* 本城的活动（lib/ev.js 从记录算）：一次画面里会问好几遍，半秒内用同一份；有新的活动记录就作废 */
  let worldMap = null, worldAt = 0;
  /* pol: the app hands the events folded; the sets V0.2's code asks are made here. pol has no self check-in (ev/here) */
  const eventsOf = () => new Map(api.events().map((e) => [e.id, { ...e, going: new Set(e.going), here: new Map(), seen: new Set(e.seen) }]));
  const world = () => { const n = Date.now(); if (!worldMap || n - worldAt > 500) { worldMap = eventsOf(); worldAt = n; } return worldMap; };
  const fresh = () => { worldMap = null; };
  const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } };
  const w = (ts) => wall(ts, tz());
  const whenOf = (ts) => dayLabel(w(ts)) + " " + clock(w(ts));
  /* pol: a day's heading says its day against today as it is drawn (今天, 昨天, or the date): a kept conversation spans
     days, so the words are not fixed when the day opens. One kept before carries its words, 今天 · <date>: the date */
  const dayHead = (m) => {
    if (typeof m.at !== "number") { const i = (m.text || "").indexOf(" · "); return i < 0 ? m.text || "" : m.text.slice(i + 3); }
    const d = w(m.at), today = w(Date.now()), label = dayLabel(d);
    const gap = Math.round((Date.UTC(today.y, today.mo - 1, today.d) - Date.UTC(d.y, d.mo - 1, d.d)) / DAY);
    return gap === 0 ? t("今天") + " · " + label : gap === 1 ? t("昨天") + " · " + label : label;
  };
  const status = (e) => (e.state === "cancelled" ? "cancelled" : over(e) ? "ended" : phase(e) === "live" ? "live" : e.going.has(me) ? "joined" : "open");

  /* 待办：各应用交来、要本人处理的事。提醒、今明两天报了名的活动、主办的活动待签收、协调者的入城申请、能审的人待审核的活动 */
  function todo() {
    const c = os.city.now(), now = Date.now(), rows = [];
    for (const r of reminders) if (r.at - now < DAY) rows.push({ id: "r" + r.id, app: "clock", title: r.text, meta: whenOf(r.at), act: { do: t("完成"), a: "done", arg: r.id }, due: r.at });
    const all = world();
    for (const e of all.values()) {
      if (e.going.has(me) && e.state !== "cancelled" && !over(e) && e.start - now < 1.5 * DAY) {
        rows.push({ id: "e" + e.id, app: "events", title: e.title || t("未命名"), meta: whenOf(e.start) + (e.place ? " · " + e.place : ""), act: { mark: t("已报名") }, path: "events/" + e.id, due: e.start });
      }
      if (isHost(e, me) && over(e) && now - endOf(e) < 7 * DAY) {
        const n = [...e.here.keys()].filter((who) => !e.seen.has(who)).length;
        if (n) rows.push({ id: "s" + e.id, app: "events", title: e.title || t("未命名"), meta: t("{n} 人待签收", { n }), act: { go: t("签收"), path: "events/" + e.id }, due: now });
      }
    }
    if (c?.member && os.city.can("manage", me, c.id) && c.pending > 0) rows.push({ id: "gate", app: "embassy", title: t("入城申请"), meta: t("{n} 份待准入", { n: c.pending }), act: { go: t("准入"), path: "embassy/" + c.id + "/gate" }, due: now });
    if (c?.member && os.city.can("review", me, c.id)) {
      const n = [...all.values()].filter((e) => e.polis === c.id && e.review === "wait" && !over(e)).length;
      if (n) rows.push({ id: "review", app: "curate", title: t("{n} 场活动待审核", { n }), meta: c.name, act: { go: t("审核"), path: "curate/" + c.id }, due: now });
    }
    return rows.sort((a, b) => a.due - b.due);
  }
  const pendingCount = () => todo().filter((r) => !r.act.mark).length;

  /* ---------- 给模型的工具 ---------- */
  const fn = (name, description, properties = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
  const RANGES = ["today", "tomorrow", "this_week", "weekend", "next_7_days", "next_30_days", "past_7_days"];
  const APPS = ["events", "passport", "embassy", "curate", "archive", "garden", "friends", "tape", "live", "echo", "hall", "sleep", "kiln", "local"];
  function range(name) {
    const now = new Date(), d = new Date(now);
    d.setHours(0, 0, 0, 0);
    const d0 = d.getTime(), wd = now.getDay(), t0 = now.getTime();
    if (name === "today") return [d0, d0 + DAY - 1];
    if (name === "tomorrow") return [d0 + DAY, d0 + 2 * DAY - 1];
    if (name === "this_week") return [t0 - 3 * HOUR, d0 + ((7 - wd) % 7) * DAY + DAY - 1];
    if (name === "weekend") { const sat = wd === 0 ? d0 - DAY : d0 + (6 - wd) * DAY; return [Math.max(sat, d0), sat + 2 * DAY - 1]; }
    if (name === "next_30_days") return [t0 - 3 * HOUR, t0 + 30 * DAY];
    if (name === "past_7_days") return [t0 - 7 * DAY, t0];
    return [t0 - 3 * HOUR, t0 + 7 * DAY];
  }
  /* pol: an event's id is its ref; the whole id is looked up first */
  const byShort = (id) => (typeof id === "string" && world().get(id)) || [...world().values()].find((e) => typeof id === "string" && id.length >= 8 && e.id.startsWith(id));
  const TOOLS = {
    show_events: {
      def: fn("show_events", "Show event cards in the conversation (at most 8). Each card has a sign-up button the user taps themselves.", { ids: { type: "array", items: { type: "string" } } }, ["ids"]),
      run(a) {
        const ids = [...new Set((Array.isArray(a.ids) ? a.ids : []).map(byShort).filter(Boolean).map((e) => e.id))].slice(0, 8);
        if (!ids.length) return { error: "no such events" };
        push(msg("events", { ids }));
        return { shown: ids.length };
      },
    },
    get_my_todo: {
      label: () => t("正在查待办"),
      def: fn("get_my_todo", "List the user's to-dos: reminders, events they joined in the next day and a half, check-ins waiting for their countersignature, applications or event reviews waiting for them."),
      run() { return { todo: todo().map((r) => ({ id: r.id, what: r.title, detail: r.meta, how: r.act.go ? "the user does it in an app" : r.act.do ? "can be marked done" : "nothing to do" })) }; },
    },
    show_todo: {
      def: fn("show_todo", "Show to-do rows in the conversation.", { ids: { type: "array", items: { type: "string" }, description: "Rows to show; empty means all" } }),
      run(a) {
        const want = Array.isArray(a.ids) && a.ids.length ? new Set(a.ids) : null, rows = todo().filter((r) => !want || want.has(r.id));
        if (!rows.length) return { note: "nothing to do" };
        push(msg("rows", { rows }));
        return { shown: rows.length };
      },
    },
    get_city: {
      label: () => t("正在查本城"),
      def: fn("get_city", "Facts about the city the user is in: name, description, number of residents, the user's role."),
      run() {
        const c = os.city.now();
        if (!c) return { note: "the user is in no city" };
        return { name: c.name, about: c.about, residents: os.city.count(c.id), role: os.city.can("manage", me, c.id) ? "coordinator" : os.city.can("review", me, c.id) ? "curator" : c.member ? "resident" : "visitor" };
      },
    },
    add_reminder: {
      label: () => t("正在添加提醒"),
      def: fn("add_reminder", "Add a reminder for the user. It stays on this device only, is added at once and can be undone.", { at: { type: "string", description: "Local date and time, YYYY-MM-DDTHH:MM" }, text: { type: "string", description: "What to remind, short" } }, ["at", "text"]),
      async run(a) {
        const at = new Date(String(a.at || "")).getTime(), text = String(a.text || "").trim().slice(0, 60);
        if (!Number.isFinite(at) || !text) return { error: "need a valid time and text" };
        const r = { id: Math.random().toString(36).slice(2, 10), at, text };
        reminders = [...reminders, r].sort((x, y) => x.at - y.at);
        await saveReminders();
        push(msg("remind", { id: r.id, at, text }));
        toast(t("已添加提醒"), async () => { reminders = reminders.filter((x) => x.id !== r.id); await saveReminders(); acts.push(`removed reminder "${text}"`); paint(); });
        return { added: true, when: whenOf(at) };
      },
    },
    open_app: {
      def: fn("open_app", "Show a card that opens an app, where the user acts themselves: confirming acquaintances, countersigning check-ins, admitting, reviewing, keys, creating events, health data.", { app: { type: "string", enum: APPS }, why: { type: "string", description: "What to do there, a few words" } }, ["app"]),
      run(a) {
        const m = manifestOf(a.app);
        if (!m) return { error: "no such app" };
        push(msg("rows", { rows: [{ id: "app" + a.app, app: a.app, title: namedIn(m, os.city.now()), meta: String(a.why || "").slice(0, 30), act: { go: t("打开"), path: a.app } }] }));
        return { shown: 1 };
      },
    },
    suggest_replies: {
      def: fn("suggest_replies", "Offer 2 or 3 short things the user may want to say next, above the input.", { options: { type: "array", items: { type: "string" } } }, ["options"]),
      run(a) { S.sugs = (Array.isArray(a.options) ? a.options : []).slice(0, 3).map((x) => String(x).slice(0, 20)).filter(Boolean); paintDock(); return { shown: S.sugs.length }; },
    },
  };
  const TOOL_DEFS = Object.values(TOOLS).map((x) => x.def);
  /* 别的应用登记的能力（os.abilities）也当工具给模型：名字里的点换成下划线（服务器只认小写字母和下划线），一次最多 40 个 */
  const toolName = (name) => name.replace(/\./g, "_");
  const HINT = { confirm: " The user confirms on a card before anything happens; wait for the result.", cost: " The user confirms on a card that shows the cost; wait for the result.", route: " Shows the user where to do it themselves." };
  let ABIL = new Map();
  function toolDefs() {
    const list = api.abilities({ city: os.city.now()?.id || "" });
    ABIL = new Map(list.map((a) => [toolName(a.name), a]));
    return [...TOOL_DEFS, ...list.slice(0, 40 - TOOL_DEFS.length).map((a) => fn(toolName(a.name), (a.about + (HINT[a.level] || "")).slice(0, 300), a.input.properties || {}, a.input.required || []))];
  }
  /* 调一样能力，按结果在对话里摆东西：能撤的给提示条，建好的活动摆一张卡，去处摆一行，被拒的把理由交给模型 */
  async function useAbility(a, args) {
    const r = await api.act(a.name, args);
    if (r.status === "done") {
      if (r.undo) toast(t("已完成：{what}", { what: a.label }), async () => { await r.undo(); acts.push(`undid ${a.name}`); fresh(); paint(); });
      fresh();
      const made = r.result?.id ? byShort(r.result.id) : null;
      if (made && a.level !== "query") push(msg("events", { ids: [made.id] }));
      paint();
      return { done: true, ...(r.result && typeof r.result === "object" ? r.result : { result: r.result }) };
    }
    if (r.status === "route") { push(msg("rows", { rows: [{ id: "r" + a.name, app: r.path.split("/")[0], title: a.label, meta: "", act: { go: t("打开"), path: r.path } }] })); return { shown: "a card that opens the place to do it", path: r.path }; }
    if (r.status === "cancelled") return { cancelled: true, note: "the user did not confirm" };
    return { error: r.why };
  }
  const now = () => { const d = new Date(), two = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${d.toLocaleString("en-US", { weekday: "short" })} ${two(d.getHours())}:${two(d.getMinutes())} (${tz()})`; };
  const screen = () => { const rows = todo().slice(0, 3); return rows.length ? "Today card: " + rows.map((r) => `${r.title} — ${r.meta}`).join("; ") : ""; };

  /* ---------- 提醒：只在这台设备上 ---------- */
  const saveReminders = async () => { reminders = reminders.filter((r) => r.at > Date.now() - 2 * DAY).slice(-100); await api.setReminders(reminders); schedule(); };
  let timers = [];
  function schedule() {
    for (const x of timers) clearTimeout(x);
    timers = reminders.filter((r) => r.at > Date.now() && r.at - Date.now() < DAY).map((r) => setTimeout(() => { os.toast(r.text); paint(); }, r.at - Date.now()));
  }
  schedule();

  /* ---------- 卡片 ---------- */
  const evCard = (e) => {
    const d = w(e.start), st = status(e);
    const foot = st === "ended" ? mark(t("已结束"), "mute", "") : st === "cancelled" ? mark(t("已取消"), "mute", "") : isHost(e, me) ? mark(t("主办", { $ctx: "小标记：我在这一场的角色" }), "mute", "") : st === "joined" ? mark(t("已报名"))
      : st === "live" ? mark(t("进行中"), "wait", "") : `<button type="button" class="btn primary aide-do" data-a="join" data-id="${e.id}">${t("报名")}</button>`;
    return `<article class="aide-card aide-ev"><button type="button" class="aide-cover" data-a="go" data-path="events/${e.id}" style="--h:${hueOf(e)}" aria-label="${esc(e.title)}">
      <span class="aide-day"><b>${d.d}</b><span>${esc(wallFmt(d, { month: "short" }))} · ${esc(weekday(d.wd))}</span></span>${tile("events", "s aide-src")}</button>
      <div class="aide-b"><b class="aide-t">${esc(e.title || t("未命名"))}</b><span class="aide-m">${esc(clock(d) + (e.place ? " · " + e.place : ""))}</span><div class="aide-f">${foot}</div></div></article>`;
  };
  const rowHTML = (r) => `<div class="aide-row">${tile(r.app)}<div class="aide-tx"><span class="aide-tt">${esc(r.title)}</span><span class="aide-mm">${esc(r.meta)}</span></div>${
    r.act.go ? btnGo(r.act.go, r.act.path) : r.act.do ? `<button type="button" class="btn aide-sm" data-a="${r.act.a}" data-id="${esc(r.act.arg)}">${esc(r.act.do)}</button>` : mark(r.act.mark)}</div>`;
  function msgHTML(m) {
    if (m.kind === "day") return `<div class="aide-daysep">${esc(dayHead(m))}</div>`;
    if (m.kind === "me") return `<div class="aide-me">${esc(m.text)}</div>`;
    if (m.kind === "ai") return `<div class="aide-ai">${m.html}</div>`;
    if (m.kind === "note") return `<div class="aide-note">${esc(m.text)}</div>`;
    if (m.kind === "work") return `<div class="aide-work">${tile("aide", "xs")}<span>${esc(m.text)}</span><button type="button" class="link" data-a="stop">${t("停止")}</button></div>`;
    if (m.kind === "rows") return `<div class="aide-card aide-rows">${m.rows.map(rowHTML).join("")}</div>`;
    if (m.kind === "remind") {
      const gone = !reminders.some((r) => r.id === m.id);
      return `<article class="aide-card aide-rem${gone ? " off" : ""}">${tile("clock", "l")}<div class="aide-tx"><b class="aide-big">${esc(whenOf(m.at))}</b><span class="aide-mm">${esc(m.text)}</span></div>${gone ? mark(t("已撤销"), "mute", "") : mark(t("已添加"))}</article>`;
    }
    if (m.kind === "events") {
      const all = world(), list = m.ids.map((id) => all.get(id)).filter(Boolean);
      if (!list.length) return `<div class="aide-note">${t("未找到相关的记录")}</div>`;
      return list.length === 1 ? evCard(list[0]) : `<div class="aide-car">${list.map(evCard).join("")}</div>`;
    }
    return "";
  }
  const wrap = (m, extra = "") => `<div class="aide-msg${m.kind === "me" ? " r" : ""}${extra}" data-k="${m.k}" data-v="${m.v}">${msgHTML(m)}</div>`;

  /* ---------- 画 ---------- */
  const $ = (q) => root?.querySelector(q);
  const drawn = new WeakMap();
  function paintThread() {
    const th = $(".aide-thread");
    if (!th) return;
    const keep = new Set(S.msgs.map((m) => m.k));
    for (const n of [...th.children]) if (!keep.has(n.dataset.k)) n.remove();
    let prev = null;
    for (const m of S.msgs) {
      let n = th.querySelector(`:scope > [data-k="${m.k}"]`);
      const html = wrap(m);
      if (!n) { n = tpl(wrap(m, " in")); if (prev) prev.after(n); else th.prepend(n); drawn.set(n, html); }
      else if (drawn.get(n) !== html) {
        /* 内容变了（报了名、撤销了提醒）才换这一条；横着滑的卡片留在原来的位置 */
        const car = n.querySelector(".aide-car"), sl = car ? car.scrollLeft : 0, nn = tpl(html);
        n.replaceWith(nn); const c2 = nn.querySelector(".aide-car"); if (c2) c2.scrollLeft = sl; n = nn; drawn.set(n, html);
      }
      prev = n;
    }
    requestAnimationFrame(() => th.scrollTo({ top: th.scrollHeight, behavior: "smooth" }));
  }
  const tpl = (html) => { const x = document.createElement("template"); x.innerHTML = html.trim(); return /** @type {HTMLElement} */ (x.content.firstElementChild); };
  function paintTop() {
    const b = $("[data-a=todo]");
    if (!b) return;
    const n = pendingCount();
    os.waiting?.(n);
    b.innerHTML = t("待办") + (n ? `<span class="aide-n">${n}</span>` : "");
    b.classList.toggle("zero", !n);
  }
  function offLine() {
    const c = os.city.now();
    if (!c) return `<span>${t("请先加入一座城")}</span>`;
    if (!c.member) return `<span>${t("仅本城居民可用")}</span>${btnGo(t("申请入城"), "passport")}`;
    /* pol: the way to 大使馆's keys only where the city's host runs the AI service (policy's runs); otherwise there is no key to set there */
    if (on === false) return runs && os.city.can("manage", me, c.id) ? `<span>${t("本城未配置 DeepSeek 密钥")}</span>${btnGo(t("配置"), "embassy/" + c.id + "/foundations/keys")}` : `<span>${t("本城尚未启用助手")}</span>`;
    return "";
  }
  function paintDock() {
    const sugs = $(".aide-sugs"), comp = $(".aide-comp"), dest = $(".aide-dest"), off = $(".aide-off"), input = /** @type {HTMLInputElement | null} */ ($(".aide-field input"));
    if (!comp || !input) return;
    const why = offLine();
    off.hidden = !why;
    off.innerHTML = why;
    comp.hidden = !!why;
    const typed = !!input.value.trim();
    sugs.innerHTML = !why && !typed && S.sugs.length ? S.sugs.map((x) => `<button type="button" class="aide-sug" data-a="sug" data-say="${esc(x)}">${esc(x)}</button>`).join("") : "";
    dest.textContent = !why && typed ? t("消息将发送至 DeepSeek", { $key: true }) : "";
    $(".aide-send").disabled = !typed;
  }
  function paintSheet() {
    const sheet = $(".aide-sheet"), scrim = $(".aide-scrim");
    if (!sheet) return;
    scrim.classList.toggle("on", S.sheet);
    sheet.classList.toggle("on", S.sheet);
    const rows = todo();
    sheet.innerHTML = `<h2>${t("待办")}${rows.length ? `<small>${rows.length}</small>` : ""}</h2>` + (rows.length ? `<div class="aide-card aide-rows">${rows.map(rowHTML).join("")}</div>` : `<p class="aide-empty">${t("暂无待办")}</p>`);
  }
  const paint = () => { paintTop(); paintThread(); paintDock(); if (S.sheet) paintSheet(); };

  function push(m) {
    const i = wk && m.kind !== "work" ? S.msgs.findIndex((x) => x.k === wk) : -1;
    if (i >= 0) S.msgs.splice(i, 0, m); else S.msgs.push(m);
    if (wk && !firstCard && ["events", "rows", "remind"].includes(m.kind)) firstCard = m.k;
    paintThread();
  }
  /* 模型最后那一句（「周末 4 场」）放在这一轮的卡片前面：先一句，再是东西 */
  function pushLead(m) {
    const i = firstCard ? S.msgs.findIndex((x) => x.k === firstCard) : -1;
    if (i < 0) return push(m);
    S.msgs.splice(i, 0, m);
    paintThread();
  }
  const drop = (k) => { S.msgs = S.msgs.filter((m) => m.k !== k); paintThread(); };
  function relabel(text) { const m = S.msgs.find((x) => x.k === wk); if (m && m.text !== text) { m.text = text; m.v++; paintThread(); } }
  function toast(text, undo) {
    undoFn = undo || null;
    const el = $(".aide-toast");
    if (el) { el.innerHTML = `<span>${esc(text)}</span>${undo ? `<button type="button" data-a="undo">${t("撤销")}</button>` : ""}`; el.classList.add("on"); $(".aide-col")?.classList.add("tst"); }
    clearTimeout(toastT);
    toastT = setTimeout(untoast, 4500);
  }
  function untoast() { undoFn = null; $(".aide-toast")?.classList.remove("on"); $(".aide-col")?.classList.remove("tst"); }

  /* 今天开头：日子换了（或者换了城）就另起一段，摆一张「今天」（最多三行）和几句可以说的 */
  function opening() {
    const key = new Date().toDateString() + "|" + (os.city.now()?.id || "");
    if (S.day === key) return;
    S.day = key;
    S.msgs.push(msg("day", { at: Date.now() }));
    const rows = todo().slice(0, 3);
    if (rows.length) S.msgs.push(msg("rows", { rows }));
    S.sugs = [t("这周的活动"), t("报名过的活动"), t("设一个提醒")];
    keep();
  }

  /* pol: the conversation is kept on this device, one per city (V0.2 kept it only while the page was open).
     What is kept is what is drawn and what the model was told; a model's words are kept as words and drawn again */
  function keep() {
    if (!cityId || restored !== cityId) return;
    const msgs = S.msgs.filter((m) => m.kind !== "work").map((m) => (m.kind === "ai" ? { ...m, html: undefined } : m));
    api.keepThread(cityId, { day: S.day, msgs, hist }).catch((e) => console.error(e));
  }
  /* pol: the conversation kept with this city, once the app has read it; only before the person has said anything here */
  function restore() {
    if (!cityId || restored === cityId || !api.ready()) return false;
    restored = cityId;
    const kept = api.thread(cityId);
    if (!kept || hist.length) return false;
    S.msgs = kept.msgs.filter((m) => m && typeof m.k === "string").map((m) => (m.kind === "ai" ? { ...m, html: fmtText(m.text || "") } : m));
    hist = [...kept.hist];
    S.day = kept.day;
    for (const m of S.msgs) K = Math.max(K, Number(m.k.slice(1)) || 0);
    return true;
  }

  /* ---------- 办事 ---------- */
  /* 卡片上的「报名」：经活动应用登记的能力（events.join），提示条里能撤销 */
  async function join(id) {
    const e = world().get(id);
    if (!e || e.going.has(me)) return;
    const r = await api.act("events.join", { event: e.id });
    if (r.status !== "done") { if (r.status === "denied" || r.status === "failed") os.toast(r.why, true); return; }
    acts.push(`joined "${e.title}"`);
    fresh();
    paint();
    toast(t("已报名"), async () => {
      if (r.undo) await r.undo();
      acts.push(`cancelled sign-up for "${e.title}"`);
      fresh();
      paint();
    });
  }
  async function say(text) {
    text = String(text || "").trim();
    if (!text || offLine()) return;
    const input = /** @type {HTMLInputElement | null} */ ($(".aide-field input"));
    if (input) input.value = "";
    push(msg("me", { text }));
    S.sugs = [];
    paintDock();
    if (S.busy) { queue.push(text); return; }
    S.busy = true;
    try {
      await turn(text);
      while (queue.length) await turn(queue.splice(0).join("\n"));
    } finally { S.busy = false; }
  }
  const cleanMsg = (m) => {
    const out = { role: "assistant", content: typeof m.content === "string" ? m.content : "" };
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) out.tool_calls = m.tool_calls.map((c) => ({ id: String(c.id || ""), type: "function", function: { name: String(c.function?.name || ""), arguments: String(c.function?.arguments || "{}") } }));
    if (typeof m.reasoning_content === "string") out.reasoning_content = m.reasoning_content;
    return out;
  };
  /* 一句话：问一轮，模型要调工具就在这里跑、把结果交回去，再问一轮，直到它说完（最多六轮） */
  let lowSaid = "";
  async function turn(text) {
    /* 动手之前看一眼本城的 DeepSeek 密钥（os.city.key，状态见 server/keystate.py）：余额已用完、密钥无效的不问，写一句原因；
       余额较低的照常问，给协调者提一句（这一座城一次打开里只提一次） */
    const cid = os.city.now()?.id || "";
    const gate = cid ? await keyGate(os, cid, ["deepseek"]) : { stop: null, low: null };
    if (gate.stop) { push(msg("note", { text: gate.stop.text })); paintTop(); return; }
    if (gate.low && lowSaid !== cid) { lowSaid = cid; push(msg("note", { text: gate.low.text })); }
    const pre = acts.length ? `(Actions on cards: ${acts.splice(0).join("; ")})\n` : "";
    const content = pre + text, start = hist.length;
    hist.push({ role: "user", content });
    const work = msg("work", { text: t("正在处理") });
    push(work);
    wk = work.k;
    firstCard = "";
    const mine = new AbortController();
    ctrl = mine;
    try {
      for (let round = 0; round < ROUNDS; round++) {
        /* lang：界面语言。服务器照它告诉模型，用户的话看不出是哪种语言时用界面语言回（server/aide.py） */
        const payload = { v: 1, polis: os.city.now()?.id || "", now: now(), screen: screen(), lang: locale(), messages: hist.slice(-HIST), tools: toolDefs() };
        /* pol: one round with the city's model through the app (V0.2 signed an aide/ask and posted to /ai/aide) */
        let j;
        try { j = await api.ask(payload); } catch (e) {
          if (mine.signal.aborted) throw new DOMException("stopped", "AbortError");
          console.warn(e);
          throw new Error(t("助手出错，请稍后重试"));
        }
        if (mine.signal.aborted) throw new DOMException("stopped", "AbortError");
        if (!j) throw new Error(t("助手出错，请稍后重试"));
        const m = cleanMsg(j);
        hist.push(m);
        if (m.content.trim()) (m.tool_calls ? push : pushLead)(msg("ai", { text: m.content, html: fmtText(m.content) }));
        if (!m.tool_calls) break;
        for (const call of m.tool_calls) {
          const tool = TOOLS[call.function.name], ab = ABIL.get(call.function.name);
          let a = {};
          try { a = JSON.parse(call.function.arguments || "{}") || {}; } catch (e) { a = {}; }
          if (tool?.label) relabel(tool.label());
          else if (ab) relabel(ab.label);
          let out;
          try { out = tool ? await tool.run(a) : ab ? await useAbility(ab, a) : { error: "unknown tool" }; } catch (e) { out = { error: String(e?.message || e) }; }
          if (mine.signal.aborted) throw new DOMException("stopped", "AbortError");
          hist.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(out) });
        }
      }
    } catch (e) {
      const stopped = e?.name === "AbortError";
      hist.length = start;
      hist.push({ role: "user", content }, { role: "assistant", content: stopped ? "stopped" : "failed" });
      push(msg("note", { text: stopped ? t("已停止") : e.message }));
    } finally {
      wk = "";
      drop(work.k);
      if (ctrl === mine) ctrl = null;
      paintTop();
      keep();
    }
  }

  /* ---------- 城、中继、能不能用 ---------- */
  const check = async () => {
    const c = os.city.now();
    on = null;
    runs = false;
    if (c?.member) { try { const p = await api.policy(); on = !!p.on; runs = !!p.runs; } catch (e) { on = false; } }
    paintDock();
  };
  const follow = () => {
    const id = os.city.now()?.id || "";
    if (id !== cityId) {
      cityId = id;
      if (ctrl) ctrl.abort();
      S.msgs = []; S.day = ""; hist = []; acts = []; queue = [];
      restore();
      if (root) { opening(); paint(); }
    }
    check();
  };
  /* pol: what the app hands over changed (V0.2: os.on("ev/*") and the relay): the events, the reminders, the kept conversation */
  const heard = () => {
    reminders = [...api.reminders()];
    schedule();
    fresh();
    if (!root) return;
    if (restore()) { opening(); paint(); return; }
    paintTop(); paintThread();
  };

  /* V0.2's os.view((el) => …), drawn at once into the element the view gives */
  {
    root = el;
    el.innerHTML = `<div class="frame aide"><div class="aide-col">
      <header class="aide-top">${home()}<h1>${esc(os.title())}</h1><button type="button" class="aide-todo" data-a="todo"></button></header>
      <div class="aide-thread" role="log" aria-live="polite"></div>
      <div class="aide-dock"><div class="aide-sugs"></div>
        <div class="aide-off" hidden></div>
        <form class="aide-comp"><label class="aide-field"><input type="text" id="aide-input" placeholder="${t("要办的事")}" aria-label="${t("要办的事")}" autocomplete="off" enterkeyhint="send" maxlength="500"></label>
          <button type="submit" class="aide-send" aria-label="${t("发送")}">${g("up")}</button></form>
        <div class="aide-dest"></div></div>
      <div class="aide-scrim" data-a="close"></div><div class="aide-sheet" role="dialog" aria-label="${t("待办")}"></div>
      <div class="aide-toast" role="status"></div></div></div>`;
    follow();
    opening();
    paint();
    const input = /** @type {HTMLInputElement} */ (el.querySelector(".aide-field input"));
    el.querySelector(".aide-comp").addEventListener("submit", (ev) => { ev.preventDefault(); say(input.value); });
    input.addEventListener("input", () => paintDock());
    el.addEventListener("click", async (ev) => {
      const b = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (ev.target).closest("[data-a]"));
      if (!b || !el.contains(b)) return;
      const a = b.dataset.a;
      try {
        if (a === "sug") return say(b.dataset.say);
        if (a === "todo") { untoast(); S.sheet = true; return paintSheet(); }
        if (a === "close") { S.sheet = false; return paintSheet(); }
        if (a === "stop") return ctrl?.abort();
        if (a === "undo") { const f = undoFn; untoast(); clearTimeout(toastT); if (f) await f(); return; }
        if (a === "go") { acts.push(`opened ${b.dataset.path}`); return os.go(b.dataset.path); }
        if (a === "join") { b.setAttribute("disabled", ""); return await join(b.dataset.id); }
        if (a === "done") { reminders = reminders.filter((r) => r.id !== b.dataset.id); await saveReminders(); acts.push("marked a reminder done"); return paint(); }
      } catch (err) { os.toast(err.message, true); paint(); }
    });
  }
  const offCity = os.city.watch(follow);
  const offApi = api.subscribe(heard);
  heard();

  return () => {
    root = null;
    offCity();
    offApi();
    if (ctrl) ctrl.abort();
    for (const x of timers) clearTimeout(x);
    clearTimeout(toastT);
    el.replaceChildren();
  };
}
