import { isSteward, oneVote, seatState, enrollsOf } from "./lib/polis.js";

/* pol: the app folds the city from its chain (EmbassyCity, @pol/app-kit/views/embassy); this file only lays it out.
   大使馆的几张表，都从 lib/polis.js 的 cities() 算出的一座城来：居民（谁、什么时候、怎么进来的）、谱系（谁带进来的谁）、
   入城的管线（待审、待领取、落脚）、授权（邀请人、策展人各做了多少）、城志（签过名的操作按时间排）。
   纯函数，不碰界面；名字、文案由 view.jsx 按语言排。 */

export const DAY = 864e5;

/* 这个人最早的那条准入（同一个人可能被准入过几次，比如先凭链接进来、后来又领了给他办的待领签证） */
function firstAdmits(c) {
  const first = new Map();
  for (const a of c.admits) {
    const who = a.links[2], had = first.get(who);
    if (!had || a.at < had.at) first.set(who, a);
  }
  return first;
}

/* 怎么进来的：建城的人；凭待领签证、凭邀请链接（by 是开这张邀请的人）；申请以后被准入（by 是准入的人）；
   更换身份换来的（rekey：from 是旧身份，by 是签更换的协调者） */
export function viaOf(c, a) {
  if (!a) return { kind: "found", by: c.founder };
  if (a.type === "polis/rekey") return { kind: "rekey", by: a.by, from: a.links[3] };
  const inv = c.invites.find((i) => i.key === a.by);
  if (inv) return { kind: inv.name ? "visa" : "link", by: inv.by, name: inv.name };
  return { kind: "join", by: a.by };
}

/* 居民一行一个：身份号、角色（协调者，建城的人也是）、是不是策展人、邀请人、来的时间、怎么进来的。
   更换身份换来的：来的时间接着旧身份的（一路追到最早那个身份），谱系也挂在带旧身份进来的人下面（up） */
export function residents(c) {
  const first = firstAdmits(c);
  const root = (id) => { let a = first.get(id); for (let i = 0; i < 16 && a?.type === "polis/rekey"; i++) a = first.get(a.links[3]) || null; return a; };
  return [...c.members].map((id) => {
    const a = first.get(id), via = viaOf(c, a), r = via.kind === "rekey" ? root(id) : a;
    return { id, role: isSteward(c, id) ? "coord" : "", one: oneVote(c, id), curator: c.curators.has(id), inviter: c.inviters.has(id), at: r ? r.at : c.at, via, admit: a || null,
      ...(via.kind === "rekey" ? { up: viaOf(c, r).by } : {}) };
  });
}

/* 谱系：每位居民挂在带他进来的那个人下面——凭邀请链接、待领签证进来的挂在开这张邀请的人下面，申请以后被准入的挂在准入的协调者下面，
   建城的人在最上面。返回 { up: 谁 → 上一位, kids: 谁 → [下面的几位]（新的在前）}。上一位不是居民（比如任命前就开过邀请、后来又不是了）照样挂着 */
export function lineage(c) {
  const up = new Map(), kids = new Map();
  for (const p of residents(c)) {
    const by = p.via.kind === "rekey" ? p.up : p.via.by;
    if (p.via.kind === "found" || !by || by === p.id) continue;
    up.set(p.id, by);
    if (!kids.has(by)) kids.set(by, []);
    kids.get(by).push(p);
  }
  for (const xs of kids.values()) xs.sort((a, b) => b.at - a.at);
  return { up, kids };
}
/* 一个人下面一共几位（往下数到底，绕回来的不重复数） */
export function branchSize(tree, who) {
  const seen = new Set([who]), todo = [who];
  while (todo.length) for (const p of tree.kids.get(todo.pop()) || []) if (!seen.has(p.id)) { seen.add(p.id); todo.push(p.id); }
  return seen.size - 1;
}
/* 往上一路到建城的人：[最上面的…, 上一位] */
export function ancestors(tree, who) {
  const out = [], seen = new Set([who]);
  for (let x = tree.up.get(who); x && !seen.has(x); x = tree.up.get(x)) { seen.add(x); out.unshift(x); }
  return out;
}

