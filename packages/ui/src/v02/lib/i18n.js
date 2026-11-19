/* 多语言（设计见 I18N.md）：协商语言、逐句挑译文、按 ICU MessageFormat 的常用部分排字、假语言。
   代码里写中文原文，按域取一个 t：
     const t = domain("events");
     t("还没有活动");
     t("{n} 位居民", { n });
     t("打开", { $ctx: "按钮：打开相机", $note: "扫码的纸里", $max: 12 });   // $ 开头的是给译者和抽取工具看的，不参与排字
     t("能读到的，它也送得出去", { $key: true });                             // 关键文案：只认自己人的译文
   一句的编号由「上下文 + 原文」算出来；译文按编号查，查不到就沿回退链往下，最后是原文。
   不要在模块顶层调 t：那时候语言包还没到，会一直是原文。
   这个文件在浏览器和 node（测试）里都能跑：碰 localStorage、navigator、document 之前都先看在不在。 */

export const SOURCE = "zh-Hans";
const PREF = "sibian-os:langs", OLD = "sibian-os:lang", CACHE = "sibian-os:l10n";
export const PSEUDO = "en-XA";

const store = {
  get(k) { try { return globalThis.localStorage?.getItem(k) ?? null; } catch (e) { return null; } },
  set(k, v) { try { globalThis.localStorage?.setItem(k, v); } catch (e) { /* 存不下就只这一次 */ } },
  del(k) { try { globalThis.localStorage?.removeItem(k); } catch (e) { /* 同上 */ } },
};

/* ---------- 编号：cyrb53，53 位，写成 base36，同步、够快 ---------- */
export function hashId(src, ctx = "") {
  const s = ctx ? ctx + "\u0004" + src : src;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}

/* ---------- 语言标记和回退链 ---------- */
const RTL = new Set(["ar", "he", "fa", "ur", "ps", "sd", "ug", "yi", "dv", "ckb", "syr"]);

/* 一个人写的语言，语言包可能挂在哪几个标记上（从细到粗）。繁体不落到简体：zh-Hant 的上一级是根，不是 zh */
export function candidates(tag) {
  let l;
  try { l = new Intl.Locale(tag); } catch (e) { return []; }
  const lang = l.language;
  if (lang === "zh") {
    const m = l.maximize();
    if (m.script !== "Hant") return [SOURCE];
    const out = [];
    if (m.region && m.region !== "TW") out.push("zh-Hant-" + m.region);
    if (m.region === "MO") out.push("zh-Hant-HK");
    out.push("zh-Hant");
    return out;
  }
  const out = [];
  if (l.script && l.region) out.push(`${lang}-${l.script}-${l.region}`);
  if (l.script) out.push(`${lang}-${l.script}`);
  if (l.region) out.push(`${lang}-${l.region}`);
  out.push(lang);
  return out;
}

/* 一个语言包的标记写成什么样：和 candidates 出来的某一个一样 */
export function canon(tag) { return candidates(tag)[0] || ""; }

/* 回退链：人选的语言（按先后）→ 英文 → 中文原文。
   读繁体的人缺一句时先看简体原文、再看英文：繁体译文照样优先，只是缺的那句不跳到英文 */
export function chainOf(prefs) {
  const out = [];
  for (const p of prefs) {
    if (p === PSEUDO) { if (!out.includes(PSEUDO)) out.push(PSEUDO); continue; }
    for (const c of candidates(p)) if (!out.includes(c)) out.push(c);
  }
  if (out.some((c) => c.startsWith("zh-Hant")) && !out.includes(SOURCE)) out.push(SOURCE);
  for (const x of ["en", SOURCE]) if (!out.includes(x)) out.push(x);
  return out;
}

export const dirOf = (tag) => (RTL.has(String(tag).split("-")[0]) ? "rtl" : "ltr");

