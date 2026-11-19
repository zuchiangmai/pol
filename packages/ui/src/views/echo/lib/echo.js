/* 回声：一场活动在城里、城外激起的回响，画成一座半圆剧场（设计见 EVENTS.md「回声」）。
   台在底边正中，第一排坐着签到了的人（空座是报了名没来的）；越往外越晚：开始前、当天、第 1–3 天、第 4–7 天、之后；
   一格一格是在哪，按内容的样子分（中文、英文平台都归得进去）：城里、短帖、图文、视频、文章与论坛、网页；每个点是一条提到这一场的内容，
   颜色是谁（城里、主办发的、城外的人、媒体和机构、听不清），大小是它在平台上的互动（不到一百、上百、上千）。
   这里只有纯函数：条目 → 位置，记录 → 城里的回声，条目 → 几个数。谁来算、画多大，都是同一张图（test/echo.test.mjs）。 */
import { wall, tally } from "./ev.js";

const DAY = 864e5;
/* 扇区的次序，从左到右。城里的挨着台的左边，网页在最右 */
export const WEDGES = ["city", "posts", "notes", "video", "talk", "web"];
/* 平台 → 扇区。服务器（server/echo.py）给每条写 pf：它从哪个平台来 */
const WEDGE_OF = { city: "city", weibo: "posts", x: "posts", bsky: "posts", masto: "posts", facebook: "posts", xhs: "notes", instagram: "notes",
  douyin: "video", tiktok: "video", bili: "video", youtube: "video", kuaishou: "video", wx: "talk", zhihu: "talk", toutiao: "talk", reddit: "talk", hn: "talk", news: "web", web: "web" };
export const wedgeOf = (pf) => WEDGE_OF[pf] || "posts";
/* 一圈一圈：开始前、当天、第 1–3 天、第 4–7 天、之后；不知道哪天的（网页常常没写日期，day 是 null）放在最外圈 */
export const ROWS = 5;
export const rowOf = (day) => (day == null ? 4 : day < 0 ? 0 : day === 0 ? 1 : day <= 3 ? 2 : day <= 7 ? 3 : 4);
/* 点的大小按平台上的互动：不到一百、上百、上千 */
export const sizeOf = (eng) => (eng >= 1000 ? "l" : eng >= 100 ? "m" : "s");
/* 比较、「截至」都按第几天：活动开始那天（按活动的时区）是第 0 天 */
export function dayOf(at, e) {
  const a = wall(at, e.tz), b = wall(e.start, e.tz);
  return Math.round((Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d)) / DAY);
}

/* 一条回声算成谁：服务器判过的（ai）、协调者判过的（human，盖过 ai）；听不清的另算。
   返回 "" 就是不算（判了不是） */
export function whoOf(it) {
  const v = it.human || it.ai;
  if (v === "n") return "";
  if (v !== "y") return "unsure";
  return it.own ? "own" : it.org ? "org" : "person";
}

/* 城里的回声：不花钱，从档案馆的记录里数（lib/arc.js 的 archive 算出来的 w）。
   - 这一场频道里的素材，被居民连进了别的频道；
   - 居民评论这一场频道里的素材；
   - 这一场整场放进了城的集合。
   主办和记录员自己在这一场里放素材不算回声（那是「留下」），算的是别人接着传 */
export function cityEchoes(w, e) {
  const c = w.chans.get(e.id);
  if (!c) return [];
  const city = e.polis ? w.cities.get(e.polis) : null;
  const resident = (who) => !city || city.members.has(who);
  const mine = new Set(c.list.filter((x) => x.block).map((x) => x.block));
  const out = [];
  for (const id of mine) {
    const b = w.blocks.get(id);
    if (!b || (b.state && b.state !== "open") || b.private) continue;
    for (const x of b.in) if (x.chan !== c.id && resident(x.by)) out.push({ id: "c:" + x.chan + ":" + id, pf: "city", kind: "connect", at: x.at, by: x.by, href: "/archive/c/" + x.chan });
    for (const r of w.comments.get(id) || []) if (resident(r.by)) out.push({ id: "m:" + r.id, pf: "city", kind: "comment", at: r.at, by: r.by, href: "/archive/b/" + id });
  }
  for (const x of c.in) if (w.chans.get(x.chan)?.kind === "set") out.push({ id: "s:" + x.chan, pf: "city", kind: "set", at: x.at, by: x.by, href: "/archive/c/" + x.chan });
  return out.map((x) => ({ ...x, city: true, ai: "y", eng: 0 }));
}

