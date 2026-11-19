/* 活动的视图这一侧用的 V0.2 lib/ev.js（sibian-os src/lib/ev.js），原样留着时间、海报、名单、.ics 这些纯函数。
   pol: the fold itself (events(), hostLists, roster, apply) is not here: it is the app's, rewritten in strict
   TypeScript in market/events/src/fold.ts, and the view gets its output through api.world(). An event's id in
   pol is its ref (`<host DID>~<key>`), not a hex fingerprint, so hue() also hashes ids that are not hex. */
import { domain, locale } from "../../../v02/lib/i18n.js";

const t = domain("os");
export const HOUR = 3600e3;
export const tagOf = (id) => "ev:" + id.slice(0, 16);
export const BOARD = "ev:board";
/* 谁看得到：键是记录里存的，名字按现在的语言，用的时候再取。SCOPE_HINTS 是挑的时候每一种底下灰的一句（负责人 2026-11-09 改的字，免得看错） */
const SCOPE_KEYS = ["public", "polis", "link"];
export const SCOPES = () => ({
  public: t("公开", { $key: true, $ctx: "活动的日历范围：进城的日历和公告栏" }),
  polis: t("仅本城居民", { $key: true, $ctx: "活动的日历范围" }),
  link: t("不公开 · 凭链接", { $key: true, $ctx: "活动的日历范围：不进任何列表，有链接才打得开" }),
});
export const SCOPE_HINTS = () => ({
  public: t("进城的日历和公告栏，所有人都能看到", { $key: true }),
  polis: t("只有本城居民看得到", { $key: true }),
  link: t("不进任何列表，只有收到链接的人能打开和报名", { $key: true }),
});
const STATES = new Set(["live", "ended", "cancelled", "upcoming", "removed"]);
const HEX = /^[0-9a-f]{64}$/;
const AGENDA_MAX = 50;
/* 旧记录里议程一段写的互动方式（#460 以前）：折的时候认这几种、原样留着，界面不再读也不再写 */
export const USES = ["ask", "say", "poll", "group"];
export const CREW_MAX = 8;
/* 纪念章：png、jpeg、webp 的小图（页面缩到 256 像素再签），写空就是不用了 */
export const MEDAL_BYTES = 120000;
/* 纪念章套什么框：stamp 是一幅场景（套邮票框），badge 是一个物件（底抠掉了，就是它自己的形状）。和图写在同一条里，没写的是邮票 */
export const FRAMES = ["stamp", "badge"];
const MEDAL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
export const MODS_MAX = 8;
export const GUESTS_MAX = 200;
export const WHY_MAX = 200;
/* ev/ok 不通过附的原因（why，可以不写）：去首尾空白，最多 200 个字；不是字、或者超了的当没写，那一条不通过照样算。
   和 server/evstate.py 的 why_of 一样 */
export const whyOf = (b) => { const s = typeof b?.why === "string" ? b.why.trim() : ""; return [...s].length <= WHY_MAX ? s : ""; };
/* 收进来的一场：来源写在 src 里。gid 是那边组的编号（自动收入按它认钥匙），series 是那边的系列（一并删除同系列的用），以前收的没有 */
const SRC_ID = /^[\w.:-]{1,80}$/;
function cleanSrc(v) {
  if (!v || typeof v !== "object" || typeof v.from !== "string" || typeof v.id !== "string" || !SRC_ID.test(v.id)) return null;
  const url = typeof v.url === "string" && /^https:\/\/[^\s]{1,500}$/.test(v.url) ? v.url : "";
  const sid = (x) => (typeof x === "string" && SRC_ID.test(x) ? x : "");
  return { from: v.from.slice(0, 40), id: v.id, url, group: str(v.group, 120) || "", host: str(v.host, 120) || "", seen: num(v.seen) || 0, gid: sid(v.gid), series: sid(v.series) };
}

/* 那边的地址（封面、头像、个人页）：只认 https，最多 500 个字。server/evstate.py 的 _https 同一条 */
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
export const https = (v) => (typeof v === "string" && HTTPS.test(v) ? v : "");
/* 收进来的一场那边的主办名单（srcHosts）：最多 8 位，每位 { id, name, image, url }。id 是那边的账号编号（只写了名字、没有账号的是空的），
   没有名字的不要；同一个账号、没有账号的同一个名字只留头一个。建这一场的那个账号多带一个 own: true。server/evstate.py 的 src_hosts 同一条 */
