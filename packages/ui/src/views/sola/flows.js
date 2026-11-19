/* The view's side of V0.2's src/apps/sola/index.js: the sheets it slid up (connect with an email and a code, pick a
   group, disconnect, follow a group, match an account to a resident), reading Social Layer's public interface
   (groups, events: V0.2 read it from the page too, not through its server), and the toasts after a step.
   The sheets' HTML, buttons and words are V0.2's as they were. What they read and sign is the app's `api`
   (market/sola, packages/app-kit/src/views/sola.ts); the steps that need the city's login (code, login, logout,
   retry) go through the city's Social Layer service, and say where V0.2 said what went wrong when it is not run or
   refuses; the automatic intake has no job on pol's host and says so.
   flowsOf(os, api) answers V0.2's whole api: the app's, with these added on top. */
import { useMemo } from "react";
import { esc, sigil } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";
import { hereOrigin, shownHost } from "../../v02/lib/address.js";
import { group as groupInfo, searchGroups, accountGroups, event as slEvent } from "./lib/sola.js";
import { autoParts } from "./auto.js";

const t = domain("sola");
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export function flowsOf(os, api) {
  const bind = (cid) => api.bind(cid);
  const manages = (cid) => api.manages(cid);

  /* 这一场马上再试（不带场地发也经它） */
  async function retry(e, novenue = false) {
    await api.retry(e, novenue);
    os.toast(t("已重新提交"));
  }

  /* ---------- 连上：协调者交邮箱 → 验证码 → 挑一个组（签 sola/bind）；凭证只到服务器 ---------- */
  const connect = (c, { regroup = false } = {}) => {
    if (!manages(c.id)) return os.toast(t("仅协调者可连接 Social Layer"), true);
    /* 只换组不重新登录：凭证还在原来那台服务器上，via 照旧指着它（server/sola.py 的 owns）。
       列哪个账号的组：这台服务器上存着凭证的那个（重新连接换了账号、还没挑组时，它比最新的 sola/bind 准），问不到用 sola/bind 的 */
    /* 还没签过 sola/bind：via 写这台服务器登录时记下的域名，不写页面的——同一台服务器有两个域名，在 A 登录、到 B 挑组也对得上 */
    const st = api.status(c.id), held = st?.account;
    if (regroup) return pickGroup(c, held?.id ? held : bind(c.id)?.account || null, bind(c.id)?.via || (st?.host ? new URL(hereOrigin()).protocol + "//" + st.host : hereOrigin()));
    os.sheet(`<h2 class="sl-sheet-t">${t("连接 Social Layer")}</h2>
      <label class="ev-lab">${t("邮箱")}<input class="field" data-email type="email" autocomplete="email" placeholder="${t("本城专用邮箱")}"></label>
      <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("发送验证码")}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${esc(t("Social Layer 将向此邮箱发送验证码", { $key: true }))}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      const yes = box.querySelector("[data-yes]"), err = (m) => { box.querySelector("[data-err]").textContent = m; };
      yes.onclick = async () => {
        const email = box.querySelector("[data-email]").value.trim();
        if (!EMAIL.test(email)) return err(t("邮箱格式不正确"));
        yes.disabled = true;
        try { await api.requestCode(c, email); close(); codeSheet(c, email); } catch (x) { yes.disabled = false; err(x.message); }
      };
      box.querySelector("[data-email]").focus();
    });
  };
  const codeSheet = (c, email) => os.sheet(`<h2 class="sl-sheet-t">${t("验证码")}</h2><p class="meta">${esc(t("已发送至 {email}", { email }))}</p>
      <input class="field sl-code" data-code inputmode="numeric" autocomplete="one-time-code" maxlength="12" aria-label="${t("验证码")}">
      <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("连接", { $ctx: "按钮：用验证码连接 Social Layer" })}</button><button class="link" data-again>${t("重新发送")}</button></div>
      <p class="meta">${esc(t("登录凭证保存在 {host}，仅用于发送 {city} 的活动", { host: shownHost(), city: c.name, $key: true }))}</p><p class="say bad" data-err></p>`,
  (box, close) => {
    const yes = box.querySelector("[data-yes]"), err = (m) => { box.querySelector("[data-err]").textContent = m; };
    yes.onclick = async () => {
      const code = box.querySelector("[data-code]").value.trim();
      if (!/^\w{4,12}$/.test(code)) return err(t("验证码格式不正确"));
      yes.disabled = true;
      try { const j = await api.login(c, email, code); close(); pickGroup(c, j.account || null); } catch (x) { yes.disabled = false; err(x.message); }
    };
    box.querySelector("[data-again]").onclick = async () => { try { await api.requestCode(c, email); os.toast(t("验证码已重新发送")); } catch (x) { err(x.message); } };
    box.querySelector("[data-code]").focus();
  });
  const PUBLISH = () => ({ everyone: t("所有人可发布", { $ctx: "Social Layer 的组：所有人可发布活动" }), member: t("成员可发布", { $ctx: "Social Layer 的组：成员可发布活动" }), manager: t("仅管理员可发布", { $ctx: "Social Layer 的组：仅管理员可发布活动" }) });
  const ROLE = () => ({ owner: t("所有者", { $ctx: "Social Layer 组里的身份：所有者" }), manager: t("管理员", { $ctx: "Social Layer 组里的身份：管理员" }), member: t("成员", { $ctx: "Social Layer 组里的身份：成员" }) });
  /* 挑组：上面是登录的账号在那边所在的组（全列，owner、manager 在前，标身份；别的身份都算成员），下面是搜索框。
     账号一个组都不在、取不到时，照旧拿城名去搜 */
  const pickGroup = (c, account, via = hereOrigin()) => os.sheet(`<h2 class="sl-sheet-t">${t("发送至的组")}</h2>
      <ul class="plain sl-groups sl-mine" data-mine>${account ? `<li class="meta">${t("正在搜索…")}</li>` : ""}</ul>
      <input class="field" data-q type="search" autocomplete="off" placeholder="${t("搜索组")}" aria-label="${t("搜索组")}">
      <ul class="plain sl-groups" data-list></ul>
      <p class="meta">${esc(t("本城已通过和以后通过的公开活动都将发送至该组，署名为各场主办", { $key: true }))}</p><p class="say bad" data-err></p>`,
  (box, close) => {
    const err = (m) => { box.querySelector("[data-err]").textContent = m; };
    const input = box.querySelector("[data-q]"), mineList = box.querySelector("[data-mine]");
    const rows = (gs, tag) => gs.map((g, i) => `<li><button type="button" class="sl-group" data-i="${i}"><span class="sl-gimg"${g.image ? ` style="background-image:url('${esc(g.image)}')"` : ""}></span><span class="grow"><b>${esc(g.nickname)}</b><span>@${esc(g.name)}${g.count !== null ? " · " + esc(t("{n} 场", { n: g.count })) : ""}</span></span>${tag(g) ? `<i class="sl-pub">${esc(tag(g))}</i>` : ""}</button></li>`).join("");
    const choose = (ul, gs) => ul.querySelectorAll("[data-i]").forEach((b) => {
      b.onclick = async () => {
        const g = gs[+b.dataset.i];
        try {
          await api.bindGroup(c, { id: g.id, name: g.name, nickname: g.nickname }, account, via);
          close();
        } catch (x) { err(x.message); }
      };
    });
    let n = 0;
    const draw = async () => {
      const q = input.value.trim(), mine = ++n;
      const ul = box.querySelector("[data-list]");
      if (!q) { ul.innerHTML = ""; return; }
      let gs = [];
      try { gs = await searchGroups(q); } catch (x) { if (mine === n) ul.innerHTML = `<li class="meta">${esc(t("无法连接 Social Layer"))}</li>`; return; }
      if (mine !== n) return;
      ul.innerHTML = rows(gs.slice(0, 12), (g) => PUBLISH()[g.publish]) || `<li class="meta">${esc(t("未找到"))}</li>`;
      choose(ul, gs);
    };
    let timer = 0;
    input.oninput = () => { clearTimeout(timer); timer = setTimeout(draw, 300); };
    /* 没有账号所在的组：搜索框填上城名去搜（人已经在搜别的就不动） */
    const byName = () => { mineList.innerHTML = ""; if (!input.value) { input.value = c.name; draw(); } };
    if (!account) return byName();
    accountGroups(account).then((gs) => {
      if (!gs.length) return byName();
      mineList.innerHTML = rows(gs, (g) => ROLE()[g.role] || ROLE().member);
      choose(mineList, gs);
    }, byName);
  });
  /* 断开：签一条空的 sola/bind，再请服务器删掉凭证。先问一句，写明后果 */
  const unbind = (c) => os.sheet(`<h2 class="sl-sheet-t">${esc(t("断开 Social Layer？"))}</h2>
      <p class="meta">${esc(t("已发送的活动仍保留在 Social Layer 上；此后通过的活动不再发送", { $key: true }))}</p>
      <div class="links" style="margin-top:14px"><button class="btn danger" data-yes>${t("断开")}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
  (box, close) => {
    const yes = box.querySelector("[data-yes]");
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        await api.unbindGroup(c);
        try { await api.logout(c); } catch (x) { /* 服务器上的凭证删不掉也不要紧：没有组就不发 */ }
        close();
      } catch (x) { yes.disabled = false; box.querySelector("[data-err]").textContent = x.message; }
    };
  });

  /* ---------- 收进来 ---------- */
  const followSheet = (c) => os.sheet(`<h2 class="sl-sheet-t">${t("订阅组")}</h2>
      <input class="field" data-q type="search" autocomplete="off" placeholder="${t("搜索组")}" aria-label="${t("搜索组")}">
      <ul class="plain sl-groups" data-list></ul><p class="meta">${esc(t("订阅后，其全部活动列在月历中；收入的活动才进入本城日历", { $key: true }))}</p><p class="say bad" data-err></p>`,
  (box, close) => {
    let n = 0, timer = 0;
    const draw = async () => {
      const q = box.querySelector("[data-q]").value.trim(), mine = ++n, ul = box.querySelector("[data-list]");
      if (!q) { ul.innerHTML = ""; return; }
      let gs = [];
      try { gs = await searchGroups(q); } catch (x) { if (mine === n) ul.innerHTML = `<li class="meta">${esc(t("无法连接 Social Layer"))}</li>`; return; }
      if (mine !== n) return;
      ul.innerHTML = gs.slice(0, 12).map((g, i) => `<li><button type="button" class="sl-group" data-i="${i}"><span class="sl-gimg"${g.image ? ` style="background-image:url('${esc(g.image)}')"` : ""}></span><span class="grow"><b>${esc(g.nickname)}</b><span>@${esc(g.name)}${g.count !== null ? " · " + esc(t("{n} 场", { n: g.count })) : ""}</span></span></button></li>`).join("")
        || `<li class="meta">${esc(t("未找到"))}</li>`;
      ul.querySelectorAll("[data-i]").forEach((b) => { b.onclick = async () => { close(); try { const g = gs[+b.dataset.i]; await api.follow(c, { id: g.id, name: g.name, nickname: g.nickname }, true); } catch (x) { os.toast(x.message, true); } }; });
    };
    box.querySelector("[data-q]").oninput = () => { clearTimeout(timer); timer = setTimeout(draw, 300); };
    box.querySelector("[data-q]").focus();
  });
  /* 挑一场（或整个系列）进城的日历：能审的人签，直接进 */
  async function take(c, list) {
    const full = [];
    for (const x of list) {
      /* 列表里的一场不带介绍：收之前按编号取一次整场，取不到就照列表里的收 */
      let y = x;
      try { const got = await slEvent(x.id); if (got && !got.gone) y = { ...x, ...got, group: got.group?.id ? got.group : x.group }; } catch (e) { /* 照列表里的 */ }
      full.push(y);
    }
    const sent = await api.take(c, full);
    os.toast(list.length > 1 ? t("{n} 场已收入 {city} 的日历", { n: list.length, city: c.name }) : t("已收入 {city} 的日历", { city: c.name }));
    return sent;
  }
  /* 那边改了、取消了：收进来的这几场一起跟着改 */
  async function follow2(c, fixes) {
    await api.follow2(c, fixes);
    os.toast(t("已同步更新 {n} 场", { n: fixes.length }));
  }

  /* 挑一位本城居民：按名字排，能搜；重名的名字后面带灰的身份号前几位（同活动里挑人的纸） */
  const pickResident = (c, a) => os.sheet(`<h2 class="sl-sheet-t">${esc(t("对应到本城居民"))}</h2><p class="meta" dir="auto">${esc(a.name)}</p>
      <input class="field" data-q type="search" autocomplete="off" placeholder="${t("搜索居民")}" aria-label="${t("搜索居民")}">
      <ul class="plain sl-groups" data-list></ul><p class="say bad" data-err></p>`,
  (box, close) => {
    /* 整份居民名单是用到才取的（os.city.members 会去要，到了经 os.city.on 叫一声）：纸开着时名单到了就重画 */
    let all = [], dup = new Set(), hits = [];
    const input = box.querySelector("[data-q]"), ul = box.querySelector("[data-list]");
    const load = () => {
      all = os.city.members(c.id).map((id) => ({ id, name: os.name(id) })).sort((x, y) => x.name.localeCompare(y.name));
      dup = new Set(all.filter((x, i) => all.some((y, j) => i !== j && y.name === x.name)).map((x) => x.id));
      draw();
    };
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      hits = all.filter((x) => !q || x.name.toLowerCase().includes(q) || x.id.startsWith(q)).slice(0, 30);
      ul.innerHTML = hits.map((x, i) => `<li><button type="button" class="sl-group" data-i="${i}"><span class="sl-sig">${sigil(x.id, 28)}</span><span class="grow"><b dir="auto">${esc(x.name)}</b>${dup.has(x.id) ? `<span>${esc(x.id.slice(0, 8))}</span>` : ""}</span></button></li>`).join("")
        || `<li class="meta">${esc(t("未找到"))}</li>`;
      ul.querySelectorAll("[data-i]").forEach((b) => {
        b.onclick = async () => { try { await api.linkAccount(c, a, hits[+b.dataset.i].id); close(); } catch (x) { box.querySelector("[data-err]").textContent = x.message; } };
      });
    };
    input.oninput = draw;
    load();
    input.focus();
    return os.city.on(load);
  });

  /* 城在那边的组：公开的读，取过的记在这一份里 */
  const groups = new Map();
  const groupOf = (id) => { if (!groups.has(id)) groups.set(id, groupInfo(id).catch(() => { groups.delete(id); return null; })); return groups.get(id); };

  const flows = Object.create(api);
  Object.assign(flows, { retry, connect, unbind, followSheet, take, follow2, pickResident, groupInfo: groupOf, name: (who) => os.name(who) });
  return Object.assign(flows, autoParts({ os, api }));
}

/* The api a part is drawn with: the app's, with the sheets on top; made once for each os and api. */
export const useFlows = (os, api) => useMemo(() => flowsOf(os, api), [os, api]);
