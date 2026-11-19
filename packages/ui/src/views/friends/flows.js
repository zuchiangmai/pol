/* The page side of V0.2's friends/index.js: what only a page can do, around the app's api (market/friends).
   The view (view.jsx) is handed the same api V0.2's index.js handed it; the records are the app's, and this
   draws codes, opens the camera and the sheets, and says things. The sheets' HTML and words are V0.2's. */
import { meetCode, readMeetCode } from "@pol/app-kit/views/friends";
import { qr, scan, esc, openLink } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";

const t = domain("friends");

/* Why a code was not taken, in V0.2's words; "elsewhere" is pol's: halves are written to a city. */
const refused = (err) => ({
  kind: t("不是友人的码"),
  read: t("无法读取"),
  self: t("此码为你本人的码"),
  elsewhere: t("对方的码来自另一座城"),
  bad: t("码中的记录未通过验证"),
})[err] || t("不是友人的码");

/** @param {import("../../os.ts").ViewOs} os @param {import("@pol/app-kit/views/friends").FriendsApi} app */
export function flows(os, app) {
  /* Pages that draw "both halves are here" themselves (the face-to-face page); with none open, a toast says it. */
  const watchers = new Set();

  /* My code: one only. V0.2 tried shorter ones when a QR could not hold it; pol's is short already. */
  const codes = async (them = "") => {
    const card = app.card(them || undefined);
    return card ? [meetCode(card)] : [];
  };

  /* A receipt: a code for them, naming my half; they scan it, and sign theirs. */
  async function give(them) {
    const list = await codes(them);
    let svg = "";
    for (const code of list) { try { svg = await qr(code); break; } catch (e) { /* too long: try the next */ } }
    os.sheet(`<h2>${t("回执")}</h2><div class="qr big">${svg}</div><p class="meta center">${esc(t("请 {name} 扫描", { name: os.name(them) }))}</p>`);
  }

  /* A scanned code: a meeting code goes to the app, which checks it and signs my half; a city's own link is opened. */
  async function meet(code) {
    const card = readMeetCode(code);
    if ("err" in card) return openLink(os, code) ? { opened: true } : { err: refused(card.err) };
    const r = await app.meet(card);
    if ("err" in r) return { err: refused(r.err) };
    /* V0.2 then handed my half to their device through its relay. That is not carried yet; the receipt is the way. */
    await app.handOver(r.them).catch(() => false);
    return { them: r.them };
  }

  const api = {
    get me() { return app.me || ""; },
    people: () => app.people(),
    groups: (list) => app.groups(list),
    inCity: (id) => app.inCity(id),
    profile: (id) => app.profile(id),
    myName: () => app.myName(),
    petOf: (id) => app.petOf(id),
    codes,
    give,
    waiting: (id) => app.waiting(id),
    /* V0.2's view redraws when the waiting list changes; here also whenever what the app read changed. */
    onWaiting: (fn) => app.watch(fn),
    onMet: (fn) => { watchers.add(fn); return () => watchers.delete(fn); },
    meet,
    relation: (id) => app.relation(id),
    paste: (onCode) => scan(os, t("粘贴对方的码"), "", async (code) => { await onCode(code); return true; }),
    know: (id) => app.know(id),
    forget: async (id) => { await app.forget(id); os.go("friends"); },
    pet: (id, name) => app.pet(id, name),
    where: (id, where) => app.where(id, where),
    /* No identity on this device yet: pol makes and unlocks one on its own page. */
    guest: () => !app.me,
    join: async () => os.go("identity"),
    login: () => os.go("identity"),
    say: (text) => os.toast(text, true),
  };

  /* Hears the app say both halves came to stand; what it returns stops it. */
  const listen = () => app.onMet((who) => {
    let seen = false;
    for (const fn of watchers) if (fn(who)) seen = true;
    if (!seen) os.toast(t("已与 {name} 成为友人", { name: os.name(who) }));
  });

  return { api, listen };
}