export const SRC_HOSTS_MAX = 8;
export function cleanSrcHosts(list) {
  const out = [], seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== "object") continue;
    const name = (str(x.name, 120) || "").trim(), id = typeof x.id === "string" && SRC_ID.test(x.id) ? x.id : "", k = id ? "i:" + id : "n:" + name;
    if (!name || seen.has(k)) continue;
    seen.add(k);
    /* own 是建这一场的那个账号（那边验过登录的人）：只有他对上本城居民时才画成城里的身份（lib/solahosts.ts 的 hostFaces）。
       不认「名单头一位」：建的人那边昵称是一个空格，他这一位就被去掉，联合主办顶上来 */
    out.push({ id, name, image: https(x.image), url: https(x.url), ...(x.own === true && id ? { own: true } : {}) });
    if (out.length === SRC_HOSTS_MAX) break;
  }
  return out;
}

/* ---------- 时间：存的是时刻（毫秒）加一个时区名，显示时按那个时区的墙上时间 ---------- */
export const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; } };
/* 认不认得这个时区名。问一次记住：造一个 Intl.DateTimeFormat 在手机上要零点几毫秒，活动一多（每场、每次改动都问一遍）
   每算一遍活动就是上百毫秒；时区名是别人写的字符串，最多记这么多个，满了从头记 */
const tzSeen = new Map();
const validTz = (tz) => {
  let ok = tzSeen.get(tz);
  if (ok === undefined) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); ok = true; } catch (e) { ok = false; }
    if (tzSeen.size >= 512) tzSeen.clear();
    tzSeen.set(tz, ok);
  }
  return ok;
};
const fmts = new Map();
const fmt = (tz) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  return fmts.get(tz);
};
/* 某个时刻在某个时区的墙上时间 */
export function wall(ts, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(ts).map((x) => [x.type, x.value]));
  const y = +p.year, mo = +p.month, d = +p.day, h = +p.hour % 24, mi = +p.minute;
  return { y, mo, d, h, mi, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay(), key: `${p.year}-${p.month}-${p.day}` };
}
const offsetOf = (ts, tz) => { const w = wall(ts, tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ts / 60000) * 60000; };
/* 反过来：某个时区里的墙上时间（datetime-local 的值）是哪个时刻。
   拿前后一天半的两个时差各试一次，墙上时间对得上的就是；夏令时往回拨、同一个钟点有两次的，取前一次；
   往前拨、这个钟点根本不存在的（纽约 3 月的 02:30），按拨钟之前的时差算，落在拨过之后（03:30），和日历软件一样 */
export function zoned(value, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || "");
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const before = offsetOf(guess - 36 * HOUR, tz), after = offsetOf(guess + 36 * HOUR, tz);
  const fits = [...new Set([guess - before, guess - after])].filter((ts) => { const w = wall(ts, tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) === guess; });
  return fits.length ? Math.min(...fits) : guess - before;
}
const two = (n) => String(n).padStart(2, "0");
export const inputValue = (ts, tz) => { const w = wall(ts, tz); return `${w.key}T${two(w.h)}:${two(w.mi)}`; };
export const hm = (w) => two(w.h) + ":" + two(w.mi);
/* 星期、月、日按现在的语言排（Intl）。墙上时间已经换好了时区，这里把那一天当 UTC 的那一天排，不再换 */
const labels = new Map();
const df = (opts) => {
  const loc = locale(), k = loc + JSON.stringify(opts);
  if (!labels.has(k)) { let f; try { f = new Intl.DateTimeFormat(loc, { ...opts, timeZone: "UTC" }); } catch (e) { f = new Intl.DateTimeFormat("en", { ...opts, timeZone: "UTC" }); } labels.set(k, f); }
  return labels.get(k);
};
/* 一个墙上时间（至少有 y、mo，d 没有就是那个月的 1 号）按 Intl 的选项排 */
export const wallFmt = (w, opts) => df(opts).format(Date.UTC(w.y, w.mo - 1, w.d ?? 1));
/* 星期几：0 是周日（2023-01-01 是周日） */
export const weekday = (wd, style = "short") => df({ weekday: style }).format(Date.UTC(2023, 0, 1 + wd));
/* 一周从哪天排起跟着语言走（简体、德、法、俄从周一，英、日、繁体从周日）；浏览器说不出来就从周日。活动的月历、Social Layer 的月历都用 */
export function weekStart() {
  try { const l = new Intl.Locale(locale()), w = l.getWeekInfo ? l.getWeekInfo() : l.weekInfo; return w ? w.firstDay % 7 : 0; } catch (x) { return 0; }
}
/* 给人看的钟点，按语言的习惯：用 24 小时制的（简体、德、日、俄…）照旧写 08:00、19:30；
   用 12 小时制的（英文 7:30 PM、繁体 下午7:30、韩文 오후 7:30）交给 Intl。填进 <input type="time"> 的值、比大小还用 hm */
