/* 在地传输：在一处开着这一页的人互相看得见，点一个人就把文件、一段字递过去，不用扫码。跟 Snapdrop、微信的面对面建群一样。
   火炬接力（lampadedromia）：雅典的节庆上一棒棒当面把火交到下一个人手里。

   谁看得见谁：不输口令，同一个网络里开着这一页的人；输了四位口令，只看输了同一个口令的人，在同一个网络里、或者位置挨着
   （大约几百米内）都算——开着 VPN 的人公网地址对不上，靠位置也配得上。输满四位才问定位，定位只折成一个约 150 米的格子报上去。
   传输是「同网」服务（src/services/near）：名片用身份签，东西经 iroh 端到端加密，同一个 Wi-Fi 里能直连就直连。
   这里只管这一页：列人、挑文件、写一段字；收到的排在下面，点了才存。
   开着这一页才挂出去，回桌面就摘下来，定位也停。口令和格子不留；收到的只在内存里，不写进记录，应用停了就没了。

   pol: V0.2's src/apps/local/index.js on the page's side, kept as it was; V0.2 drew it with os.view, here mountLocal
   draws it into the element the view (view.jsx) gives it and returns what takes it down. What V0.2 asked of os is
   asked of the app's api (@pol/app-kit/views/local, market/local/src/history.ts):
   - the nearby channel is api.open (V0.2: the near service, os.need("near")): the kernel's 同网, ctx.near. On a device
     without it, it throws, and the page says what V0.2 said when the service was not there (同网服务未开启);
   - what was received is kept by the app on this device (api.history, api.note): who, when, which way, a file's name
     and size, a text's words, shown under 已接收 the next time the page opens too. A file's bytes stay in this page's
     memory, as in V0.2; what was sent is kept as well, and not drawn (V0.2 drew only what came in);
   - a guest is a page with no identity unlocked (V0.2: os.account.guest()); 新建身份 and 登录已有账号 lead to the
     identity page (V0.2: os.account.join, os.account.login). */
import { esc, sigil } from "../../v02/lib/ui.js";
import { home } from "../../v02/lib/frame.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { geohash } from "./lib/geohash.js";

const t = domain("local");
const MAX_MB = 60;   /* 一次最多递这么大（iroh 那边一次收 64 MB，留点给说明） */

/* 递的一份：头四个字节是说明的长度，接着是说明（JSON：kind 是 file 或 text，文件带 name、type），后面是内容 */
const enc = new TextEncoder(), dec = new TextDecoder();
function pack(head, body) {
  const h = enc.encode(JSON.stringify(head)), out = new Uint8Array(4 + h.length + body.length);
  new DataView(out.buffer).setUint32(0, h.length);
  out.set(h, 4);
  out.set(body, 4 + h.length);
  return out;
}
function unpack(data) {
  const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  if (n > data.length - 4) throw new Error("bad");
  const head = JSON.parse(dec.decode(data.subarray(4, 4 + n)));
  if (head?.kind !== "file" && head?.kind !== "text") throw new Error("bad");
  return { head, body: data.subarray(4 + n) };
}
const size = (n) => n < 1e6 ? fmt.number(Math.max(1, Math.round(n / 1e3)), { style: "unit", unit: "kilobyte" }) : fmt.number(n / 1e6, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });

/* pol: draws the page into `el`; what it returns takes it down */
export function mountLocal(el, os, api) {
  const WAY = () => ({ direct: t("直连"), relay: t("中转") });
  const account = { guest: () => !os.me().id, join: async () => os.go("identity"), login: () => os.go("identity") };

  let near = api, sess = null, opening = null, mounted = false;
  let peers = [], paint = () => {};
  const busy = new Map();   /* 收到的（新的在前）；正在递给谁、递完走的哪条路 */
  /* pol: what came in is the app's history; the bytes and pictures of this page's arrivals are kept here, by entry id */
  const bodies = new Map();
  const got = () => api.history().filter((x) => x.dir === "in").map((x) => ({ ...x, ...bodies.get(x.id) }));

  /* 口令和位置：code 是输满的四位（没输是空串）；定位只在有口令时开，cell 是折好的格子；
     spot 是定位的样子："" 没开，"wait" 在找，"on" 有了，"none" 拿不到（没给权限、这台设备没有） */
  let code = "", cell = "", spot = "", watch = null;
  const place = () => { sess?.place({ code, cell: code ? cell : "" }).catch(() => {}); paint(); };
  const locate = () => {
    if (watch !== null || !code) return;
    if (!navigator.geolocation) { spot = "none"; return place(); }
    spot = "wait";
    watch = navigator.geolocation.watchPosition(
      (p) => { spot = "on"; const c = geohash(p.coords.latitude, p.coords.longitude, 7); if (c !== cell) { cell = c; place(); } else paint(); },
      () => { spot = "none"; cell = ""; place(); },
      { enableHighAccuracy: false, maximumAge: 60e3, timeout: 20e3 });
  };
  const unlocate = () => { if (watch !== null) navigator.geolocation.clearWatch(watch); watch = null; cell = ""; spot = ""; };

  /* 开着这一页、服务也在，就挂进同网；两样少一样就摘下 */
  /* 名片上要有名字：游客（还没名字、账号没存）先选新来的还是我有账号，成了用户才挂出去 */
  const start = () => {
    if (!mounted || !near || sess || opening || account.guest()) return;
    opening = near.open({
      topic: "local",
      onPeers: (ps) => { peers = ps; paint(); },
      onGot: ({ who, name, data, via }) => {
        let x;
        try { x = unpack(data); } catch (e) { return; }
        const { head, body } = x;
        const item = { who, name, via, kind: head.kind, file: String(head.name || "").slice(0, 200), type: String(head.type || ""), size: body.length, text: "" };
        if (item.kind === "text") item.text = dec.decode(body);
        const url = /^image\/(png|jpeg|gif|webp)$/.test(item.type) ? URL.createObjectURL(new Blob([body], { type: item.type })) : undefined;
        api.note({ dir: "in", ...item }).then((kept) => { bodies.set(kept.id, { body, url }); paint(); }, (e) => { console.error(e); if (url) URL.revokeObjectURL(url); });
      },
    }).then((s) => { opening = null; if (!mounted || !near) s.close(); else { sess = s; if (code) locate(); place(); } })
      /* pol: no nearby transport: the page says the service is not there, as V0.2 did */
      .catch((e) => { console.warn(e); opening = null; near = null; paint(); });
  };
  const stop = () => { sess?.close(); sess = null; peers = []; unlocate(); };

  async function send(ep, head, body) {
    if (!sess) return;
    busy.set(ep, t("正在发送")); paint();
    const p = peers.find((x) => x.endpoint === ep);
    try {
      const via = await sess.send(ep, pack(head, body));
      busy.set(ep, WAY()[via] || via);
      /* pol: what was sent is kept on this device too */
      if (p) api.note({ dir: "out", who: p.who, name: p.name, via, kind: head.kind, file: head.kind === "file" ? String(head.name || "") : "", type: head.kind === "file" ? String(head.type || "") : "", size: body.length, text: head.kind === "text" ? dec.decode(body) : "" }).catch((e) => console.error(e));
    } catch (e) { busy.delete(ep); os.toast(t("发送失败"), true); }
    paint();
    setTimeout(() => { busy.delete(ep); paint(); }, 5000);
  }
  async function sendFiles(ep, files) {
    for (const f of files) {
      if (f.size > MAX_MB * 1e6) { os.toast(t("「{name}」过大，单次最多 {n} MB", { name: f.name, n: MAX_MB }), true); continue; }
      await send(ep, { kind: "file", name: f.name, type: f.type }, new Uint8Array(await f.arrayBuffer()));
    }
  }
  const sendText = (p) => os.sheet(`<h2>${esc(t("向 {name} 发送文字", { name: os.name(p.who, p.name) }))}</h2>
    <textarea class="field" rows="6" spellcheck="false" aria-label="${t("文字")}"></textarea>
    <div class="links" style="margin-top:12px"><button class="btn primary" data-yes>${t("发送")}</button><button class="link" data-close>${t("取消")}</button></div>`,
    (box, close) => {
      const area = box.querySelector("textarea");
      setTimeout(() => area.focus(), 50);
      box.querySelector("[data-yes]").onclick = () => { const v = area.value; if (!v.trim()) return; close(); send(p.endpoint, { kind: "text" }, enc.encode(v)); };
    });
  const save = (x) => {
    /* pol: a file received when the page was open before: its bytes went with that page */
    if (!x.body) return os.toast(t("文件只在收到它的那一页里，已经不在了"), true);
    const a = document.createElement("a");
    a.href = x.url || URL.createObjectURL(new Blob([x.body], { type: x.type || "application/octet-stream" }));
    a.download = x.file || "file";
    a.click();
    if (!x.url) setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const copy = async (x) => { try { await navigator.clipboard.writeText(x.text); os.toast(t("已复制")); } catch (e) { os.toast(t("复制失败"), true); } };

  /* ---------- 这一页 ---------- */
  const person = (p) => `<div class="ld-row">${sigil(p.who, 40)}<strong class="grow">${esc(os.name(p.who, p.name))}</strong>${p.how === "geo" ? `<span class="ld-tag">${t("附近")}</span>` : ""}${busy.has(p.endpoint) ? `<span class="ld-tag">${esc(busy.get(p.endpoint))}</span>` : ""}
    <button class="btn" data-file="${p.endpoint}">${t("文件")}</button><button class="btn" data-text="${p.endpoint}">${t("文字")}</button></div>`;
  const item = (x) => `<div class="ld-row ld-got">${x.url ? `<img class="ld-thumb" src="${x.url}" alt="">` : sigil(x.who, 40)}
    <span class="grow"><strong>${esc(os.name(x.who, x.name))}</strong>${x.kind === "text" ? `<span class="ld-text">${esc(x.text)}</span>` : `<span>${esc(x.file)} · ${esc(size(x.size))}</span>`}</span>
    <span class="ld-tag">${esc(WAY()[x.via] || x.via)}</span>
    ${x.kind === "text" ? `<button class="btn" data-copy="${x.id}">${t("复制")}</button>` : `<button class="btn" data-save="${x.id}">${t("保存")}</button>`}</div>`;

  /* V0.2's os.view((el) => …), drawn at once into the element the view gives */
  const unmount = ((el) => {
    mounted = true;
    el.innerHTML = `<div class="frame"><div class="ld">
      <header class="ld-top">${home()}<h1 class="grow">${esc(os.title())}</h1>
        <input class="field ld-code" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="${t("口令")}" aria-label="${t("口令")}" data-code></header>
      <p class="ld-to" data-to></p>
      <div data-people></div><div data-got></div>
      <input type="file" multiple hidden data-pick></div></div>`;
    const people = el.querySelector("[data-people]"), inbox = el.querySelector("[data-got]"), pick = el.querySelector("[data-pick]");
    const input = el.querySelector("[data-code]"), to = el.querySelector("[data-to]");
    input.value = code;
    let target = "";
    paint = () => {
      /* 去向一行：谁看得到你；有位置时加上服务器拿到的是什么。定位在找、拿不到是一个小标记 */
      if (account.guest()) {
        to.innerHTML = "";
        people.innerHTML = `<div class="ld-fork"><p class="ld-none">${t("欢迎")}</p><button class="btn" data-join>${t("新建身份")}</button><button class="btn" data-login>${t("登录已有账号")}</button></div>`;
        inbox.innerHTML = "";
        return;
      }
      to.innerHTML = esc(!code ? t("同一网络中打开本应用的人可以看到你")
        : spot === "on" ? t("输入相同口令且在同一网络或附近的人可以看到你；服务器仅获知你所在的街区")
        : t("输入相同口令且在同一网络的人可以看到你"))
        + (code && spot === "wait" ? ` <span class="ld-tag">${t("正在定位")}</span>` : code && spot === "none" ? ` <span class="ld-tag">${t("无法获取位置")}</span>` : "");
      people.innerHTML = !near ? `<p class="ld-none">${t("同网服务未开启")}</p>`
        : !sess ? `<p class="ld-none">…</p>`
        : peers.length ? peers.map(person).join("") : `<p class="ld-none">${code ? t("暂无人输入此口令") : t("同一网络中暂无他人")}</p>`;
      const list = got();
      inbox.innerHTML = list.length ? `<h3 class="ld-h">${t("已接收")}</h3>` + list.map(item).join("") : "";
    };
    el.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.hasAttribute("data-join")) return void account.join().catch((x) => os.toast(x.message, true));
      if (b.hasAttribute("data-login")) return void account.login();
      const p = peers.find((x) => x.endpoint === (b.dataset.file || b.dataset.text));
      if (b.dataset.file && p) { target = p.endpoint; pick.value = ""; pick.click(); }
      else if (b.dataset.text && p) sendText(p);
      else if (b.dataset.save) save(got().find((x) => x.id === b.dataset.save));
      else if (b.dataset.copy) copy(got().find((x) => x.id === b.dataset.copy));
    };
    pick.onchange = () => { if (target && pick.files?.length) sendFiles(target, [...pick.files]); };
    /* 输满四位就换到这个口令、开始定位（这一下是用户自己按的，浏览器才肯问定位）；删掉一位就回到只看同一个网络 */
    input.oninput = () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 4);
      const next = input.value.length === 4 ? input.value : "";
      if (next === code) return;
      code = next;
      if (code) locate(); else unlocate();
      place();
    };
    paint();
    start();
    return () => { mounted = false; paint = () => {}; stop(); code = ""; };
  })(el);
  const offApi = api.subscribe(() => paint());

  return () => {
    offApi();
    unmount();
    for (const x of bodies.values()) if (x.url) URL.revokeObjectURL(x.url);
    el.replaceChildren();
  };
}