/* 人选过的语言：存在这台设备上；没选过就跟着浏览器。旧版只存过 "zh" 或 "en" */
export function prefs() {
  try { const v = JSON.parse(store.get(PREF) || "null"); if (Array.isArray(v) && v.length) return v.filter((x) => typeof x === "string"); } catch (e) { /* 坏了就当没选过 */ }
  const old = store.get(OLD);
  if (old === "en") return ["en"];
  if (old === "zh") return [SOURCE];
  const nav = globalThis.navigator;
  const list = nav?.languages?.length ? [...nav.languages] : nav?.language ? [nav.language] : [SOURCE];
  return list;
}
export const chosen = () => store.get(PREF) != null || store.get(OLD) != null;
/* 换语言：空列表是「跟着浏览器」。换完由调用的人刷新页面 */
export function setPrefs(list) {
  store.del(OLD);
  if (list && list.length) store.set(PREF, JSON.stringify(list)); else store.del(PREF);
  store.del(CACHE);
  store.del(CACHE + "-rev");
  store.del(CACHE + "-os");
}

let CHAIN = chainOf(prefs());
export const chain = () => CHAIN;
/* 界面现在用哪门语言（回退链的第一个）；排日期、数字用的 locale（假语言按英文排） */
export const lang = () => CHAIN[0];
export const locale = () => (CHAIN[0] === PSEUDO ? "en" : CHAIN[0]);

/* ---------- 排字：ICU MessageFormat 第一版里常用的那一部分 ---------- */
/* 撇号：两个撇号是一个撇号；撇号后面紧跟 { } #（在复数里）才开始引用，到下一个撇号为止。英文里的 Don't 照常写 */
function parse(msg) {
  let i = 0;
  const fail = (why) => { throw new Error(`${why}（第 ${i} 个字）：${msg}`); };
  const ws = () => { while (i < msg.length && /\s/.test(msg[i])) i++; };
  const word = () => { const s = i; while (i < msg.length && /[^\s,{}]/.test(msg[i])) i++; return msg.slice(s, i); };
  function parts(inPlural, depth) {
    const out = [];
    let text = "";
    const flush = () => { if (text) { out.push(text); text = ""; } };
    while (i < msg.length) {
      const c = msg[i];
      if (c === "'") {
        if (msg[i + 1] === "'") { text += "'"; i += 2; continue; }
        const n = msg[i + 1];
        if (n === "{" || n === "}" || (inPlural && n === "#")) {
          const end = msg.indexOf("'", i + 1);
          if (end < 0) fail("引号没有收尾");
          text += msg.slice(i + 1, end).replace(/''/g, "'");
          i = end + 1;
          continue;
        }
        text += c; i++; continue;
      }
      if (c === "}") { if (depth === 0) fail("多了一个 }"); break; }
      if (c === "#" && inPlural) { flush(); out.push({ k: "#" }); i++; continue; }
      if (c === "{") { flush(); i++; out.push(arg()); continue; }
      text += c; i++;
    }
    flush();
    return out;
  }
  function arg() {
    ws();
    const n = word();
    if (!/^[A-Za-z_][\w]*$/.test(n)) fail("占位符的名字不对");
    ws();
    if (msg[i] === "}") { i++; return { n, k: "arg" }; }
    if (msg[i] !== ",") fail("占位符后面要是 , 或 }");
    i++; ws();
    const k = word();
    ws();
    if (k === "number" || k === "date" || k === "time") {
      let style = "";
      if (msg[i] === ",") { i++; ws(); style = word(); ws(); }
      if (msg[i] !== "}") fail("少了 }");
      i++;
      return { n, k, style };
    }
    if (k !== "plural" && k !== "select" && k !== "selectordinal") fail("不认得 " + k);
    if (msg[i] !== ",") fail(k + " 后面要有选项");
    i++;
    const opts = {};
    for (;;) {
      ws();
      if (msg[i] === "}") { i++; break; }
      if (i >= msg.length) fail("少了 }");
      const key = word();
      if (!key) fail("选项没有名字");
      if (key.startsWith("offset:")) continue;
      ws();
      if (msg[i] !== "{") fail("选项 " + key + " 后面要有 {");
      i++;
      opts[key] = parts(k !== "select", 1);
      if (msg[i] !== "}") fail("选项 " + key + " 没有收尾");
      i++;
    }
    if (!opts.other) fail(k + " 要有 other");
    return { n, k, opts };
  }
  const out = parts(false, 0);
  if (i < msg.length) fail("多了一个 }");
  return out;
}