const cycles = new Map();
const twelve = () => {
  const loc = locale();
  if (!cycles.has(loc)) { let c = "h23"; try { c = new Intl.DateTimeFormat(loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23"; } catch (e) { /* 认不得的语言按 24 小时 */ } cycles.set(loc, c === "h11" || c === "h12"); }
  return cycles.get(loc);
};
export const clock = (w) => (twelve() ? df({ hour: "numeric", minute: "2-digit" }).format(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi)) : hm(w));
/* 9月28日 / Sep 28 */
export const mdLabel = (w) => wallFmt(w, { month: "short", day: "numeric" });
/* 9月28日周一 / Mon, Sep 28 */
export const dayLabel = (w) => wallFmt(w, { month: "short", day: "numeric", weekday: "short" });
/* 2026年10月 / October 2026：过往、以后的列表按月分组时的月份标题 */
export const monthLabel = (w) => wallFmt(w, { year: "numeric", month: "long" });
export function gmt(ts, tz) {
  const o = Math.round(offsetOf(ts, tz) / 60000), h = Math.trunc(Math.abs(o) / 60), m = Math.abs(o) % 60;
  return "GMT" + (o < 0 ? "-" : "+") + h + (m ? ":" + two(m) : "");
}

/* ---------- 一场活动的现状 ---------- */
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const people = (list, max) => [...new Set(list.filter((x) => typeof x === "string" && HEX.test(x)))].slice(0, max);

/* 标签：主办自己写的，去首尾空格、每个最多 20 个字，同一场里不分大小写去重，最多 3 个 */
export const TAGS_MAX = 3;
export const TAG_LEN = 20;
export function cleanTags(list) {
  const out = [], seen = new Set();
  for (const x of list) {
    const s = typeof x === "string" ? [...x.trim()].slice(0, TAG_LEN).join("").trim() : "", k = s.toLowerCase();
    if (!s || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length === TAGS_MAX) break;
  }
  return out;
}
/* 一批活动用过的标签，用得多的在前；写法取最早见到的那一种（新建、编辑页输入标签时提示本城用过的） */
export function tagCounts(list) {
  const by = new Map();
  for (const e of list) for (const x of e.tags || []) {
    const k = x.toLowerCase();
    if (!by.has(k)) by.set(k, { name: x, n: 0 });
    by.get(k).n++;
  }
  return [...by.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)).map((x) => x.name);
}
/* 议程：一段一个时刻、讲什么、谁讲；按时刻排，最多 50 段。每次都整张写，最新的一条算数。
   谁讲可以只写名字（who），也可以指一个身份（by：居民，或者大使馆里留的待领签证，认领以后就是认领的人）；
   指了身份的，who 是当时的名字，认不出这个身份的人看它 */
export function cleanAgenda(list) {
  return list.filter((x) => x && num(x.at) !== undefined).slice(0, AGENDA_MAX)
    .map((x) => ({ at: x.at, title: str(x.title, 120) || "", who: str(x.who, 80) || "", ...(typeof x.by === "string" && HEX.test(x.by) ? { by: x.by } : {}), ...(USES.includes(x.use) ? { use: x.use } : {}) }))
    .sort((a, b) => a.at - b.at);
}

/* 某一刻的主办名单：不给 at 是现在 */
function hostsAt(e, at) {
  if (at === undefined || !e.hostLog?.length) return e.hosts || [];
  let cur = e.hostLog[0].hosts;
  for (const x of e.hostLog) { if (x.at > at) break; cur = x.hosts; }
  return cur;
}

/* 签到人数和几样相关的数，都从折叠的 people 算：签到人数按身份去重，分扫码、手动（旧的签收算手动）；
   签到率 = 开始那一刻已报名、又签了到的 ÷ 开始那一刻已报名的（atStart，后来取消了的也算），分母为零是 null；
   没报名（开始那一刻还不是已报名）就签到的是临时到场；pending 是现在待审批的人数 */
export function tally(e) {
  let checked = 0, scan = 0, manual = 0, walkIn = 0, pending = 0;
  const registered = e.atStart.size;
  for (const p of e.people.values()) {
    if (p.status === "pending") pending++;
    if (p.status !== "checked") continue;
    checked++;
    if (p.kind === "scan") scan++; else manual++;
    if (!p.start) walkIn++;
  }
  return { checked, scan, manual, registered, walkIn, pending, rate: registered ? (checked - walkIn) / registered : null };
}
/* 导出名单的行：名字、身份号前 16 位、状态、报名时刻、通过时刻、签到时刻、签到方式。时刻是毫秒（没有是 ""），状态、方式是键，
   列名和怎么写时刻由页面定（CSV_COLS 是列的键）。按报名时刻排 */
export const CSV_COLS = ["name", "id", "status", "joinAt", "okAt", "checkAt", "kind"];
export function csvRows(e, nameOf = (who) => who) {
  return [...e.people.values()].sort((a, b) => (a.joinAt ?? a.checkAt ?? 0) - (b.joinAt ?? b.checkAt ?? 0) || (a.who < b.who ? -1 : 1))
    .map((p) => [nameOf(p.who), p.who.slice(0, 16), p.status, p.joinAt ?? "", p.okAt ?? "", p.checkAt ?? "", p.kind]);
}

/* 指着这座城的一个身份算谁：居民就是本人；这座城的待领签证有人领了是领的人，还没人领是待领签证自己，撤回了的不算（""）。
   不是居民、也不是这座城的待领签证的，不算 */
export function claimOf(c, who) {
  if (c.members.has(who)) return who;
  const s = (c.invites || []).find((inv) => inv.key === who && inv.name);
  return !s ? "" : s.claimed || (s.revoked ? "" : who);
}

/* 直接加的人算谁：这座城的待领签证照 claimOf 换成领的人（撤回了的不算），别的身份就是本人，不用住在城里 */
const guestOf = (c, who) => ((c.invites || []).some((inv) => inv.key === who && inv.name) ? claimOf(c, who) : who);

/* 进了城的日历：不属于哪座城的、只给有链接的人的不用过这一关 */
export const listed = (e) => e.review === "" || e.review === "ok";
/* 这一场属于这座城：写明属于它、主办住在城里或者是收进这座城的（hostedIn，#456）、进了城的日历（listed）。活动应用的 ofCity 在它上面再看谁看得到；
   居民不用是主办也能给它交素材、录音（lib/arc.js、lib/tape.js 的 mayRecord，#440）。c 是 lib/polis.js 的城，没有给 null */
export const inCity = (e, c) => !!c && e.polis === c.id && hostedIn(c, e) && listed(e);
export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
/* 这一场现在处在哪一步：主办的人按过的为准，没按过就看时间。
   按了开始、忘了按结束的，过了结束（或者按开始那一刻，取晚的）半天就算过去了，不再一直挂在当天、签到一直开着 */
export const LIVE_GRACE = 12 * HOUR;
export function phase(e, now = Date.now()) {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  /* 按过「下一环节」就算开始了；按过了最后一段就算结束了（主办按的「开始」「结束」在这之后的，以它为准） */
  const st = lastStep(e, now);
  if (st && st.at >= (e.stateAt || 0)) {
    if (st.i >= e.agenda.length) return "ended";
    return now > Math.max(endOf(e), st.at) + LIVE_GRACE ? "past" : "live";
  }
  if (e.state === "live" && now > Math.max(endOf(e), e.stateAt || 0) + LIVE_GRACE) return "past";
  if (e.state === "live") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
export const over = (e, now = Date.now()) => ["ended", "past"].includes(phase(e, now)) || (e.state === "cancelled" && now > endOf(e));
/* 当天（moment 的 day）：进行中，或者开始前两小时到结束之间。按了开始、忘了按结束的一直算到结束后半天。签到不看它，什么时候都能签 */
export const checkInOpen = (e, now = Date.now()) => { const p = phase(e, now); return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR); };
/* 此刻：活动页按它排。会前（before）是去不去；当天（day，开始前两小时到结束）是到场、进现场；
   之后（after）是回看、收尾；取消了（cancelled）。主办按过「开始」就一直是当天，直到按「结束」 */
export function moment(e, now = Date.now()) {
  if (phase(e, now) === "cancelled") return "cancelled";
  if (over(e, now)) return "after";
  return checkInOpen(e, now) ? "day" : "before";
}
/* 我在这一场是谁：主办（host）、主持（mod）、记录员（crew），都不是就是来的人（""）。兼着几样的按大的算 */
export const roleOf = (e, who) => (isHost(e, who) ? "host" : !who ? "" : e.mods.includes(who) ? "mod" : e.crew.includes(who) ? "crew" : "");

/* 加到日历：一个 .ics 文件（RFC 5545）。字里的逗号、分号、反斜杠、换行要转义；一行超过 75 个字节就折行，折在字符之间。
   UID 只写这一场的指纹（RFC 7986 §5.3：不透明、不带人和主机、域名；以前写的 <指纹>@sibian 里的 @ 不合）；
   SEQUENCE 是主办改过几次、LAST-MODIFIED 是最后一次改的时刻：再下一次，日历软件认得是同一场的新版 */
const icsText = (v) => String(v || "").replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\r?\n/g, "\\n");
const icsTime = (ts) => new Date(ts).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function icsFold(line) {
  const enc = new TextEncoder(), out = [];
  let cur = "", n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ""; n = 0; }
    cur += ch; n += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}
