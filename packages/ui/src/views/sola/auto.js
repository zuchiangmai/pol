/* Social Layer 的自动收入（设计见 SOCIAL-LAYER.md「自动收入」）：开启、停止的两张纸和签的几条。
   开启：问服务器要它握着的那把钥匙的身份号（server/solaauto.py），签一条授权 polis/sola（指着城和这把钥匙，lib/solaauto.js）发到城，
   再把这一条连同开启的人能审这座城的凭证交给服务器（它发到这一场、公告栏时带上），服务器马上收一轮。
   停止：再签一条 { group, on: false } 的 polis/sola，订着照旧，以前收的都留着。
   签名、发出去、问服务器的几样由 index.js 交进来（autoParts），这里不另起一套 */
import { esc } from "../../lib/ui.js";
import { events as eventsOf, wall, localTz, mdLabel } from "../../lib/ev.js";
import { API, FROM, upcoming, between, dayOf } from "../../lib/sola.js";
import { GRANT, grants, wanted } from "../../lib/solaauto.js";
import { domain } from "../../lib/i18n.js";

const t = domain("sola");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const todayKey = () => wall(Date.now(), localTz()).key;
const wallOf = (k) => ({ y: +k.slice(0, 4), mo: +k.slice(5, 7), d: +k.slice(8, 10) });
export const sinceLabel = (k) => mdLabel(wallOf(k));

/* 组的活动标签（那边 GET /groups/<编号> 的 event_tag_list，2026-11 查的）。取不到就是没有，界面只剩「全部」 */
async function tagsOf(gid) {
  try {
    const r = await fetch(API + "/groups/" + encodeURIComponent(gid), { headers: { accept: "application/json" } });
    const j = await r.json(), g = j?.data && !Array.isArray(j.data) ? j.data : j;
    return Array.isArray(g?.event_tag_list) ? g.event_tag_list.filter((x) => typeof x === "string" && x.length <= 60).slice(0, 40) : [];
  } catch (e) { return []; }
}

