/* The page-side half of V0.2's embassy index.js: the sheets (os.sheet), QR codes, links to share, the confirmations,
   and the few readers that only arrange words. What signs and what folds records is the app's (market/embassy), reached
   through `app` (EmbassyApi in @pol/app-kit/views/embassy). The sheets' HTML, buttons and words are V0.2's.
   What pol does not have is still offered where V0.2 offered it: the sheet opens, and the app's error, which names what
   pol lacks, is written on it (or said at the foot of the page). */
import { esc, qr, sigil, cityMark, scan, openLink } from "../../v02/lib/ui.js";
import { shrink } from "../../v02/lib/image.js";
import { fmt } from "../../v02/lib/i18n.js";
import { publicOrigin, shownHost } from "../../v02/lib/address.js";
import { isSteward, need, motionsOf, stewardsOf, forever, FOREVER, REASON_MAX, PROGRAM, SLUG, APPROVE_DAYS, applicationOf, programOf } from "./lib/polis.js";
import { personOf, peopleOf, linkLive } from "./model.js";
import { t } from "./parts.jsx";

/* A reason shown to the person when a join is declined: V0.2's limit */
const WHY_MAX = 200;
/* The link an invitation travels in: the city, and after # the code 护照 takes (the invitation's CID and its secret);
   what follows # never reaches a server */
export const inviteLink = (origin, cityId, code) => `${origin}/join/${encodeURIComponent(cityId)}#${code}`;