export function ics(e, url, now = Date.now()) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Sibian//Events//ZH", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:" + e.id, "DTSTAMP:" + icsTime(now), "SEQUENCE:" + (e.sequence || 0), "LAST-MODIFIED:" + icsTime(e.updated ?? e.at ?? now),
    "DTSTART:" + icsTime(e.start), "DTEND:" + icsTime(endOf(e)),
    "SUMMARY:" + icsText(e.title), ...(e.place ? ["LOCATION:" + icsText(e.place)] : []),
    "DESCRIPTION:" + icsText([e.about, url].filter(Boolean).join("\n\n")), "URL:" + url,
    ...(e.state === "cancelled" ? ["STATUS:CANCELLED"] : []), "END:VEVENT", "END:VCALENDAR"];
  return lines.map(icsFold).join("\r\n") + "\r\n";
}
/* 一枚章：我签了到，主办的人签收了我 */
export const stamped = (e, who) => e.here.has(who) && e.seen.has(who);
/* 谁算主办：签的那一刻在主办名单里（hostsAt，不给 at 是现在）；收进来的一场，能审这座城的人都算。
   自动收入的钥匙签的一场（autoBy）：钥匙是 by，可它只在授权有效时算主办（curates），授权失效以后签的改动不算 */
export const isHost = (e, who, at) => !!who && (hostsAt(e, at).includes(who) || (!!e.curates && e.curates(who, at)));
/* 这一场算不算这座城里办的（进这座城的日历、布告栏、护照、档案馆）：主办是这座城的居民，或者是收进这座城的。
   src 只在签的那一刻能审这座城的人、授权中的自动收入钥匙签时才认（events），外人冒不了。e.polis === c.id 由调用的人自己核。
   #456：以前各处只看主办是不是居民，自动收入的那几百场由服务器的钥匙签，除了策展哪里都不列 */