export function autoParts({ os, sign, ask, need, card, rec, uniq, spread, changed, cityMap, skips }) {
  const all = () => eventsOf(os.query, { cities: cityMap(), trashed: true });
  /* 这座城每个组最新的那一条授权（开着的 auto 不是 null）：组的编号 → Grant */
  const autos = (cid) => { const c = cityMap().get(cid); return new Map(c ? [...grants(c)].map(([gid, list]) => [gid, list[list.length - 1]]) : []); };
  /* 这座城收进来的（删了的也算）：那边的编号 → 这边的一场 */
  const takenOf = (cid) => new Map([...all().values()].filter((e) => e.polis === cid && e.src?.from === FROM).map((e) => [e.src.id, e]));

  /* 新的一条授权指着这个组上一条（links 的最后一项）：签的时刻不早于它（kernel/facts-core.js 的 append），
     开启的人那台设备的钟快一些，别的设备随后签的「关掉」也排在它后面 */
  const prev = (c, f) => { const g = autos(c.id).get(f.group.id); return g ? [g.id] : []; };
  async function autoOn(c, f, { since, tags, weekly }) {
    const j = await need().agent(await ask({ polis: c.id }));
    const body = { group: f.group, on: true, key: j.id, since, weekly, tags, ...(j.host ? { host: j.host } : {}) };
    const x = await os.append(GRANT, body, [c.id, j.id, ...prev(c, f)]);
    const recs = uniq([...card(c.id, "review"), rec(x.id)]);
    await spread(c.id, null, recs);
    changed();
    await need().auto(await ask({ polis: c.id, gid: f.group.id, proof: recs }));
  }
  const autoOff = (c, f) => sign(GRANT, { group: f.group, on: false }, [c.id, ...prev(c, f)], c.id, null, "review");
  /* 取消订阅：开着（或者开启的人卸任了、还留着）的授权先关掉，不留一条看不见的授权 */
  async function unfollow(c, f) {
    if (autos(c.id).get(f.group.id)?.auto) await autoOff(c, f);
    await sign("sola/follow", { group: f.group, on: false }, [c.id], c.id, null, "review");
  }

  /* 开启（也是改设置、卸任以后重新开启）：起始日期默认今天，范围全部或几个标签，每周重复的收不收；底下写现在符合几场 */
  const autoSheet = (c, f) => os.sheet(`<h2 class="sl-sheet-t">${esc(t("自动收入 · {group}", { group: f.group.nickname }))}</h2>
      <label class="ev-lab">${t("起始日期")}<input class="field" data-since type="date" value="${esc(autos(c.id).get(f.group.id)?.auto?.since || todayKey())}"></label>
      <div class="sl-af"><span class="ev-lab">${t("范围")}</span>
        <div class="sl-seg" role="radiogroup" aria-label="${esc(t("范围"))}"><button type="button" role="radio" data-scope="all">${t("全部", { $ctx: "范围：组里的全部活动" })}</button><button type="button" role="radio" data-scope="tags">${t("按标签")}</button></div>
        <div class="sl-chips" data-tags hidden></div></div>
      <div class="sl-arow"><span class="grow">${t("每周重复的活动")}</span><button type="button" role="switch" class="sl-switch" data-weekly aria-label="${esc(t("每周重复的活动"))}"><i></i></button></div>
      <p class="sl-an" data-n aria-live="polite"></p>
      <p class="meta">${esc(t("收入的活动进入 {city} 的日历；Social Layer 上的修改、取消随之同步", { city: c.name, $key: true }))}</p>
      <p class="meta">${esc(t("此服务器代你签名，你卸任后自动停止", { $key: true }))}</p>
      <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("开启", { $ctx: "按钮：开启自动收入" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="say bad" data-err></p>`,
  (box, close) => {
    const $ = (s) => box.querySelector(s), err = (m) => { $("[data-err]").textContent = m; };
    const g = autos(c.id).get(f.group.id), was = g?.auto ? g : null;
    const st = { tags: [...(was ? was.tags : [])], weekly: was ? was.auto.weekly : true, scope: was?.tags.length ? "tags" : "all", list: null };
    const draw = () => {
      for (const b of box.querySelectorAll("[data-scope]")) { b.setAttribute("aria-checked", String(b.dataset.scope === st.scope)); b.classList.toggle("on", b.dataset.scope === st.scope); }
      $("[data-tags]").hidden = st.scope !== "tags";
      for (const b of box.querySelectorAll("[data-tag]")) b.setAttribute("aria-pressed", String(st.tags.includes(b.dataset.tag)));
      const w = $("[data-weekly]");
      w.setAttribute("aria-checked", String(st.weekly));
      w.classList.toggle("on", st.weekly);
      const since = $("[data-since]").value, n = $("[data-n]");
      if (st.list === undefined) n.textContent = t("正在读取");
      else if (st.list === null || !DAY.test(since)) n.textContent = "";
      else {
        const taken = takenOf(c.id), skip = skips(c.id), auto = { since, weekly: st.weekly };
        const k = st.list.filter((x) => !taken.has(x.id) && !skip.has(x.id) && wanted(x, auto, dayOf(x))).length;
        n.textContent = t("符合 {n} 场 · 之后新增的一并收入", { n: k });
      }
    };
    /* 现在符合几场：读那边接下来的（只要选了的标签）；起始日期在今天以前的，再加起始日期到今天那一段（和服务器收的一样，前后各多一天）。
       按起始日期、每周重复数一数，同一场只算一次。读不到就不写 */
    let asked = 0;
    const shift = (k, n) => new Date(Date.parse(k + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
    const count = async () => {
      const mine = ++asked, tags = st.scope === "tags" ? st.tags : [], since = $("[data-since]").value, today = todayKey();
      st.list = undefined;
      draw();
      const flat = (r) => (Array.isArray(r) ? r : r?.events || []);
      try {
        const lists = await Promise.all([upcoming(f.group.id, { tags }), DAY.test(since) && since < today ? between(f.group.id, shift(since, -1), shift(today, 1), { tags }) : []]);
        if (mine === asked) st.list = [...new Map(lists.flatMap(flat).map((x) => [x.id, x])).values()];
      } catch (e) { if (mine === asked) st.list = null; }
      if (mine === asked) draw();
    };
    tagsOf(f.group.id).then((tags) => {
      const all = [...new Set([...st.tags, ...tags])];
      $("[data-tags]").innerHTML = all.map((x) => `<button type="button" class="sl-chip" data-tag="${esc(x)}" aria-pressed="false">${esc(x)}</button>`).join("");
      for (const b of box.querySelectorAll("[data-tag]")) b.onclick = () => { const x = b.dataset.tag; st.tags = st.tags.includes(x) ? st.tags.filter((y) => y !== x) : [...st.tags, x].slice(0, 8); count(); };
      if (!all.length) for (const b of box.querySelectorAll("[data-scope=tags]")) b.hidden = true;
      draw();
    });
    for (const b of box.querySelectorAll("[data-scope]")) b.onclick = () => { st.scope = b.dataset.scope; count(); };
    $("[data-weekly]").onclick = () => { st.weekly = !st.weekly; draw(); };
    $("[data-since]").onchange = count;
    count();
    const yes = $("[data-yes]");
    yes.onclick = async () => {
      const since = $("[data-since]").value, tags = st.scope === "tags" ? st.tags : [];
      if (!DAY.test(since)) return err(t("请先填写起始日期"));
      if (st.scope === "tags" && !tags.length) return err(t("请先选择标签"));
      yes.disabled = true;
      try { await autoOn(c, f, { since, tags, weekly: st.weekly }); close(); } catch (x) { yes.disabled = false; err(x.message); }
    };
  });

  /* 停止：写明收进来的留着 */
  const stopSheet = (c, f, n) => os.sheet(`<h2 class="sl-sheet-t">${esc(t("停止自动收入？"))}</h2>
      <p class="meta">${esc(t("已收入的 {n} 场保留在日历中", { n }))}</p>
      <div class="links" style="margin-top:14px"><button class="btn danger" data-yes>${t("停止", { $ctx: "按钮：停止自动收入" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
  (box, close) => {
    const yes = box.querySelector("[data-yes]");
    yes.onclick = async () => {
      yes.disabled = true;
      try { await autoOff(c, f); close(); } catch (x) { yes.disabled = false; box.querySelector("[data-err]").textContent = x.message; }
    };
  });

  /* 删了的那一场放回来（和策展的「恢复」一样签 polis/trash { on: false }） */
  const restore = (c, e) => sign("polis/trash", { on: false }, [c.id, e.id], c.id, e, "review");
  /* 收进来以后删了的：那边的编号 → 这边的一场 */
  const binned = (cid) => new Map([...takenOf(cid)].filter(([, e]) => e.trash));

  return { autos, autoOn, autoOff, unfollow, autoSheet, stopSheet, restore, binned };
}