const PARSED = new Map();
const parsed = (msg) => {
  let p = PARSED.get(msg);
  if (!p) { p = parse(msg); if (PARSED.size > 4000) PARSED.clear(); PARSED.set(msg, p); }
  return p;
};
const INTL = new Map();
const intl = (kind, loc, opts) => {
  const k = kind + "|" + loc + "|" + JSON.stringify(opts || {});
  let f = INTL.get(k);
  if (!f) {
    try { f = new Intl[kind](loc, opts); } catch (e) { f = new Intl[kind]("en", opts); }
    INTL.set(k, f);
  }
  return f;
};
const DATE = { short: { dateStyle: "short" }, medium: { dateStyle: "medium" }, long: { dateStyle: "long" }, full: { dateStyle: "full" } };
const TIME = { short: { timeStyle: "short" }, medium: { timeStyle: "medium" }, long: { timeStyle: "long" }, full: { timeStyle: "full" } };

/* pol：几点几分，各处一种写法（fmt.clock、fmt.stamp、fmt.time、句子里的 {t, time}）：用 12 小时制的语言交给 Intl（下午2:00、2:00 PM），
   中文的钟点不补零（9:30），别的 24 小时制语言照旧补零（08:00、19:30） */
const zh = (loc) => /^zh(-|$)/i.test(loc);
export function clockOpts(loc = locale()) {
  const cycle = intl("DateTimeFormat", loc, { hour: "numeric" }).resolvedOptions().hourCycle || "h23";
  return cycle === "h11" || cycle === "h12" || zh(loc) ? { hour: "numeric", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
}
/* pol：中文里汉字和拉丁字母、数字挨着的地方空一格（「Zuzalu ChiangMai 尚未启用观点归纳」「676 毫秒」）。
   只在填进句子的值的两边、带单位的数、相对时间里加；句子原文怎么写不动，日期（11月20日）照中文的写法不空 */
const HAN = /[㐀-鿿豈-﫿]/, LATIN = /[A-Za-z0-9]/;
const spaced = (loc, s) => (zh(loc) ? s.replace(/([㐀-鿿豈-﫿])(?=[A-Za-z0-9])|([A-Za-z0-9])(?=[㐀-鿿豈-﫿])/g, "$1$2 ") : s);

function render(ps, values, loc, num) {
  const gap = zh(loc);
  let s = "", latinEnd = false;
  /* 一个值：和前面的汉字之间、和后面的汉字之间各空一格 */
  const put = (x) => {
    if (gap && LATIN.test(x.charAt(0)) && HAN.test(s.slice(-1))) s += " ";
    s += x;
    latinEnd = gap && LATIN.test(x.slice(-1));
  };
  for (const p of ps) {
    if (typeof p === "string") { if (latinEnd && HAN.test(p.charAt(0))) s += " "; s += p; latinEnd = false; continue; }
    if (p.k === "#") { put(num == null ? "#" : intl("NumberFormat", loc).format(num)); continue; }
    const v = values?.[p.n];
    if (p.k === "arg") { put(v == null ? `{${p.n}}` : String(v)); continue; }
    if (p.k === "number") { put(v == null ? "" : intl("NumberFormat", loc, p.style === "percent" ? { style: "percent" } : p.style === "integer" ? { maximumFractionDigits: 0 } : undefined).format(Number(v))); continue; }
    if (p.k === "date" || p.k === "time") { put(v == null ? "" : intl("DateTimeFormat", loc, p.k === "date" ? DATE[p.style] || DATE.medium : p.style && p.style !== "short" ? TIME[p.style] || clockOpts(loc) : clockOpts(loc)).format(new Date(v))); continue; }
    if (p.k === "select") { put(render(p.opts[String(v)] || p.opts.other, values, loc, num)); continue; }
    const n = Number(v);
    const exact = p.opts["=" + n];
    const cat = exact ? null : intl("PluralRules", loc, p.k === "selectordinal" ? { type: "ordinal" } : undefined).select(n);
    put(render(exact || p.opts[cat] || p.opts.other, values, loc, n));
  }
  return s;
}

export function format(msg, values, loc = locale()) {
  return render(parsed(msg), values, loc, null);
}

/* 一句的「形状」：用到了哪些占位符、各是什么类型。译文和原文的形状要一样 */
function shape(msg) {
  const out = new Map();
  const walk = (ps) => {
    for (const p of ps) {
      if (typeof p === "string" || p.k === "#") continue;
      out.set(p.n, p.k === "selectordinal" ? "plural" : p.k === "time" ? "date" : p.k);
      if (p.opts) for (const o of Object.values(p.opts)) walk(o);
    }
  };
  walk(parse(msg));
  return out;
}

/* 验一句译文：能解析、占位符和原文一样、不带 HTML、不超过长度上限。对就返回 null，不对返回一句为什么 */
export function check(src, text, max = 0) {
  if (typeof text !== "string" || !text.trim()) return "空的";
  let a, b;
  try { a = shape(src); } catch (e) { return "原文解析不了：" + e.message; }
  try { b = shape(text); } catch (e) { return "解析不了：" + e.message; }
  /* 名字要一样；类型可以不同：原文的 {n}，译文按自己语言的需要写成复数、选择都行（Fluent 说的「不对称」） */
  for (const n of a.keys()) if (!b.has(n)) return `少了占位符 {${n}}`;
  for (const n of b.keys()) if (!a.has(n)) return `多了占位符 {${n}}`;
  if (/<[a-z/!]/i.test(text) && !/<[a-z/!]/i.test(src)) return "带了 HTML";
  if (max && [...format(text, dummy(a))].length > max * 1.5) return "太长";
  return null;
}
const dummy = (sh) => Object.fromEntries([...sh].map(([n, k]) => [n, k === "date" ? 0 : k === "plural" || k === "number" ? 2 : "x"]));

/* 内置语言包以外的译文只当文字：换掉能拼出标记、跳出属性的几个字 */
export const clean = (text) => String(text).replace(/[<>"`&]/g, (c) => ({ "<": "‹", ">": "›", '"': "”", "`": "｀", "&": "＆" }[c]));

/* 假语言：把一句拉长四成、字母加上附加符号，两头加 ⟦ ⟧。没套上的就是没接进来的字 */
const ACCENT = { a: "á", b: "ƀ", c: "ç", d: "ð", e: "é", f: "ƒ", g: "ĝ", h: "ĥ", i: "í", j: "ĵ", k: "ķ", l: "ļ", m: "ɱ", n: "ñ", o: "ó", p: "þ", q: "ǫ", r: "ŕ", s: "š", t: "ţ", u: "ú", v: "ṽ", w: "ŵ", x: "ẋ", y: "ý", z: "ž",
  A: "Á", B: "Ɓ", C: "Ç", D: "Ð", E: "É", F: "Ƒ", G: "Ĝ", H: "Ĥ", I: "Í", J: "Ĵ", K: "Ķ", L: "Ļ", M: "Ṁ", N: "Ñ", O: "Ó", P: "Þ", Q: "Ǫ", R: "Ŕ", S: "Š", T: "Ţ", U: "Ú", V: "Ṽ", W: "Ŵ", X: "Ẋ", Y: "Ý", Z: "Ž" };
export function pseudo(s) {
  const body = [...s].map((c) => ACCENT[c] || c).join("");
  const pad = Math.max(1, Math.round([...s].length * 0.4));
  return "⟦" + body + " " + "·".repeat(pad) + "⟧";
}

/* ---------- 逐句挑译文 ----------
   layers：[{ domain, locale, tier, entries: { 编号: 译文 }, safe, at }]。tier 越小越先：
     1 我自己的，2 我点了「用这个」的，3 自己人的（友人、同城居民），4 作者自带的（内置语言包、工坊应用作者的），5 机翻（我住的城加速的）。
   safe：关键文案认不认它（1、3、4 认）。meta：{ 域: { prev: { 新编号: [旧编号…] }, key: [关键文案的编号…] } }。
   返回 Map<域, Map<编号, { text, loc, tier, stale }>>：沿回退链一门一门看，每门语言里先挑编号对得上的，再用「原文改过」前的旧译文（标过时）。 */
export function resolve(chainList, layers, meta = {}) {
  const out = new Map();
  const doms = new Set(layers.map((l) => l.domain));
  for (const d of doms) {
    const got = new Map(), keys = new Set(meta[d]?.key || []), prev = meta[d]?.prev || {};
    const mine = layers.filter((l) => l.domain === d).sort((a, b) => a.tier - b.tier || (b.at || 0) - (a.at || 0));
    for (const loc of chainList) {
      if (loc === SOURCE) break;
      const here = new Map();
      for (const l of mine) {
        if (l.locale !== loc) continue;
        for (const [id, text] of Object.entries(l.entries || {})) {
          if (here.has(id) || typeof text !== "string" || !text) continue;
          if (keys.has(id) && !l.safe) continue;
          here.set(id, { text: l.tier === 4 && l.builtin ? text : clean(text), loc, tier: l.tier, stale: false });
        }
      }
      for (const [id, e] of here) if (!got.has(id)) got.set(id, e);
      for (const [id, olds] of Object.entries(prev)) {
        if (got.has(id)) continue;
        const old = olds.map((o) => here.get(o)).find((e) => e && (!keys.has(id) || e.tier !== 5));
        if (old) got.set(id, { ...old, stale: true });
      }
    }
    out.set(d, got);
  }
  return out;
}

/* 回退链里真要载语言包的那几门：挑译文走到原文就停（上面的 resolve），原文后面的一门也用不上 */
export function packsFor(chainList) {
  const stop = chainList.indexOf(SOURCE);
  return stop < 0 ? [...chainList] : chainList.slice(0, stop);
}

/* 第一次来（这台设备上还没存过译文）时开机要载哪几门语言包：结果和 packsFor(chainOf(语言们)) 一样，只列 have 里有的。
   它不用这个文件里别的东西，构建时原样写进 index.html 的 head（vite.config.ts 的 bootWave）：HTML 一到就开始下语言包，
   不用等主包下完、跑起来才发现要它。和 chainOf 对得上由 test/i18n.test.mjs 钉着 */
export function firstPacks(langs, have) {
  const out = [], add = (l) => { if (have.includes(l) && !out.includes(l)) out.push(l); };
  let hant = false;
  for (const tag of langs) {
    let l;
    try { l = new Intl.Locale(tag); } catch (e) { continue; }
    if (l.language === "zh") {
      const m = l.maximize();
      if (m.script !== "Hant") return out;
      if (m.region && m.region !== "TW") add("zh-Hant-" + m.region);
      if (m.region === "MO") add("zh-Hant-HK");
      add("zh-Hant");
      hant = true;
      continue;
    }
    if (l.script && l.region) add(`${l.language}-${l.script}-${l.region}`);
    if (l.script) add(`${l.language}-${l.script}`);
    if (l.region) add(`${l.language}-${l.region}`);
    add(l.language);
  }
  if (!hant) add("en");
  return out;
}

/* ---------- 现在用着的译文 ---------- */
let DICT = new Map(), CACHED_REV = "";

/* 装上挑好的译文，顺手记在这台设备上：下次打开不等网络、不等语言包，直接用。
   rev 是挑的时候那一版内置语言包的指纹（l10n/load.js）：下次开机对得上，就不等语言包 */
export function use(dict, { save = true, rev = "" } = {}) {
  DICT = dict;
  if (save) {
    const plain = {};
    for (const [d, m] of dict) plain[d] = Object.fromEntries([...m].map(([id, e]) => [id, [e.text, e.loc, e.stale ? 1 : 0, e.tier]]));
    store.set(CACHE, JSON.stringify({ chain: CHAIN.join(","), rev, dict: plain }));
    /* 页面 head 里的两段内联脚本开机就要读：一个只要版本号（要不要提前下语言包），一个只要加载页那几句（os 域）。
       各存一小份，省得它们为了一个数、几句话把整本译文都解析一遍（慢手机上各要好几毫秒，挡着第一帧） */
    store.set(CACHE + "-rev", rev);
    store.set(CACHE + "-os", JSON.stringify(plain.os || {}));
    CACHED_REV = rev;
  }
  page();
  /* 开场页是内联的，引用不了这个模块：发个事件让它重读这台设备上的那份 */
  try { globalThis.dispatchEvent?.(new Event("sibian:l10n")); } catch (e) { /* 没有 window（测试里）就算了 */ }
}

function fromCache() {
  try {
    const c = JSON.parse(store.get(CACHE) || "null");
    if (!c || c.chain !== CHAIN.join(",")) return;
    CACHED_REV = typeof c.rev === "string" ? c.rev : "";
    DICT = new Map(Object.entries(c.dict).map(([d, m]) => [d, new Map(Object.entries(m).map(([id, [text, loc, stale, tier]]) => [id, { text, loc, stale: !!stale, tier }]))]));
  } catch (e) { /* 坏了就等语言包 */ }
}
fromCache();
/* 存在这台设备上的译文是哪一版语言包挑出来的（没有存着的就是空串） */
export const cachedRev = () => CACHED_REV;

/* pol：换语言不刷新页面。记下选择（setPrefs），重算回退链，再载这条链要的语言包、挑译文（l10n/load.js 的 bootL10n）；
   挑好了 use() 改 <html lang dir>、发 sibian:l10n，页面照新的字重画。语言包没载上就先用原文，不留上一门语言的字 */
export async function applyPrefs(list) {
  setPrefs(list);
  CHAIN = chainOf(prefs());
  try {
    const { bootL10n } = await import("../l10n/load.js");
    await bootL10n();
  } catch (e) {
    use(new Map(), { save: false });
    throw e;
  }
}

/* <html lang dir> 跟着回退链的第一个语言 */
function page() {
  const el = globalThis.document?.documentElement;
  if (!el) return;
  const l = lang() === PSEUDO ? "en" : lang();
  el.lang = l;
  el.dir = dirOf(l);
}
page();

/* 一个域现在挑好的全部译文：{ 编号: [译文, 语言] }（交给工坊应用的隔离框，框里的 os.t 同步查） */
export const dictOf = (d) => Object.fromEntries([...(DICT.get(d) || [])].map(([id, e]) => [id, [e.text, e.loc === PSEUDO ? "en" : e.loc]]));

/* 取一个域的 t。编号记住了，同一句不重复算 */
export function domain(d) {
  const ids = new Map();
  const t = (src, values) => {
    const ctx = values?.$ctx || "";
    const k = ctx + "\u0004" + src;
    let id = ids.get(k);
    if (!id) { id = hashId(src, ctx); ids.set(k, id); }
    const hit = DICT.get(d)?.get(id);
    let s;
    try { s = hit ? format(hit.text, values, hit.loc === PSEUDO ? "en" : hit.loc) : format(src, values, SOURCE); }
    catch (e) { try { s = format(src, values, SOURCE); } catch (x) { s = src; } }
    return CHAIN[0] === PSEUDO ? pseudo(s) : s;
  };
  t.domain = d;
  t.id = (src, ctx = "") => hashId(src, ctx);
  return t;
}

/* 清单里的名字、介绍：和界面上的字同一套，上下文是 manifest.name / manifest.about */
export const named = (m) => (m?.id && m.name ? domain(m.id)(m.name, { $ctx: "manifest.name" }) : m?.name || "");
/* 在一座城里叫什么：这座城的协调者起的名字（lib/polis.js 的 polis/appname，城的视图上的 apps）在前，没起就是清单里的名字。
   c 是 os.city.now() 给的那种城（没有城是 null）。内核的确认框不用它，照旧写原名 */
export const namedIn = (m, c) => (m?.id && c?.apps?.get?.(m.id)) || named(m);
export const about = (m) => (m?.id && m.about ? domain(m.id)(m.about, { $ctx: "manifest.about" }) : m?.about || "");

/* ---------- 按当前语言排日期、数字、相对时间、列表 ---------- */
export const fmt = {
  date: (d, style = "medium") => intl("DateTimeFormat", locale(), DATE[style] || DATE.medium).format(new Date(d)),
  time: (d, style = "short") => (style === "short" || !TIME[style] ? fmt.clock(d) : intl("DateTimeFormat", locale(), TIME[style]).format(new Date(d))),
  /* pol：几点几分（clockOpts）；timeZone 不给是本机的时区 */
  clock: (d, timeZone) => intl("DateTimeFormat", locale(), timeZone ? { ...clockOpts(), timeZone } : clockOpts()).format(new Date(d)),
  /* 不给 opts：年月日加几点几分，钟点和 fmt.clock 一样 */
  dateTime: (d, opts) => intl("DateTimeFormat", locale(), opts || { year: "numeric", month: "short", day: "numeric", ...clockOpts() }).format(new Date(d)),
  /* 从哪天到哪天：同一年、同一个月的只写一次（Intl 的 formatRange） */
  dateRange(a, b, style = "medium") {
    const f = intl("DateTimeFormat", locale(), DATE[style] || DATE.medium);
    return typeof f.formatRange === "function" ? f.formatRange(new Date(a), new Date(Math.max(a, b))) : f.format(new Date(a)) + " – " + f.format(new Date(b));
  },
  /* 月、日、时、分：列表里常用的那种短写法 */
  stamp: (d) => intl("DateTimeFormat", locale(), { month: "numeric", day: "numeric", ...clockOpts() }).format(new Date(d)),
  /* 带单位的数，中文里数和单位之间空一格（676 毫秒） */
  number: (n, opts) => { const loc = locale(), s = intl("NumberFormat", loc, opts).format(n); return opts?.style === "unit" ? spaced(loc, s) : s; },
  list: (items, type = "conjunction") => intl("ListFormat", locale(), { type }).format(items.map(String)),
  /* 文件多大：不到 1 MB 写 kB，再大写 MB（一位小数）。按 1000 进位：Intl 的 megabyte、kilobyte 就是 1000 进位的单位，
     按 1024 算却写 MB，200_000_000 字节会显示成 190.7 MB（pol 改） */
  bytes: (n) => (n >= 1e6 ? fmt.number(n / 1e6, { style: "unit", unit: "megabyte", unitDisplay: "short", maximumFractionDigits: 1 })
    : fmt.number(Math.max(1, Math.ceil(n / 1000)), { style: "unit", unit: "kilobyte", unitDisplay: "short" })),
  /* 多久以前：刚刚、3 分钟前、2 小时前、昨天…… */
  ago(t, now = Date.now()) {
    const s = Math.round((t - now) / 1000), a = Math.abs(s), loc = locale();
    const r = intl("RelativeTimeFormat", loc, { numeric: "auto" });
    const say = (n, unit) => spaced(loc, r.format(n, unit));
    if (a < 45) return say(0, "second");
    if (a < 3600) return say(Math.round(s / 60), "minute");
    if (a < 86400) return say(Math.round(s / 3600), "hour");
    if (a < 86400 * 30) return say(Math.round(s / 86400), "day");
    if (a < 86400 * 365) return say(Math.round(s / (86400 * 30)), "month");
    return say(Math.round(s / (86400 * 365)), "year");
  },
  /* 一门语言用它自己的话怎么叫：English、ไทย、中文（繁體） */
  language(tag, inLang = tag) {
    try { return intl("DisplayNames", inLang === PSEUDO ? "en" : inLang, { type: "language" }).of(tag) || tag; } catch (e) { return tag; }
  },
};

/* 一长串字四个一组：账号 1fc8 6bdc c78a 64b1，恢复密钥也这样 */
export const groups = (s, n = 4) => String(s).replace(new RegExp(`(.{${n}})(?=.)`, "g"), "$1 ");