export const hostedIn = (c, e) => !!e.src || !!e.archived || c.members.has(e.host); /* pol: archived — what the city keeps from V0.2 is the city's */
/* 这一场的主办写成一行字（档案馆的频道、海报、给助手的上下文）：收进来的一场是那边头一位主办的名字——签它的是服务器的钥匙或者收它的策展人，
   不是办它的人；别的照 name(身份号) */
export const hostLabel = (e, name) => (e.src ? e.srcHosts?.[0]?.name || e.src.host || e.src.group || "" : name(e.host));
/* 收进来的一场归城管：能审的人都能管（isHost 认），可他们只是代管，主办名单上没有他们。界面上分开看：
   namedHost 是名单上写着的主办（审核人用 ev/hosts 加的、手动收入这一场的人）——「你的活动」、待处理的件数、「你是主办」只认它；
   本城自己建的没有代管这一层，就是 isHost */
export const namedHost = (e, who) => !!who && (e.src ? (e.hosts || []).includes(who) : isHost(e, who));
/* 界面上我在这一场是谁：host（名单上的主办）、steward（收进来的一场，能审的人代管：进得了管理页、签到页，自己照来的人报名、拿门票）、
   mod、crew，都不是是空的。别的应用（现场、录制）看权限，照旧用 roleOf、isHost */