/* 一个人在这座城里的几样事实（提名、任命前确认时看）：入城几天、怎么进来的、现在的角色、经他入城的有几位。不是居民返回 null。
   要查很多人（挑人的纸）用 peopleOf，居民和谱系只算一遍 */
export function peopleOf(c, now = Date.now()) {
  const tree = lineage(c);
  return new Map(residents(c).map((p) => [p.id, { ...p, days: Math.max(0, Math.floor((now - p.at) / DAY)), brought: branchSize(tree, p.id) }]));
}
export const personOf = (c, who, now = Date.now()) => peopleOf(c, now).get(who) || null;

/* 入城的管线：几种来源汇成三段——
   review 待审：入城的申请（kind: join）和驻留申请（kind: enroll）；
   claim 待领取：还空着的待领签证（kind: seat）、还能用的邀请链接（kind: link）；
   settle 落脚：入城 SETTLE 天以内的居民，新的在前。
   source 是给人筛的来源：join、enroll、seat、link，落脚的照他怎么进来的写（found、join、visa、link） */
export const SETTLE = 30;
export function pipeline(c, now = Date.now()) {
  const review = [
    ...c.pending.map((j) => ({ kind: "join", source: "join", id: j.id, who: j.by, at: j.at, j })),
    ...[...c.programs.values()].flatMap((p) => enrollsOf(p).filter((x) => x.state === "wait").map((x) => ({ kind: "enroll", source: "enroll", id: x.e.id, who: x.who, at: x.e.at, p, x }))),
  ].sort((a, b) => a.at - b.at);
  const claim = [
    ...c.invites.filter((i) => i.name && seatState(i, now) === "open").map((inv) => ({ kind: "seat", source: "seat", id: inv.id, at: inv.at, inv })),
    ...c.invites.filter((i) => !i.name && linkLive(i, now)).map((inv) => ({ kind: "link", source: "link", id: inv.id, at: inv.at, inv })),
  ].sort((a, b) => b.at - a.at);
  const settle = residents(c).filter((p) => p.via.kind !== "found" && p.via.kind !== "rekey" && now - p.at < SETTLE * DAY).sort((a, b) => b.at - a.at)
    .map((p) => ({ kind: "settle", source: p.via.kind, id: p.id, who: p.id, at: p.at, p }));
  return { review, claim, settle };
}

/* 授权：邀请人、策展人各一张表，写着谁、什么时候起、谁任命的、做了多少——
   邀请人：开的邀请（链接和待领签证）、还能用的链接、凭他的邀请进来几位；策展人：近 30 天通过、退回了几场 */
export function grants(c, now = Date.now()) {
  const since = (log, who) => (log.get(who) || []).filter((x) => x.on).pop() || null;
  const people = residents(c);
  const inviters = [...c.inviters].map((who) => {
    const x = since(c.inviterLog, who), mine = c.invites.filter((i) => i.by === who);
    return { who, at: x?.at || 0, by: x?.by || "", invites: mine.length, live: mine.filter((i) => !i.name && linkLive(i, now)).length,
      brought: people.filter((p) => (p.via.kind === "link" || p.via.kind === "visa") && p.via.by === who).length };
  }).sort((a, b) => a.at - b.at);
  const curators = [...c.curators].map((who) => {
    const x = since(c.curatorLog, who);
    return { who, at: x?.at || 0, by: x?.by || "", reviewed: c.reviews.filter((r) => r.by === who && now - r.at < 30 * DAY).length };
  }).sort((a, b) => a.at - b.at);
  return { inviters, curators };
}

/* pol: the city's log is worked out by the app from the chain (market/embassy city.ts) and handed over as api.log(c). */

/* 一张邀请链接还能不能用 */
export const linkLive = (inv, now = Date.now()) => !inv.revoked && inv.until >= now && inv.used.length < inv.n;

/* 名单导出成 CSV：Excel、Numbers 都认（前面加 BOM，中文不乱） */
export function toCsv(rows) {
  const cell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return "﻿" + rows.map((r) => r.map(cell).join(",")).join("\n");
}
