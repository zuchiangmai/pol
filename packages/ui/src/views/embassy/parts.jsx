/* 大使馆界面共用的零件：图标、标题行、卡片、几行常用的字（怎么进来的、角色、城志的一句话、议案的标题）。
   办事（work.jsx）、议事（council.jsx）、邀请人那一份（inviter.jsx）和外壳（view.jsx）都从这里取。 */
import { sigil } from "../../v02/lib/ui.js";
import { Raw } from "../../v02/lib/live.jsx";
import { domain, fmt } from "../../v02/lib/i18n.js";

export const t = domain("embassy");
export const when = (at) => (at ? fmt.date(at) : "");
export const hostOf = (u) => { try { return new URL(u).host; } catch (e) { return u; } };
export const acct = (id) => id.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
export const byId = (list) => new Map(list.map((e) => [e.id, e]));
export const DAYMS = 864e5;
/* 入城几天（今天进来的算 0 天） */
export const daysSince = (at, now = Date.now()) => Math.max(0, Math.floor((now - at) / DAYMS));
/* 入城几天，一句话：今天进来的说「今天」，不说 0 天 */
export const sinceText = (at, now = Date.now()) => { const n = daysSince(at, now); return n ? t("{n} 天", { n }) : t("今天"); };
/* 还剩几天（不足一天算一天） */
export const daysLeft = (until, now = Date.now()) => Math.max(1, Math.ceil((until - now) / DAYMS));
export const SEAT = () => ({ open: t("待领取", { $ctx: "待领签证的状态：写了名字的人还没来领" }), taken: t("已领取", { $ctx: "待领签证的状态：写了名字的人来领走了" }), revoked: t("已撤回", { $ctx: "待领签证的状态" }), expired: t("已过期", { $ctx: "待领签证的状态" }) });

export const PATHS = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
  gate: '<path d="M5 21V8a7 7 0 0 1 14 0v13"/><path d="M3 21h18M9 21v-6a3 3 0 0 1 6 0v6"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2c2.4.2 4 1.8 4.5 4.8"/>',
  log: '<path d="M7 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7"/><path d="M7 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2"/><path d="M9 9h7M9 13h7M9 17h4"/>',
  badge: '<rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9.5 4V2.8h5V4"/><circle cx="12" cy="11" r="2.6"/><path d="M8.3 17.5c.7-1.7 2.1-2.6 3.7-2.6s3 .9 3.7 2.6"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  motion: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>',
  pillars: '<path d="M3 21h18M5 21V10M19 21V10M9 21V10M15 21V10M2 10l10-6 10 6"/>',
  charter: '<rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M9 7h6M9 11h6M9 15h4"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  seal: '<path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3Z"/><path d="m8.8 12 2.3 2.3 4.3-4.6"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3Z"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  visa: '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M8 17h8"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5s1.1-6.1 3.6-8.5Z"/>',
  events: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="m9.5 15 2 2 3.5-3.5"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l2 2M14 9l2 2"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  app: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 12h6"/>',
};
export const Ico = ({ name, size = 20 }) => <Raw html={`<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">${PATHS[name]}</svg>`} />;
export const Face = ({ id, size = 32 }) => <Raw html={sigil(id, size)} />;

export const Head = ({ title, sub, serif, children }) => (
  <header className="em-head"><h1 className={serif ? "em-serif" : undefined}>{title}</h1>{sub ? <span className="em-sub">{sub}</span> : null}<span className="grow" />{children}</header>
);
export const Card = ({ title, right, children, className = "" }) => (
  <section className={"em-card " + className}>{title ? <h3>{title}<span className="grow" />{right}</h3> : null}{children}</section>
);
export const Scan = ({ api }) => <button type="button" className="em-b ghost" onClick={api.scan}><Ico name="scan" size={18} /><span className="em-hide">{t("扫描申请码")}</span></button>;
export const Invite = ({ api, c }) => <button type="button" className="em-b primary" onClick={() => api.inviteChooser(c)}><Ico name="plus" size={18} />{t("邀请")}</button>;
/* pol: what waits for a coordinator's review, one name everywhere in the embassy */
export const toReview = () => t("待审核", { $ctx: "入城申请：等协调者审核的" });