export const partOf = (e, who) => (namedHost(e, who) ? "host" : isHost(e, who) ? "steward" : !who ? "" : e.mods.includes(who) ? "mod" : e.crew.includes(who) ? "crew" : "");
/* 审核结果的提醒（活动首页「审核结果」、桌面图标上的小点）：我办的（收进来的不算）、城里审过的那几场，各自最新的一条 polis/review（reviewRec）
   这台设备上还没看过的，新审的在前。seen 记在这台设备的草稿区，不签名：since 是这台设备头一回记的时刻，那以前签的审核都算看过
   （新设备上旧记录是登录以后才陆续到的，不能按到的时候算）；ids 是一场 → 看过的那一条 */
export const unseenReviews = (w, me, seen) =>
  [...w.values()]
    .filter((e) => !e.src && !!e.reviewRec && isHost(e, me) && e.reviewAt >= (seen?.since || 0) && seen?.ids?.[e.id] !== e.reviewRec)
    .sort((a, b) => b.reviewAt - a.reviewAt);
/* 我的报名审到哪了（报名的人的提醒，同上面主办的审核结果）：名单上我现在是已报名、主办通过过我（okAt），或者是未通过（noAt，why 是给我看的原因）。
   我自己签的、我是主办的不算（收进来的一场，代管的人报了名照样算，#456）；签了到的不再提。mark 是这一次的结果（通过、不通过和那一刻），看过的记它 */
export function decisionOf(e, me) {
  const p = namedHost(e, me) ? null : e.people.get(me);
  if (p?.status === "going" && p.okAt != null && p.okBy !== me) return { ok: true, why: "", at: p.okAt, mark: "ok:" + p.okAt };
  if (p?.status === "rejected" && p.noAt != null && p.noBy !== me) return { ok: false, why: p.why || "", at: p.noAt, mark: "no:" + p.noAt };
  return null;
}
/* 这台设备上还没看过的报名结果，新的在前。seen 和 unseenReviews 的一样（since、ids：一场 → 看过的 mark），记在另一格草稿区 */
export const unseenDecisions = (w, me, seen) =>
  [...w.values()]
    .map((e) => [e, decisionOf(e, me)])
    .filter(([e, d]) => d && d.at >= (seen?.since || 0) && seen?.ids?.[e.id] !== d.mark)
    .sort((a, b) => b[1].at - a[1].at)
    .map(([e]) => e);
/* 搜活动（首页「你的活动」、策展的待审核和日历）：标题、地点、主办的名字里有这几个字，不分大小写。
   name(身份号) 给名字；收进来的一场看来源那边的主办和组 */
export function findEvents(list, q, name) {
  const s = q.trim().toLowerCase();
  if (!s) return list;
  const has = (x) => String(x || "").toLowerCase().includes(s);
  return list.filter((e) => has(e.title) || has(e.place) || (e.src ? has(e.src.host) || has(e.src.group) || (e.srcHosts || []).some((x) => has(x.name)) : (e.hosts?.length ? e.hosts : [e.host]).some((id) => has(name(id)))));
}
/* 主办挑人时谁能选（events 的 pickPeople）：直接加人只要有身份，不住本城的友人也行（折叠照样算已报名）；
   记录员仍只从本城居民、待领签证和已在名单里的人挑。主办不用再加 */
export const pickable = (e, who, { city, seats, mine, going }) =>
  !isHost(e, who) && (going || !city || city.members.has(who) || seats.includes(who) || mine.includes(who));