/* 所有要画的点：城里的加上服务器听到的，每条定好扇区、第几天、谁、多大；判了不是的去掉 */
export function points(e, city, heard) {
  return [...city, ...heard].map((it) => {
    const who = it.city ? "city" : whoOf(it);
    return who ? { ...it, w: wedgeOf(it.city ? "city" : it.pf), day: it.at ? dayOf(it.at, e) : null, who, size: sizeOf(it.eng || 0) } : null;
  }).filter(Boolean);
}

/* 剧场：各样东西的位置。o：cx cy（台心）、rows（五圈的半径）、seat（第一排的半径、座位数、坐了几个、座位大小）、
   sizes（三档点的直径）、labelR（扇区名写在多远，0 不写）、sepIn sepOut（分隔线从哪到哪，0 不画）、
   unheard（城外还没听：只有城里一格和一大块空着的「城外」）。
   扇区宽窄按条数，太少的至少 minSpan 度；同一格里的点按时间排开，不随机：同一批东西谁画都一样 */
export function stands(pts, o) {
  const names = o.unheard ? ["city", "out"] : WEDGES;
  let spans;
  if (o.unheard) spans = [40, 136];
  else {
    const counts = names.map((k) => pts.filter((p) => p.w === k).length);
    const tot = counts.reduce((a, b) => a + b, 0);
    if (!tot) spans = names.map((_, i) => (i === 0 ? 40 : 136 / (names.length - 1)));
    else {
      const SPAN = 176, MIN = o.minSpan ?? 14;
      const raw = counts.map((n) => (n / tot) * SPAN);
      const fixed = raw.map((v) => v > 0 && v < MIN);
      const nFixed = fixed.filter(Boolean).length;
      const rest = raw.reduce((a, v, i) => a + (fixed[i] ? 0 : v), 0) || 1;
      spans = raw.map((v, i) => (v === 0 ? 0 : fixed[i] ? MIN : (v / rest) * (SPAN - nFixed * MIN)));
    }
  }
  let a = 178;
  const ang = spans.map((sp) => { const r = [a, a - sp]; a -= sp; return r; });
  const rad = (d) => (d * Math.PI) / 180;
  const at = (r, deg) => [o.cx + r * Math.cos(rad(deg)), o.cy - r * Math.sin(rad(deg))];
  const dots = [];
  names.forEach((k, i) => {
    const [a0, a1] = ang[i];
    if (a0 === a1) return;
    for (let ri = 0; ri < o.rows.length; ri++) {
      const cell = pts.filter((p) => p.w === k && rowOf(p.day) === ri).sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1));
      const pad = Math.min(2.5, (a0 - a1) / 5);
      cell.forEach((p, j) => {
        const deg = a0 - pad - ((j + 0.5) / cell.length) * (a0 - a1 - 2 * pad);
        const [x, y] = at(o.rows[ri], deg), d = o.sizes[p.size];
        dots.push({ p, x, y, d });
      });
    }
  });
  const seps = [];
  if (o.sepOut) for (let i = 0; i < ang.length - 1; i++) if (spans[i] > 0 && spans.slice(i + 1).some((x) => x > 0)) seps.push(ang[i][1]);
  const labels = o.labelR ? names.map((k, i) => { const [a0, a1] = ang[i]; if (a0 === a1) return null; const [x, y] = at(o.labelR, (a0 + a1) / 2); return { k, x, y }; }).filter(Boolean) : [];
  /* 第一排：从正中往两边坐满 */
  const n = o.seat.n, degOf = (k) => 178 - ((k + 0.5) / n) * 176;
  const order = Array.from({ length: n }, (_, k) => k).sort((x, y) => Math.abs(degOf(x) - 90) - Math.abs(degOf(y) - 90));
  const filled = new Set(order.slice(0, o.seat.fill));
  const seats = Array.from({ length: n }, (_, k) => { const [x, y] = at(o.seat.r, degOf(k)); return { x, y, on: filled.has(k) }; });
  return { dots, seps, labels, seats, rows: o.rows };
}

/* 第一排坐几个：座位 = 报名的 + 没报名就签到的；坐着的 = 有效签到（扫码、手动、旧的已签收，按身份去重，数法同活动折叠的 tally）。
   多了就按比例缩成 max 个座位。came 是签到人数，分 scan、manual；walk 是临时到场：签了到、开始那一刻还没报名的；
   rate 是签到率，分母 registered 是开始那一刻已报名的（后来取消了的也算），界面上签到率旁边的「报名」写的就是它 */