/* 这个人怎么进来的，一句话；建城的人没有谁准入，空着 */
export function viaLine(os, p) {
  if (p.via.kind === "found") return "";
  if (p.via.kind === "visa") return t("经待领签证「{name}」", { name: p.via.name });
  if (p.via.kind === "link") return t("经 {who} 的邀请链接", { who: os.name(p.via.by) });
  if (p.via.kind === "rekey") return t("更换身份 · {who} 签署", { who: os.name(p.via.by), $ctx: "居民怎么进来的：原来的身份丢了，协调者把原身份的居民资格换到这个新身份上" });
  return t("{who} 准入", { who: os.name(p.via.by) });
}
/* 一个人在这座城里的角色：协调者（建城的人也是），另外可能是策展人、邀请人；在任的建城的人标记上多一个「一票」 */
export const roles = (p) => [...(p.role === "coord" ? [t("协调者")] : []), ...(p.curator ? [t("策展人")] : []), ...(p.inviter ? [t("邀请人")] : [])];
export const RoleTags = ({ p }) => <>{roles(p).map((r) => <i key={r} className="em-tag on">{r}</i>)}{p.one ? <i className="em-tag seal">{t("一票", { $ctx: "角色的标记：建城的人，一票任命、一票否决" })}</i> : null}</>;
export const viaTag = (k) => (k === "visa" ? t("待领签证") : k === "link" ? t("链接", { $ctx: "居民怎么进来的：凭邀请链接" })
  : k === "rekey" ? t("更换身份", { $ctx: "居民怎么进来的：原来的身份丢了，换到这个新身份上" }) : t("申请", { $ctx: "居民怎么进来的：申请以后被准入" }));

/* 这座城里有几位居民和这个人互相认识（申请时附上了两半，经关系的窗口问）：一个小标记 */
export function Known({ api, c, who }) {
  const n = api.knownBy(c, who).length;
  return n ? <span className="em-tag on">{t("{n} 位居民认识", { $ctx: "申请的小标记：城里有几位居民和这个人互相认识", n })}</span> : null;
}
/* 这个人住在我城的友城里：一个小标记，写着是哪座友城 */
export function Allied({ api, c, who }) {
  const xs = api.alliedOf(c, who);
  return xs.length ? <span className="em-tag on" title={xs.map((x) => x.name).join("、")}>{t("友城", { $ctx: "控制台的一区：建交了的城、来信、等回应的" })}</span> : null;
}

/* 一条议案的标题：任命、卸任协调者，更换一位协调者的身份 */
export function motionTitle(os, m) {
  if (m.kind === "rekey") return t("{old} 的身份更换为 {new}", { old: os.name(m.who), new: os.name(m.to), $ctx: "议案的标题：这位协调者的旧身份换成新身份" });
  return m.on ? t("任命 {who} 为协调者", { who: os.name(m.who) }) : t("{who} 卸任协调者", { who: os.name(m.who), $ctx: "议案的标题：让这位协调者卸任" });
}

/* ---------- 城志的一句话 ---------- */
/* 「命名」那一条的原名：内置应用按看的人的语言，工坊里的应用是签的时候记下的 */
/* pol: no list of built-in apps here; the name recorded when it was signed is the one there is */
const origOf = (e) => e.orig || e.market;