/** V0.2's embassy api, for V0.2's views: the sheets here, the rest from the app. */
export function embassyFlows(os, app) {
  const now = (c) => app.city() || c;
  const say = (e) => os.toast(e?.message || String(e), true);

  /* ---------- confirmation ---------- */
  const ask = (title, yes, line = "") => new Promise((done) => {
    let ok = false;
    os.sheet(`<h2>${title}</h2>${line ? `<p class="say">${line}</p>` : ""}<div class="links"><button class="btn primary" data-yes>${esc(yes)}</button><button class="link" data-close>${t("取消")}</button></div>`,
      (box, close) => {
        box.querySelector("[data-yes]").onclick = () => { ok = true; close(); };
        return () => done(ok);
      });
  });
  /* A sheet's button: grey while it signs, the sheet closes when it is done; an error is written on the sheet */
  const yesDo = (box, close, fn) => {
    box.querySelector("[data-yes]").onclick = async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      try { await fn(); close(); } catch (x) { b.disabled = false; box.querySelector("[data-err]").textContent = x.message; }
    };
  };

  /* ---------- founding (pol: the operator makes a city on the host) ---------- */
  const foundSheet = () => os.sheet(`<h2>${t("建城")}</h2>
    <input class="field" id="emName" placeholder="${t("城的名称")}" maxlength="40" autocomplete="off" aria-label="${t("城的名称")}">
    <textarea class="field" id="emAbout" rows="3" placeholder="${t("城的简介")}" maxlength="200" style="margin-top:10px;font-family:inherit" aria-label="${t("介绍")}"></textarea>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("建城", { $ctx: "按钮：建城" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box) => {
      box.querySelector("[data-yes]").onclick = async () => {
        const name = box.querySelector("#emName").value.trim();
        if (!name) { box.querySelector("[data-err]").textContent = t("请先填写城的名称"); return; }
        try { await app.found(name, box.querySelector("#emAbout").value.trim()); }
        catch (e) { box.querySelector("[data-err]").textContent = e.message; }
      };
      box.querySelector("#emName").focus();
    });

  /* ---------- links and codes ---------- */
  const linkSheet = async (title, url, line, on) => {
    let svg = "";
    try { svg = await qr(url); } catch (e) { /* too long for a code: the words only */ }
    const find = () => on && now(on.c).invites.find((i) => i.key === on.key);
    const first = find();
    os.sheet(`<h2>${esc(title)}</h2>${svg ? `<div class="qr big${first && !usable(first) ? " off" : ""}">${svg}</div>` : ""}<p class="mono center em-link">${esc(url)}</p>
      <div class="links" style="justify-content:center">${navigator.share ? `<button class="btn primary" data-share>${t("分享")}</button>` : ""}<button class="btn${navigator.share ? "" : " primary"}" data-copy>${t("复制链接")}</button></div><p class="meta center" data-line>${esc(line)}</p>`,
      (box) => {
        box.querySelector("[data-copy]").onclick = async () => { try { await navigator.clipboard.writeText(url); os.toast(t("已复制")); } catch (e) { os.toast(t("复制失败"), true); } };
        box.querySelector("[data-share]")?.addEventListener("click", async () => { try { await navigator.share({ title, url }); } catch (e) { /* cancelled */ } });
        if (!on) return;
        const spot = box.querySelector(".qr"), line = box.querySelector("[data-line]");
        const told = new Set(first?.used);
        const draw = () => {
          const inv = find();
          if (!inv) return;
          for (const who of inv.used) if (!told.has(who)) { told.add(who); os.toast(t("{name} 已入城", { name: os.name(who) })); }
          line.textContent = inviteLine(inv);
          spot?.classList.toggle("off", !usable(inv));
        };
        const left = on.until - Date.now();
        const timer = left > 0 && left < 2 ** 31 - 1 ? setTimeout(draw, left + 1000) : 0;
        const off = app.onChange(draw);
        return () => { clearTimeout(timer); off(); };
      });
  };
  /* pol's invitations do not expire: 长期有效 where V0.2 wrote the end date */
  const terms = (inv) => t("{used}/{n} 人", { used: inv.used.length, n: inv.n }) + " · "
    + (inv.revoked ? t("已撤回") : forever(inv) ? t("长期有效") : inv.until > Date.now() ? t("至 {date}", { date: fmt.date(inv.until) }) : t("已过期"));
  const seatLine = (name, until) => (until >= FOREVER ? t("仅限 {name} · 长期有效", { name, $key: true }) : t("仅限 {name} · 有效期至 {date}", { name, date: fmt.date(until), $key: true }));
  const usable = (inv) => (inv.name ? !inv.claimed && !inv.revoked && inv.until >= Date.now() : linkLive(inv));
  const inviteLine = (inv) => (inv.name ? seatLine(inv.name, inv.until) : t("持有链接者均可入城", { $key: true }) + " · " + terms(inv));

  /* An invitation: one person, until it is used or withdrawn (specs/city.md). V0.2 asked how many and for how long;
     pol's invitation has one answer to each, shown as the only choice */
  const inviteSheet = (c) => os.sheet(`<h2>${t("邀请链接")}</h2>
    <p class="meta">${t("人数")}</p><div class="seg" data-n><button type="button" data-v="1" class="on">1</button></div>
    <p class="meta" style="margin-top:12px">${t("有效期")}</p><div class="seg" data-d><button type="button" data-v="0" class="on">${t("长期", { $ctx: "待领签证多久有效：一直有效，直到有人领走或者撤回" })}</button></div>
    <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("生成")}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box, close) => {
      box.querySelector("[data-yes]").onclick = async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const opened = await app.invite();
          close();
          const inv = now(c).invites.find((i) => i.key === opened.key) || { key: opened.key, n: 1, until: FOREVER, used: [], revoked: false };
          linkSheet(t("邀请链接"), inviteLink(publicOrigin(), c.id, opened.code), inviteLine(inv), { c, key: opened.key, until: FOREVER });
        } catch (err) { btn.disabled = false; box.querySelector("[data-err]").textContent = err.message; }
      };
    });
  const SEAT_DAYS = () => [[30, t("{n} 天", { n: 30 })], [90, t("{n} 天", { n: 90 })], [365, t("1 年")], [0, t("长期", { $ctx: "待领签证多久有效：一直有效，直到有人领走或者撤回" })]];
  const seatSheet = () => os.sheet(`<h2>${t("签发待领签证")}</h2>
    <input class="field" data-name placeholder="${t("受邀人姓名")}" maxlength="40" autocomplete="off" aria-label="${t("受邀人姓名")}">
    <p class="meta" style="margin-top:12px">${t("有效期")}</p><div class="seg" data-d>${SEAT_DAYS().map(([d, label]) => `<button type="button" data-v="${d}" class="${d === 0 ? "on" : ""}">${label}</button>`).join("")}</div>
    <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${t("签发", { $ctx: "按钮：办好这张待领签证" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box) => {
      const g = box.querySelector(".seg"), input = box.querySelector("[data-name]");
      g.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; g.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); };
      const yes = box.querySelector("[data-yes]");
      input.onkeydown = (e) => { if (e.key === "Enter") yes.click(); };
      yes.onclick = async () => {
        const name = input.value.trim();
        if (!name) { box.querySelector("[data-err]").textContent = t("请先填写受邀人姓名"); input.focus(); return; }
        yes.disabled = true;
        try {
          const days = Number(g.querySelector(".on").dataset.v);
          await app.seat(name, days ? Date.now() + days * 864e5 : FOREVER);
        } catch (err) { yes.disabled = false; box.querySelector("[data-err]").textContent = err.message; }
      };
      input.focus();
    });
  /* An invitation's link again: only on the device that opened it, where its secret is kept */
  const showInvite = async (c, inv) => {
    const code = await app.codeOf(inv);
    if (!code) return os.toast(t("链接未保存在本机"), true);
    const x = now(c).invites.find((i) => i.key === inv.key) || inv;
    linkSheet(x.name ? t("{name} 的待领签证", { name: x.name }) : t("邀请链接"), inviteLink(publicOrigin(), c.id, code), inviteLine(x), { c, key: x.key, until: x.until });
  };
  const inviteChooser = (c) => os.sheet(`<h2>${t("邀请")}</h2><div class="em-pick">
      <button type="button" data-k="visa"><b>${t("待领签证")}</b><span>${t("为指定的一人签发")}</span></button>
      <button type="button" data-k="link"><b>${t("邀请链接")}</b><span>${t("可供多人使用")}</span></button></div>`,
    (box, close) => box.querySelectorAll("[data-k]").forEach((b) => {
      b.onclick = () => {
        close();
        const k = b.dataset.k;
        setTimeout(() => (k === "visa" ? seatSheet(c) : inviteSheet(c)), 200);
      };
    }));

  /* ---------- the city's server, short name and door (pol: the door is the city's card, `listed`; the rest is the host's config) ---------- */
  const homeSheet = (c) => os.sheet(`<h2>${t("服务器")}</h2>
    <input class="field" id="emHome" type="url" placeholder="https://" value="${esc(c.home)}" autocomplete="off" spellcheck="false" aria-label="${t("服务器地址")}">
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("保存")}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box, close) => {
      box.querySelector("[data-yes]").onclick = async () => {
        const url = box.querySelector("#emHome").value.trim();
        if (url && !/^https:\/\//.test(url)) { box.querySelector("[data-err]").textContent = t("地址须以 https:// 开头"); return; }
        if (url === c.home) { close(); return; }
        try { await app.setHome(url); close(); } catch (e) { box.querySelector("[data-err]").textContent = e.message; }
      };
      box.querySelector("#emHome").focus();
    });
  const slugSheet = (c) => os.sheet(`<h2>${t("短名")}</h2>
    <label class="em-slug"><input class="field" id="plSlug" value="${esc(c.slug)}" maxlength="32" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="${t("短名")}"><span>.${esc(shownHost())}</span></label>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("保存")}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box, close) => {
      const input = box.querySelector("#plSlug"), err = box.querySelector("[data-err]");
      box.querySelector("[data-yes]").onclick = async () => {
        const slug = input.value.trim().toLowerCase();
        if (slug && !SLUG.test(slug)) { err.textContent = t("仅限小写字母、数字和连字符"); return; }
        if (slug === c.slug) { close(); return; }
        try { await app.setOpen({ slug }); close(); } catch (e) { err.textContent = e.message; }
      };
      input.onkeydown = (e) => { if (e.key === "Enter") box.querySelector("[data-yes]").click(); };
      input.focus();
    });
  const openSheet = async (c, on) => {
    if (!(await ask(esc(on ? t("公开本城？") : t("取消公开本城？")), on ? t("公开", { $ctx: "按钮：公开这座城" }) : t("取消公开", { $ctx: "按钮：不再公开这座城" }),
      esc(on ? t("本城将列在服务器门口，任何人都可参观、申请", { $key: true }) : t("本城将不再列在服务器门口", { $key: true }))))) return;
    await app.setOpen({ on });
  };

  /* ---------- the city's keys: pol's host has two keyed services, ai (DeepSeek) and stt (Soniox); the key stays on the host ---------- */
  const KEYS = () => ({
    deepseek: ["DeepSeek", t("观点归纳、机翻补全、回声的判定", { $ctx: "城的钥匙：DeepSeek 的钥匙替这座城做哪几样（海报、纪要；回声判一条帖子说的是不是这一场）" })],
    soniox: ["Soniox", t("转写", { $ctx: "城的钥匙：Soniox 的钥匙替这座城做的事，录音时把声音转成文字" })],
  });
  /* What the host told: configured or not, by kind; a kind not read yet is left out */
  const keyStatus = () => Object.fromEntries(Object.entries(app.keys()).map(([k, v]) => [k, v.state !== "missing"]));
  const keyDetail = () => Object.fromEntries(Object.entries(app.keys()).map(([k, v]) => [k, { on: v.state !== "missing", state: v.state === "missing" ? "" : v.state, at: v.at, from: v.from }]));
  const probing = new Set();
  function keySheet(c, kind) {
    const [name] = KEYS()[kind];
    os.sheet(`<h2>${t("{name} 密钥", { name })}</h2>
      <input class="field" type="password" id="emKey" placeholder="${kind === "cloudflare" ? t("账户 ID:API 令牌") : t("粘贴密钥")}" autocomplete="off" spellcheck="false" aria-label="${t("{name} 密钥", { name })}">
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("保存", { $ctx: "按钮：把钥匙存到服务器" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${KEYS()[kind][2] ? t("密钥将提交至 {host}，仅供本城协调者使用", { host: esc(shownHost()), $key: true }) : t("密钥将提交至 {host}，仅供本城居民使用", { host: esc(shownHost()), $key: true })}</p><p class="say bad" data-err></p>`,
      (box, close) => {
        const err = (m) => { box.querySelector("[data-err]").textContent = m; };
        box.querySelector("[data-yes]").onclick = async () => {
          const v = box.querySelector("#emKey").value.trim();
          if (!v) return err(t("请先粘贴密钥"));
          if (/^https?:/i.test(v) || (kind === "openrouter" && !v.startsWith("sk-or-")) || (kind === "cloudflare" && !/^[0-9a-f]{32}:\S{20,}$/.test(v))) return err(t("密钥格式与 {name} 不符", { name }));
          /* pol: the host keeps the key and tries it at once; the card then says what the provider said */
          try { await app.setKey(kind, v); close(); } catch (e) { err(e.message); }
        };
        box.querySelector("#emKey").focus();
      });
  }

  /* ---------- offices ---------- */
  const viaText = (p) => (p.via.kind === "visa" ? t("经待领签证「{name}」", { name: p.via.name }) : p.via.kind === "link" ? t("经 {who} 的邀请链接", { who: os.name(p.via.by) })
    : p.via.kind === "rekey" ? t("更换身份 · {who} 签署", { who: os.name(p.via.by), $ctx: "居民怎么进来的：原来的身份丢了，协调者把原身份的居民资格换到这个新身份上" }) : t("{who} 准入", { who: os.name(p.via.by) }));
  const rolesOf = (p) => [...(p.role === "coord" ? [t("协调者")] : []), ...(p.curator ? [t("策展人")] : []), ...(p.inviter ? [t("邀请人")] : [])];
  const factsHtml = (c, who) => {
    const p = personOf(now(c), who);
    if (!p) return "";
    const row = (k, v) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`;
    return `<dl class="em-facts">${row(t("入城", { $ctx: "事实的一项：什么时候入城、到现在几天" }), p.via.kind === "found" ? t("建城", { $ctx: "谱系：这个人建了这座城" }) : t("{date} · {n} 天", { date: fmt.date(p.at), n: p.days }))}`
      + (p.via.kind === "found" ? "" : row(t("入城方式"), viaText(p)))
      + row(t("现任", { $ctx: "事实的一项：这个人现在担任的角色" }), rolesOf(p).length ? fmt.list(rolesOf(p)) : t("无", { $ctx: "事实的一项：没有担任任何角色" }))
      + row(t("经其入城"), t("{n} 位", { n: p.brought })) + "</dl>";
  };
  const whoHead = (who, title) => `<div class="em-sheet-who">${sigil(who, 44)}<h2>${title}</h2></div>`;
  const tallyLine = (c) => { const n = stewardsOf(now(c)).length, k = need(n); return k <= 1 ? t("签名后立即生效") : t("需 {k} / {n} 位协调者同意 · {days} 天内有效", { k, n, days: APPROVE_DAYS }); };
  const reasonBox = (required) => `<textarea class="field" data-why rows="3" maxlength="${REASON_MAX}" placeholder="${required ? t("理由（必填）") : t("理由（选填）")}" aria-label="${t("理由")}" style="font-family:inherit;margin-top:10px"></textarea>`;
  const motionText = (m) => (m.on ? t("任命 {who} 为协调者", { who: os.name(m.who) }) : t("{who} 卸任协调者", { who: os.name(m.who), $ctx: "议案的标题：让这位协调者卸任" }));
  const openOf = (c, who, on) => motionsOf(now(c)).find((m) => m.who === who && m.on === on);
  /* A vote for an open proposal; a vote about the same person and direction joins it (specs/city.md rule 5) */
  const approve = (c, id) => {
    const m = now(c).motions.find((x) => x.id === id);
    if (!m || m.votes.has(app.me)) return Promise.resolve();
    return app.vote(m.who, m.on);
  };
  const pickSheet = (c, title, keep, onPick) => os.sheet(`<h2>${esc(title)} <span class="em-sub" data-n></span></h2>
    <input class="field" data-q type="search" placeholder="${t("搜索名字或账号")}" autocomplete="off" aria-label="${t("搜索名字或账号")}">
    <ul class="plain em-cities" data-list></ul>`,
    (box, close) => {
      const meta = (p) => (p ? [p.via.kind === "found" ? t("建城", { $ctx: "谱系：这个人建了这座城" }) : t("入城 {n} 天", { n: p.days }), ...rolesOf(p)].join(" · ") : "");
      let people = [], shown = "";
      const load = () => {
        const fresh = now(c), all = peopleOf(fresh);
        people = [...fresh.members].filter((who) => who !== app.me).map((who) => ({ who, name: os.name(who), p: all.get(who) || null, ok: !!keep(fresh, who) }))
          .sort((a, b) => b.ok - a.ok || (a.p?.at || 0) - (b.p?.at || 0));
        box.querySelector("[data-n]").textContent = t("{n} 位", { n: people.filter((x) => x.ok).length });
      };
      const draw = () => {
        const q = box.querySelector("[data-q]").value.trim().toLowerCase();
        const hits = people.filter((x) => !q || x.name.toLowerCase().includes(q) || x.who.startsWith(q)).slice(0, 300);
        const html = hits.map((x) => `<li><button type="button" class="em-cityrow" data-who="${esc(x.who)}"${x.ok ? "" : " disabled"}>${sigil(x.who, 32)}<span class="grow"><b>${esc(x.name)}</b><span>${esc(meta(x.p))}</span></span></button></li>`).join("")
          || `<li class="meta">${t("未找到")}</li>`;
        if (html === shown) return;
        shown = html;
        box.querySelector("[data-list]").innerHTML = html;
        box.querySelectorAll("[data-who]:not([disabled])").forEach((b) => { b.onclick = () => { close(); setTimeout(() => onPick(b.dataset.who), 200); }; });
      };
      box.querySelector("[data-q]").oninput = draw;
      load();
      draw();
      box.querySelector("[data-q]").focus();
      const offs = [os.onBatch(["polis/*", "id/*", "name/*"], () => { load(); draw(); }), app.onChange(() => { load(); draw(); })];
      return () => offs.forEach((off) => off());
    });
  const nominate = (c) => pickSheet(c, t("提名协调者"), (x, who) => !isSteward(x, who), (who) => nominateSheet(c, who));
  const nominateSheet = (c, who) => {
    const fresh = now(c), p = personOf(fresh, who), alone = need(stewardsOf(fresh).length) <= 1;
    os.sheet(`${whoHead(who, esc(t("提名 {name} 为协调者？", { name: os.name(who) })))}${factsHtml(c, who)}${reasonBox(false)}
      <p class="say em-warn">${esc(t("协调者可准入、任免，修改城的根基和 API 密钥", { $key: true }))}</p>
      <p class="meta">${esc(tallyLine(c))}</p>
      ${p && !p.inviter ? `<button type="button" class="em-alt" data-alt><b>${t("改为任命邀请人")}</b><span>${t("只能开设邀请链接 · 一位协调者即可")}</span></button>` : ""}
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${alone ? t("任命", { $ctx: "按钮：确认任命这位协调者" }) : t("提名", { $ctx: "按钮：提议任命这位协调者，等别的协调者同意" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开")}</p><p class="say bad" data-err></p>`,
      (box, close) => {
        yesDo(box, close, () => app.vote(who, true, box.querySelector("[data-why]").value));
        box.querySelector("[data-alt]")?.addEventListener("click", () => { close(); setTimeout(() => grantSheet(c, "inviter", who), 200); });
      });
  };
  /* Dismissing a coordinator: one's own office ends at once (rule 6); another's is a vote, or joins the open proposal */
  const removeSheet = (c, who) => {
    const fresh = now(c), self = who === app.me;
    const open = openOf(c, who, false);
    const immediate = self || need(stewardsOf(fresh).length) <= 1;
    os.sheet(`${whoHead(who, esc(self ? t("卸任协调者？") : immediate ? t("让 {name} 卸任？", { name: os.name(who) }) : t("提议 {name} 卸任？", { name: os.name(who) })))}`
      + (self ? `<p class="say em-warn">${esc(t("卸任后需其他协调者重新任命", { $key: true }))}</p>`
        : `${factsHtml(c, who)}${open ? "" : reasonBox(false)}<p class="meta">${esc(open ? t("已有同一提议，签名算作同意") : tallyLine(c))}</p>`)
      + `<div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${immediate ? t("卸任", { $ctx: "按钮：确认卸任协调者" }) : open ? t("同意", { $ctx: "按钮：给这条任免提议投一票" }) : t("提议卸任")}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开")}</p><p class="say bad" data-err></p>`,
      (box, close) => yesDo(box, close, () => (self ? app.resign("coordinator") : open ? approve(c, open.id) : app.vote(who, false, box.querySelector("[data-why]")?.value || ""))));
  };
  const approveSheet = (c, m) => os.sheet(`<h2>${esc(t("同意「{title}」？", { title: motionText(m) }))}</h2>
      <p class="meta">${esc(t("{who} 提议 · {date}", { who: os.name(m.by), date: fmt.date(m.at) }))}</p>
      ${m.why ? `<p class="em-why" dir="auto">${esc(m.why)}</p>` : ""}${factsHtml(c, m.who)}
      ${m.on ? `<p class="say em-warn">${esc(t("协调者可准入、任免，修改城的根基和 API 密钥", { $key: true }))}</p>` : ""}
      <p class="meta">${esc(t("已有 {have} / {need} 票", { have: m.votes.size, need: m.need }))}</p>
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("同意", { $ctx: "按钮：给这条任免提议投一票" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开")}</p><p class="say bad" data-err></p>`,
    (box, close) => yesDo(box, close, () => approve(c, m.id)));
  const vetoSheet = (c, m) => os.sheet(`<h2>${esc(t("否决「{title}」？", { title: motionText(m) }))}</h2>
      <p class="meta">${esc(t("{who} 提议 · {date}", { who: os.name(m.by), date: fmt.date(m.at) }))}</p>
      ${m.why ? `<p class="em-why" dir="auto">${esc(m.why)}</p>` : ""}${reasonBox(false)}
      <p class="say em-warn">${esc(t("否决后议案作废，已有的同意不再计算", { $key: true }))}</p>
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("否决", { $ctx: "按钮：一票否决这条议案" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开")}</p><p class="say bad" data-err></p>`,
    (box, close) => yesDo(box, close, () => app.veto(m, box.querySelector("[data-why]").value)));
  const objectSheet = (c, m) => os.sheet(`<h2>${esc(t("对「{title}」提出异议？", { title: motionText(m) }))}</h2>
      ${m.why ? `<p class="em-why" dir="auto">${esc(m.why)}</p>` : ""}${reasonBox(true)}
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("提出异议")}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开 · 不计票")}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      yesDo(box, close, async () => {
        const why = box.querySelector("[data-why]").value.trim();
        if (!why) throw new Error(t("请先填写理由"));
        await app.object(m, why);
      });
      box.querySelector("[data-why]").focus();
    });
  const appointCurator = (c, who, on) => app.appoint(who, "curator", on);
  const appointInviter = (c, who, on) => app.appoint(who, "inviter", on);
  const grantPicker = (c, kind) => pickSheet(c, kind === "curator" ? t("任命策展人") : t("任命邀请人"),
    (x, who) => (kind === "curator" ? !x.curators.has(who) && who !== x.founder : !x.inviters.has(who) && !isSteward(x, who)), (who) => grantSheet(c, kind, who));
  const grantSheet = (c, kind, who) => os.sheet(`${whoHead(who, esc(kind === "curator" ? t("任命 {name} 为策展人？", { name: os.name(who) }) : t("任命 {name} 为邀请人？", { name: os.name(who) })))}${factsHtml(c, who)}
      <p class="meta">${esc(kind === "curator" ? t("可审核本城活动，管理城的日历和常用地点") : t("可开设邀请链接，撤回自己开的"))}</p>
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("任命", { $ctx: "按钮：确认任命邀请人或策展人" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开 · 一位协调者即可")}</p><p class="say bad" data-err></p>`,
    (box, close) => yesDo(box, close, () => (kind === "curator" ? appointCurator(c, who, true) : appointInviter(c, who, true))));

  /* ---------- a new identity for a resident (pol: no record for it) ---------- */
  const rekeyFor = (c, from) => os.sheet(`<h2>${t("选择新身份", { $ctx: "更换身份的第一步：从还在等的入城申请里挑一份，它的申请人就是此人的新身份" })}</h2><ul class="plain em-cities" data-list></ul>`, (box, close) => {
    const list = [...now(c).pending].filter((j) => j.by !== from).sort((a, b) => b.at - a.at);
    box.querySelector("[data-list]").innerHTML = list.map((j) => `<li><button type="button" class="em-cityrow" data-j="${esc(j.id)}">${sigil(j.by, 32)}<span class="grow"><b>${esc(os.name(j.by))}</b><span>${esc(t("{date} 申请", { date: fmt.date(j.at) }) + " · " + j.by.slice(0, 16))}</span></span></button></li>`).join("")
      || `<li class="meta">${t("暂无入城申请")}</li>`;
    box.querySelectorAll("[data-j]").forEach((b) => { b.onclick = () => { const j = list.find((x) => x.id === b.dataset.j); close(); setTimeout(() => rekeySheet(c, from, j), 200); }; });
  });
  const rekeyFrom = (c, j) => pickSheet(c, t("选择原身份", { $ctx: "更换身份：从居民里挑出这份申请的人原来的身份" }), (x, who) => who !== j.by && !x.rekeyed.has(who), (from) => rekeySheet(c, from, j));
  const rekeySheet = (c, from, j) => {
    const a = applicationOf(j), row = (k, v) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`;
    os.sheet(`${whoHead(j.by, esc(t("将 {old} 的身份更换为 {new}？", { old: os.name(from), new: os.name(j.by) })))}${factsHtml(c, from)}
      <dl class="em-facts">${row(t("新身份", { $ctx: "更换身份的确认页：换过去的那个身份" }), os.name(j.by) + " · " + j.by.slice(0, 16))}${row(t("申请时间"), fmt.date(j.at))}${a.intro ? row(t("自我介绍"), a.intro) : ""}</dl>
      ${reasonBox(false)}
      <p class="say em-warn">${esc(t("原身份将移出本城，此后签署的内容不再计入", { $key: true }))}</p>
      <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("更换", { $ctx: "按钮：确认把旧身份换成新身份" })}</button><button class="link" data-close>${t("取消")}</button></div>
      <p class="meta">${t("发送至本城 · 公开")}</p><p class="say bad" data-err></p>`,
      (box, close) => yesDo(box, close, () => app.rekey(from, j, box.querySelector("[data-why]")?.value || "")));
  };

  /* ---------- the city's card, application, programmes ---------- */
  const edit = async (c, key, value) => {
    if (key === "name" && !value.trim()) return t("城的名称不能为空");
    try { await app.edit(key, value.trim()); return true; } catch (e) { return e.message; }
  };
  const rename = async (c, who, value, node) => {
    const name = value.trim();
    if (!name) { node.textContent = os.name(who); return false; }
    try { await app.rename(who, name); return true; } catch (e) { return e.message; }
  };
  const logoSheet = (c) => os.sheet(`<h2>${t("城的标志")}</h2>
    <input type="file" accept="image/png,image/jpeg,image/webp" data-file hidden>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-pick>${t("选择图片")}</button>${c.logo ? `<button class="link danger" data-none>${t("移除标志", { $ctx: "按钮：拿掉城的标志，换回印纹" })}</button>` : ""}<button class="link" data-close>${t("取消")}</button></div>
    <p class="say bad" data-err></p>`,
    (box, close) => {
      const err = (m) => { box.querySelector("[data-err]").textContent = m; };
      const file = box.querySelector("[data-file]");
      const put = async (src) => { await app.logo(src); close(); };
      box.querySelector("[data-pick]").onclick = () => file.click();
      file.onchange = async () => {
        const f = file.files?.[0];
        if (!f) return;
        try { await put((await shrink(f, { max: 256, bytes: 120000, type: "image/webp" })).src); } catch (e) { err(e.message); }
      };
      box.querySelector("[data-none]")?.addEventListener("click", async () => { try { await put(""); } catch (e) { err(e.message); } });
    });
  const dayOf = (v) => { const ts = v ? Date.parse(v + "T00:00") : NaN; return Number.isFinite(ts) ? ts : 0; };
  const dayIn = (ts) => { if (!ts) return ""; const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const programSheet = (c, p0 = null) => os.sheet(`<h2>${p0 ? t("编辑驻留计划") : t("新建驻留计划")}</h2>
    <div class="em-form">
      <input class="field" data-title maxlength="${PROGRAM.title}" placeholder="${t("名称，例如：冬季驻留 2026")}" aria-label="${t("名称")}">
      <textarea class="field" data-about rows="4" maxlength="${PROGRAM.about}" placeholder="${t("说明，向申请人展示")}" aria-label="${t("说明")}" style="font-family:inherit"></textarea>
      <div class="em-two"><label>${t("驻留开始日期")}<input class="field" type="date" data-from></label><label>${t("驻留结束日期", { $ctx: "驻留从哪天到哪天：到" })}<input class="field" type="date" data-to></label></div>
      <div class="em-two"><label>${t("申请截止日期")}<input class="field" type="date" data-until></label><label>${t("名额")}<input class="field" type="number" min="1" max="${PROGRAM.seats}" data-seats placeholder="${t("不限")}"></label></div>
      <p class="meta">${t("申请问题")}</p><ul class="plain em-qs" data-qs></ul>
      <button type="button" class="link" data-addq>${t("添加问题")}</button>
      <label class="em-check"><input type="checkbox" data-open> ${t("开放申请")}</label>
    </div>
    <div class="links" style="margin-top:14px"><button class="btn primary" data-yes>${p0 ? t("保存", { $ctx: "按钮：存改过的驻留计划" }) : t("新建", { $ctx: "按钮：建这一期驻留计划" })}</button><button class="link" data-close>${t("取消")}</button></div>
    <p class="meta">${t("发送至本城 · 公开", { $key: true })}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      const $ = (q) => box.querySelector(q), err = (m) => { $("[data-err]").textContent = m; };
      const p = p0 || { title: "", about: "", from: 0, to: 0, until: 0, seats: 0, open: true, questions: [{ q: t("自我介绍"), need: true }, { q: t("驻留期间的计划"), need: true }] };
      $("[data-title]").value = p.title; $("[data-about]").value = p.about;
      $("[data-from]").value = dayIn(p.from); $("[data-to]").value = dayIn(p.to); $("[data-until]").value = dayIn(p.until);
      $("[data-seats]").value = p.seats || ""; $("[data-open]").checked = p.open;
      const qs = $("[data-qs]");
      const addQ = (q = { q: "", need: false }) => {
        if (qs.children.length >= PROGRAM.questions) return;
        const li = document.createElement("li");
        li.innerHTML = `<input class="field" data-q maxlength="${PROGRAM.q}" aria-label="${t("问题")}"><label class="em-check"><input type="checkbox" data-need> ${t("必答")}</label><button type="button" class="em-b sm ghost" data-x aria-label="${t("移除此问题")}">×</button>`;
        li.querySelector("[data-q]").value = q.q; li.querySelector("[data-need]").checked = q.need;
        li.querySelector("[data-x]").onclick = () => li.remove();
        qs.append(li);
        return li;
      };
      p.questions.forEach((q) => addQ(q));
      $("[data-addq]").onclick = () => addQ()?.querySelector("[data-q]").focus();
      $("[data-yes]").onclick = async (ev) => {
        const b = ev.currentTarget, title = $("[data-title]").value.trim();
        if (!title) { err(t("请先填写名称")); $("[data-title]").focus(); return; }
        const from = dayOf($("[data-from]").value), to = dayOf($("[data-to]").value);
        if (from && to && to < from) { err(t("结束时间须晚于开始时间")); return; }
        const seats = Math.max(0, Math.min(PROGRAM.seats, parseInt($("[data-seats]").value, 10) || 0));
        const questions = [...qs.children].map((li) => ({ q: li.querySelector("[data-q]").value.trim(), need: li.querySelector("[data-need]").checked })).filter((x) => x.q);
        const body = programOf({ title, about: $("[data-about]").value, from, to, until: dayOf($("[data-until]").value), seats, questions, open: $("[data-open]").checked });
        b.disabled = true; err("");
        try { await app.saveProgram(p0 ? p0.id : null, body); close(); } catch (x) { b.disabled = false; err(x.message); }
      };
      $("[data-title]").focus();
    });
  const decline = (c, j, prog = false, reasons = []) => os.sheet(`<h2>${esc(prog ? t("不录取 {name}", { name: os.name(j.by) }) : t("拒绝 {name} 的申请", { name: os.name(j.by) }))}</h2>
    ${reasons.length ? `<div class="em-reasons">${reasons.map((r) => `<button type="button" data-r>${esc(r)}</button>`).join("")}</div>` : ""}
    <textarea class="field" data-why rows="3" maxlength="${WHY_MAX}" placeholder="${t("理由（选填）")}" aria-label="${t("理由")}" style="font-family:inherit"></textarea>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${prog ? t("不录取", { $ctx: "按钮：这一期驻留不收这个人" }) : t("拒绝", { $ctx: "按钮：不让这个人住进来" })}</button><button class="link" data-close>${t("取消")}</button></div>
    <p class="meta">${t("发送至本城，申请人可见", { $key: true })}</p><p class="say bad" data-err></p>`,
    (box, close) => {
      box.querySelector("[data-yes]").onclick = async () => {
        try {
          await app.decline(j, box.querySelector("[data-why]").value.trim().slice(0, WHY_MAX));
          close();
        } catch (err) { box.querySelector("[data-err]").textContent = err.message; }
      };
      box.querySelectorAll("[data-r]").forEach((b) => { b.onclick = () => { box.querySelector("[data-why]").value = b.textContent; box.querySelector("[data-why]").focus(); }; });
      box.querySelector("[data-why]").focus();
    });

  /* ---------- switching cities, allies ---------- */
  const roleOf = (c) => fmt.list([...(isSteward(c, app.me) ? [t("协调者")] : []), ...(c.curators.has(app.me) ? [t("策展人")] : []), ...(c.inviters.has(app.me) && !isSteward(c, app.me) ? [t("邀请人")] : [])]) || t("居民", { $ctx: "我在这座城里的角色：不管事的居民" });
  const waiting = (c) => (isSteward(c, app.me) ? c.pending.length : 0);
  const citySheet = (current) => os.sheet(`<h2>${t("你管理的城")}</h2><ul class="plain em-cities">${app.mine().map((c) => `<li><a href="/embassy/${esc(c.id)}" data-close data-city="${esc(c.id)}" class="em-cityrow${c.id === current ? " on" : ""}">${cityMark(c, 36)}<span class="grow"><b>${esc(c.name)}</b><span>${esc(roleOf(c))}</span></span>${waiting(c) ? `<i class="em-badge">${waiting(c)}</i>` : ""}</a></li>`).join("")}</ul>`);
  const allySheet = () => os.sheet(`<h2>${t("建交")}</h2>
    <input class="field" id="emAlly" type="url" placeholder="https://" autocomplete="off" spellcheck="false" aria-label="${t("对方城的地址")}">
    <div data-found></div>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("查找", { $ctx: "按钮：照地址找那座城" })}</button><button class="link" data-close>${t("取消")}</button></div><p class="say bad" data-err></p>`,
    (box) => {
      const input = box.querySelector("#emAlly"), yes = box.querySelector("[data-yes]"), err = box.querySelector("[data-err]");
      yes.onclick = async () => {
        err.textContent = "";
        yes.disabled = true;
        try { await app.ally(input.value.trim(), true); } catch (e) { err.textContent = e.message; } finally { yes.disabled = false; }
      };
      input.focus();
    });

  /* Scanning: pol has no application codes; a link of this city still opens */
  const took = (code) => openLink(os, code) || t("不是申请码");
  const unavailable = (what) => () => say(new Error(`pol has no ${what} yet`));

  return {
    need,
    get me() { return app.me; },
    mine: () => app.mine(),
    admitOf: (c, who) => app.admitOf(c, who),
    resubscribe: () => {},
    edit,
    setAdmit: (c, mode) => app.setAdmit(mode),
    approve,
    appointCurator, appointInviter, rename,
    nameOf: (who) => os.name(who),
    forever,
    roleOf,
    cityEvents: () => [],
    log: (c) => app.log(c),
    profileOf: () => ({}),
    setApplyNote: (c, v) => app.setApplyNote(v),
    /* pol: whether a join is admitted at once is the host's config; there is no application link to hand out */
    applyLink: unavailable("application link: the host's config says whether joins are admitted at once (admit: open or manual)"),
    decline,
    programSheet,
    programLink: unavailable("residency programmes"),
    openProgram: (c, p, on) => app.saveProgram(p.id, { ...p, open: on }),
    cohort: (c, p, e, { visa = false, on = true } = {}) => app.cohort(p.id, e.id, on, visa),
    logo: logoSheet, inviteChooser, citySheet,
    nominate, removeSheet, approveSheet, objectSheet, vetoSheet, grantPicker, openSheet, rekeyFor, rekeyFrom,
    online: () => typeof navigator === "undefined" || navigator.onLine !== false,
    canFound: () => false,
    resident: () => app.resident(),
    settled: () => app.settled(),
    fetchCity: () => {},
    differ: () => {},
    onChange: (fn) => app.onChange(fn),
    found: foundSheet,
    scan: () => scan(os, t("扫描申请码"), "", took),
    admit: (c, j) => app.admit(j),
    inviteLink: inviteSheet,
    seat: seatSheet,
    showInvite,
    page: unavailable("personal page for a named visa"),
    hasPage: () => false,
    terms,
    revoke: (c, inv) => app.revoke(inv),
    visa: unavailable("visa code: residency is on the city's chain, read by anyone who holds it"),
    home: homeSheet,
    keyStatus,
    keySheet,
    keyKinds: KEYS,
    keyDetail,
    keyProbe: async (c, kind) => {
      probing.add(kind);
      try { await app.probeKey(kind); } finally { probing.delete(kind); }
    },
    keyBusy: (c, kind) => probing.has(kind),
    door: () => null,
    setOpen: (c, on) => app.setOpen({ on }),
    slug: slugSheet,
    alliesOf: () => [],
    alliedOf: () => [],
    /* pol: no window onto who knows whom */
    knownBy: () => [],
    ally: (c, a, on) => app.ally(a.id, on),
    allySheet,
  };
}