export function seatsOf(e, max = 60) {
  const t = tally(e);
  let all = 0;
  for (const p of e.people.values()) if (p.status === "checked" || p.signup === "going") all++;
  const came = t.checked, base = { all, came, walk: t.walkIn, scan: t.scan, manual: t.manual, registered: t.registered, rate: t.rate, absent: all - came };
  if (all <= max) return { n: all, fill: came, ...base };
  return { n: max, fill: Math.round((came / all) * max), ...base };
}

/* 影响力的几个数，都能数出来、不估：
   - 网上（主办自己的号不算）：提及条数、作者（去重）、平台数、互动（赞评转藏加起来）、浏览（只加平台公开了数的，另记几条有数）、
     媒体和机构（去重的名字）、哪一天最多、哪个平台最多、开始后 7 天以内的占几成、最高的一条占互动几成；
   - 城内：居民连进自己频道、评论、整场放进集合，各几次；
   - 主办发的、待确认的各几条 */
export function summary(pts, e) {
  const out = pts.filter((p) => p.who === "person" || p.who === "org");
  const authors = new Set(out.map((p) => p.pf + ":" + (p.author || p.id)));
  const eng = out.reduce((s, p) => s + (p.eng || 0), 0);
  const seen = out.filter((p) => p.views > 0), views = seen.reduce((s, p) => s + p.views, 0);
  const orgs = [...new Set(out.filter((p) => p.who === "org").map((p) => p.author || p.pf))];
  const loudest = out.slice().sort((a, b) => (b.eng || 0) - (a.eng || 0))[0] || null;
  const byDay = new Map(), byWedge = new Map();
  for (const p of out) { byDay.set(p.day, (byDay.get(p.day) || 0) + 1); byWedge.set(p.w, (byWedge.get(p.w) || 0) + 1); }
  const peak = [...byDay].filter(([d]) => d != null && d >= 0).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] || null;
  const top = [...byWedge].sort((a, b) => b[1] - a[1])[0] || null;
  const city = pts.filter((p) => p.who === "city"), kind = (k) => city.filter((p) => p.kind === k).length;
  return {
    authors: authors.size, items: out.length, eng, views, viewsN: seen.length, orgs, platforms: new Set(out.map((p) => p.pf)).size,
    week: out.length ? out.filter((p) => p.day != null && p.day <= 7).length / out.length : 0,
    own: pts.filter((p) => p.who === "own").length,
    city: city.length, connects: kind("connect"), comments: kind("comment"), sets: kind("set"), unsure: pts.filter((p) => p.who === "unsure").length,
    share: eng && loudest ? (loudest.eng || 0) / eng : 0, loudest, peakDay: peak ? peak[0] : null, topWedge: top ? top[0] : null,
    upTo: e ? Math.max(...pts.map((p) => p.day), 0) : 0,
  };
}

/* 同类里排第几（1 起），和中位数。vals 是同类每一场的值（含这一场） */
export function rankOf(v, vals) {
  const s = vals.slice().sort((a, b) => b - a);
  return s.indexOf(v) + 1;
}
export function median(vals) {
  const s = vals.slice().sort((a, b) => a - b);
  if (!s.length) return 0;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* 听什么：活动的名字，冒号后面那半句（「城邦夜谈：身份怎么带走」→「身份怎么带走」），第几期的写法。协调者可以删、可以加 */
/* 系列名（同城别的场标题里也有）不单拿出来听，听到的多半是别的场 */
export function termsOf(e, others = []) {
  const title = String(e.title || "").trim();
  const out = [title];
  const shared = (x) => others.some((o) => o.id !== e.id && String(o.title || "").includes(x));
  const cut = title.split(/[：:｜|—–-]/).map((x) => x.trim()).filter((x) => x.length >= 3 && x !== title && !shared(x));
  out.push(...cut);
  return [...new Set(out.filter(Boolean))].slice(0, 6);
}
/* 太常见的名字：只有两三个字、或者整个是常见的活动类型（读书会、分享会……），要再加一个限定词 */
const COMMON = /^(读书会|分享会|夜谈|讲座|工作坊|沙龙|市集|聚会|茶话会|开放日|观影会|见面会|meetup|workshop|talk)$/i;
export const tooCommon = (term) => term.trim().length <= 3 || COMMON.test(term.trim());
/* 默认听多久：开始前 14 天到开始后 30 天 */
export const windowOf = (e) => [e.start - 14 * DAY, e.start + 31 * DAY];