const rekeyText = (os, e) => {
  const v = { old: os.name(e.from), new: os.name(e.who) };
  return e.approve ? t("同意将 {old} 的身份更换为 {new}", v) : e.pending ? t("提议将 {old} 的身份更换为 {new}", v) : t("将 {old} 的身份更换为 {new}", v);
};
export function logText(os, e) {
  switch (e.type) {
    case "polis/found": return t("建立本城");
    /* pol: says which of the name and the description the change was to (LogEntry.fields) */
    case "polis/edit": { const name = e.fields?.includes("name"), about = e.fields?.includes("about");
      return name && !about ? t("修改城的名称") : about && !name ? t("修改城的简介") : t("修改城的名称和简介"); }
    case "polis/logo": return e.on ? t("更换城的标志") : t("移除城的标志");
    case "polis/home": return e.url ? t("将城的服务器设为 {host}", { host: hostOf(e.url) }) : t("停用城的自有服务器");
    case "polis/open": return e.open ? (e.slug ? t("公开本城 · {slug}", { slug: e.slug }) : t("公开本城")) : t("取消公开本城");
    case "polis/keys": { const what = { deepseek: "DeepSeek", soniox: "Soniox", openrouter: "OpenRouter" }[e.what] || e.what;
      /* pol: an empty key goes back to the host's own (svc-kit.ts) */
      return e.on === false ? t("{what} 改用主机的密钥", { what, $ctx: "城志：协调者清掉了本城自己的密钥，改用主机运营者配置的那把" }) : t("更换 {what} 密钥", { what }); }
    /* pol: an invitation admits one person, so its line has no count */
    case "polis/invite": return e.name ? t("签发待领签证「{name}」", { name: e.name }) : t("创建邀请链接");
    case "polis/revoke": return e.name ? t("撤回待领签证「{name}」", { name: e.name }) : t("撤回邀请链接");
    case "polis/admit": return e.via === "visa" ? t("领取待领签证「{name}」", { name: e.name }) : e.via === "link" ? t("经邀请链接入城") : t("准入 {who}", { who: os.name(e.who) });
    case "polis/join": return t("申请入城");
    /* pol: how joins are admitted, on the city's card */
    case "pol/admit": return e.on ? t("改为申请后直接入城", { $ctx: "城志：协调者把入城方式改成申请的人马上成为居民" }) : t("改为逐个审核入城申请", { $ctx: "城志：协调者把入城方式改成由协调者逐个审核" });
    /* pol: a resident leaves on their own (specs/city.md rule 3) */
    case "polis/leave": return t("离开本城");
    /* 同意（polis/approve）和并进别人提议里的 polis/coord 都是 e.approve（apps/embassy/model.js 的 cityLog） */
    /* pol: an app that came with pol has no listing in the city, so no record here names it */
    case "polis/delist": if (!(e.name || e.market)) return e.on ? t("在本城下架一个应用") : t("在本城恢复上架一个应用");
      return e.on ? t("在本城下架「{name}」", { name: e.name || e.market }) : t("在本城恢复上架「{name}」", { name: e.name || e.market });
    case "polis/feature": return e.market ? t("将「{name}」设为本城工坊的精选", { name: e.name || e.market }) : t("取消本城工坊的精选");
    case "polis/default": if (!(e.name || e.market)) return e.on ? t("将一个应用设为本城的默认安装") : t("取消一个应用的默认安装");
      return !e.on ? t("取消「{name}」的默认安装", { name: e.name || e.market })
      : e.version ? t("将本城的「{name}」指定为 {version}", { name: e.name || e.market, version: e.version }) : t("将「{name}」设为本城的默认安装", { name: e.name || e.market });
    /* 原名：内置应用按看的人的语言写（签的人记下的 orig 是他那时界面上的语言），工坊里的应用写签的时候记下的 */
    case "polis/appname": { const orig = origOf(e); return e.name ? t("将「{orig}」命名为「{name}」", { orig, name: e.name }) : t("恢复「{orig}」的原名", { orig }); }
    /* 更换身份（apps/embassy/model.js 的 cityLog）：生效了的、还在等票的提议、同意 */
    case "polis/rekey": return rekeyText(os, e);
    case "polis/coord": case "polis/approve": if (e.rekey) return rekeyText(os, e); return e.approve ? (e.on ? t("同意任命 {who} 为协调者", { who: os.name(e.who) }) : t("同意 {who} 卸任", { who: os.name(e.who), $ctx: "城志：签名的人同意让这位协调者卸任" }))
      : e.pending ? (e.on ? t("提议任命 {who} 为协调者", { who: os.name(e.who) }) : t("提议 {who} 卸任", { who: os.name(e.who), $ctx: "城志：签名的人提议让这位协调者卸任，还在等票" }))
      : e.on ? t("任命 {who} 为协调者", { who: os.name(e.who) }) : e.who === e.by ? t("卸任协调者", { $ctx: "城志：签名的人自己不再当协调者（名字写在前面）" })
      : t("提议 {who} 卸任 · 已生效", { who: os.name(e.who), $ctx: "城志：签名的人提议让这位协调者卸任，票已够，已经卸任" });
    case "polis/veto": return e.on ? t("否决「任命 {who} 为协调者」", { who: os.name(e.who) }) : t("否决「{who} 卸任协调者」", { who: os.name(e.who) });
    case "polis/object": return t("提出异议：{why}", { why: e.why, $ctx: "城志：签名的人对一条议案提出异议，后面是理由" });
    case "polis/curator": return e.on ? t("任命 {who} 为策展人", { who: os.name(e.who) }) : t("让 {who} 卸任策展人", { who: os.name(e.who), $ctx: "城志：签名的协调者让这个人不再当策展人" });
    case "polis/inviter": return e.on ? t("任命 {who} 为邀请人", { who: os.name(e.who) }) : t("让 {who} 卸任邀请人", { who: os.name(e.who), $ctx: "城志：签名的协调者让这个人不再当邀请人" });
    /* 改名字：前面写 TA 自己写的名字，不然改完了前后是同一个名字 */
    case "polis/name": {
      /* pol: a view does not read records; the person's own name is the shell's */
      const own = os.name(e.who);
      return e.name ? t("将 {who} 的名字改为「{name}」", { who: own, name: e.name }) : t("恢复 {who} 的自定名字", { who: own });
    }
    case "polis/ally": return e.on ? t("与 {city} 建交", { city: e.name || hostOf(e.url) }) : t("与 {city} 断交", { city: e.name || hostOf(e.url) });
    /* pol: 策展's word for a rejection is 驳回 */
    case "polis/review": return e.on ? t("通过「{title}」", { title: e.title || t("未命名") }) : t("驳回「{title}」", { title: e.title || t("未命名") });
    case "polis/lead": return e.who ? t("指派 {who} 管理「{title}」", { who: os.name(e.who), title: e.title || t("未命名") }) : t("取消「{title}」的活动管理者", { title: e.title || t("未命名") });
    case "polis/places": return t("修改常用地点 · {n} 个", { n: e.n });
    case "polis/decline": return e.title ? t("「{program}」未录取 {who}", { program: e.title, who: os.name(e.who) }) : t("拒绝 {who} 的申请", { who: os.name(e.who) });
    case "polis/program": return e.edit ? t("修改驻留计划「{program}」", { program: e.title }) : t("新建驻留计划「{program}」", { program: e.title });
    case "polis/enroll": return t("申请驻留「{program}」", { program: e.title });
    case "polis/cohort": return e.on ? t("「{program}」录取 {who}", { program: e.title, who: os.name(e.who) }) : t("撤回 {who} 在「{program}」的录取", { program: e.title, who: os.name(e.who) });
    case "polis/apply": return t("修改申请说明");
    case "ev/event": return t("代 {who} 录入「{title}」", { who: os.name(e.who), title: e.title || t("未命名") });
    case "arc/channel": return t("新建专题「{title}」", { title: e.title || t("未命名") });
    case "arc/connect": return e.on ? t("向专题「{title}」添加一件", { title: e.title || t("未命名") }) : t("从专题「{title}」移除一件", { title: e.title || t("未命名") });
    case "arc/weights": return t("修改档案馆设置");
    default: return e.type;
  }
}
/* pol: no 档案馆 or 友城 filter (nothing the log reads falls under them: pol has no allies, and the archive's records are not logged here);
   应用 is what 本城的应用 signs; the keys' filter has the name of their section */
export const KINDS = () => [["", t("全部")], ["gate", t("入城", { $ctx: "城志的类别：申请、准入" })], ["invite", t("邀请")], ["coord", t("协调者")], ["events", t("活动", { $ctx: "城志的类别：策展人、通过和退回活动" })], ["look", t("外观")],
  ["apps", t("应用", { $ctx: "城志的类别：本城的默认安装、下架" })], ["server", t("服务与密钥", { $ctx: "大使馆的一区：本城主机上的 AI、转写服务和它们的密钥" })]];
/* 城志里在别的应用里做的事：点开写着是在哪个应用里 */
export const APPS = () => ({ events: t("活动", { $ctx: "城志：这件事是在「活动」应用里做的" }), archive: t("档案馆", { $ctx: "城志：这件事是在「档案馆」应用里做的" }) });