/* 谁能管现场：主办，和主办写进 mods 的主持 */
export const moderates = (e, who) => isHost(e, who) || (!!who && e.mods.includes(who));
/* 谁能往这一场的频道里放素材：主办、记录员、签齐了章的人 */
export const canPut = (e, who) => isHost(e, who) || (!!who && (e.crew.includes(who) || stamped(e, who)));
/* 到 now 为止最后一条「下一环节」（按时间排，同一刻按指纹） */
function lastStep(e, now) {
  let cur = null;
  for (const x of e.steps || []) if (x.at <= now && (!cur || x.at > cur.at)) cur = x;
  return cur;
}
/* 议程里现在讲到哪一段：进行中（或者到点了）才算。按过「下一环节」就以按的为准（最后一条写的那一段），没按过取开始时刻已过的最后一段 */
export function nowIn(e, now = Date.now()) {
  if (!["live", "due"].includes(phase(e, now))) return -1;
  /* 按过最后一段（结束）又重新开始的：那一下不算位置，回到看钟 */
  const st = lastStep(e, now);
  if (st && st.i < e.agenda.length) return st.i;
  let at = -1;
  e.agenda.forEach((x, i) => { if (x.at <= now) at = i; });
  return at;
}
/* 这一段实际是什么时候开始的：按过「下一环节」的按那一刻，没按过的按计划的时刻 */
export function startOf(e, i) {
  const st = (e.steps || []).filter((x) => x.i === i).sort((a, b) => b.at - a.at)[0];
  return st ? st.at : e.agenda[i]?.at ?? e.start;
}
/* 某一刻（一条提问、一张照片、录音里的一句）落在哪一段：按各段实际开始的时刻算，第一段以前是 -1 */
export function segOf(e, ts) {
  let at = -1;
  e.agenda.forEach((_, i) => { if (startOf(e, i) <= ts) at = i; });
  return at;
}
/* 按「下一环节」该签哪一段：没开始签 0，开着签下一段；等于段数就是结束。没有议程的只能开始、结束 */
export function nextStep(e, now = Date.now()) {
  const i = nowIn(e, now);
  if (!["live", "due"].includes(phase(e, now))) return 0;
  return Math.min(i + 1, e.agenda.length);
}
/* 批量代为报名（名单页「直接加人」里贴一串名字）：逗号、顿号、分号、换行隔开，名字照写的比（不分大小写、两头空白不算）。
   candidates 是能加的人（和一个个加时列出来的一样），nameOf 给名字，going 是已经报了名的，room 是名单还能放几个。
   给回 { add: 要加的身份号, miss: [{ name, why }] }，why：none 没找到、many 重名（请单独加）、in 已报名、full 名单已满。写重的名字只算一次 */
export function matchNames(text, candidates, nameOf, going, room) {
  const add = [], miss = [], key = (s) => s.trim().toLowerCase();
  const names = [...new Map(String(text || "").split(/[,，、;；\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => [key(s), s])).values()];
  for (const name of names) {
    const hits = candidates.filter((who) => key(nameOf(who)) === key(name));
    if (!hits.length) miss.push({ name, why: "none" });
    else if (hits.length > 1) miss.push({ name, why: "many" });
    else if (going.has(hits[0]) || add.includes(hits[0])) miss.push({ name, why: "in" });
    else if (add.length >= room) miss.push({ name, why: "full" });
    else add.push(hits[0]);
  }
  return { add, miss };
}
export const hue = (id) => {
  if (/^[0-9a-f]{4}/.test(id)) return parseInt(id.slice(0, 4), 16) % 360;
  /* pol: a ref, not a fingerprint — the same sum of its characters, always the same hue */
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
};
/* 海报的底色（新建、编辑页的「选颜色」）：键写进 ev/event、ev/edit 的 tint，值是色相，照 hue 一样配成渐变；
   酒红（活动的图标色）、砖红、琥珀、橄榄、松绿、青、海蓝、紫 */
export const TINTS = { wine: 345, brick: 12, amber: 36, olive: 75, pine: 150, teal: 185, ocean: 212, plum: 272 };
/* 一场活动的海报色相：选了底色用它，没选照指纹算（旧的活动不变） */
export const hueOf = (e) => (e.tint && Object.hasOwn(TINTS, e.tint) ? TINTS[e.tint] : hue(e.id));
/* 海报的花纹（「换样式」）：键写进 ev/event、ev/edit 的 motif，画法在 events.css 的 .ev-poster[data-motif]。
   圆环是以前唯一的一种，没写的都是它 */
export const MOTIFS = ["rings", "stripes", "dots", "grid", "waves", "colonnade"];
export const motifOf = (e) => (MOTIFS.includes(e.motif) ? e.motif : "rings");
/* 随机一套底色和花纹：新建页一打开先给一套，「随机」再换 */
export const randomStyle = (pick = Math.random) => {
  const tints = Object.keys(TINTS);
  return { tint: tints[Math.floor(pick() * tints.length)], motif: MOTIFS[Math.floor(pick() * MOTIFS.length)] };
};

/* ---------- 城的日历上的几样整体的事（策展用） ---------- */
/* 地点的写法：去掉两头的空白、连着的空白并成一个、不分大小写，「集市边的剧场 」和「集市边的剧场」算同一个地方 */
export const placeKey = (p) => String(p || "").trim().replace(/\s+/g, " ").toLowerCase();
/* 在地图上找这个地点：地点只是一句字，没有坐标，就拿这句字去搜。写的是一个网址（线上的）就不给 */
export function mapLinks(p) {
  const q = String(p || "").trim().replace(/\s+/g, " ");
  if (!q || /^[a-z][\w+.-]*:\/\//i.test(q)) return [];
  const s = encodeURIComponent(q);
  return [{ name: "OpenStreetMap", href: "https://www.openstreetmap.org/search?query=" + s }, { name: "Google Maps", href: "https://www.google.com/maps/search/?api=1&query=" + s }];
}
/* 连上中继时该把我签的哪几条再贴一遍（策展的 repost；中继只在内存里转存，重启就空了）：
   通过、退回、指派只管那一场还没结束的——过去了的再贴也没人用得上；
   删除、恢复（polis/trash）连已经结束的那几场也要：删了就该处处不显示，而要删的多半是建错的、测试建的，到手时早就过去了，
   照「还没结束」那一条筛，第一次没发出去（当时没连上中继）就再也补不上，别人那里照旧列着。一场只贴我最新的那一条。
   world 要连删了的也给（events() 的 trashed: true），不然删了的那一场取不到。给回 [那一条记录, 那一场] */
export function resend(c, me, world, now = Date.now()) {
  const out = [];
  for (const r of [...(c.reviews || []), ...(c.leads || [])]) {
    if (r.by !== me) continue;
    const e = world.get(r.links[1]);
    if (e && !over(e, now)) out.push([r, e]);
  }
  const bin = new Map();
  for (const r of c.trash || []) {
    if (r.by !== me) continue;
    const was = bin.get(r.links[1]);
    if (!was || r.at > was.at || (r.at === was.at && r.id > was.id)) bin.set(r.links[1], r);
  }
  for (const [id, r] of bin) {
    const e = world.get(id);
    if (e) out.push([r, e]);
  }
  return out;
}
/* 主办们写过的地点：每个地方写过几次（同一个地方按 placeKey 算，名字取写得最多的那种），多的在前；收进来的不算。
   策展的「地点」一区用它：常用地点写着用过几次，不在常用地点里、写过两次以上的列出来，一键加进来 */
export function placeCounts(list) {
  const by = new Map();
  for (const e of list) {
    const k = placeKey(e.place);
    if (!k || e.src) continue;
    if (!by.has(k)) by.set(k, { n: 0, names: new Map() });
    const x = by.get(k), name = String(e.place).trim().replace(/\s+/g, " ");
    x.n++;
    x.names.set(name, (x.names.get(name) || 0) + 1);
  }
  return [...by.entries()].map(([key, x]) => ({ key, n: x.n, name: [...x.names.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0] }))
    .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
}
/* 复制成下一场（#373）：照上一场写新一场的 ev/event 的 body，再给要签的 ev/hosts 的整份名单（没有其他主办是 null）。
   标题、介绍、地点、出现在哪里、所属城、封面、底色、计划人数、审批、标签照旧，议程跟着新的开始时刻挪；
   不带直接加的人、报名、审核、纪念章、外部来源、代建的主办：复制的人（me）是首位主办，要城里审的照样先等审。
   议程这些都写在 ev/event 里（apply 认），一条就是一整场；其他主办只能另签 ev/hosts（ev/event 的 body 不认 hosts） */
export function copyOf(like, { start, end, tz }, me) {
  const d = start - like.start, others = like.hosts.filter((x) => x !== me);
  const body = { title: like.title, about: like.about, place: like.place, start, end, tz, scope: like.scope,
    ...(like.polis ? { polis: like.polis } : {}),
    ...(like.agenda.length ? { agenda: like.agenda.map((a) => ({ ...a, at: a.at + d })) } : {}),
    ...(like.cover ? { cover: like.cover } : {}),
    ...(like.tint ? { tint: like.tint } : {}),
    ...(like.motif ? { motif: like.motif } : {}),
    ...(like.plan !== null ? { plan: like.plan } : {}),
    ...(like.approve ? { approve: true } : {}),
    ...(like.tags.length ? { tags: like.tags } : {}) };
  return { body, hosts: others.length ? [me, ...others] : null };
}
/* 复制的默认时间：原来那一场之后、now 之后最近的同一个星期几，按这一场的时区保持当地钟点（跨夏令时也不变） */
export function weekOn(e, now = Date.now()) {
  const [day, hhmm] = inputValue(e.start, e.tz).split("T"), [y, m, d] = day.split("-").map(Number);
  for (let k = 1; ; k++) {
    const s = zoned(new Date(Date.UTC(y, m - 1, d + 7 * k)).toISOString().slice(0, 10) + "T" + hhmm, e.tz);
    if (s > now) return s;
  }
}
