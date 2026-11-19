/* Carried from V0.2 (sibian-os src/lib/tape.js) for 档案馆's view: the pure parts the view reads. Reading tape/* records and who may record or fill (tape, mayRecord, mayFill, onAir) is the app's logic's and left out. */
/* 录音：一段录音从 tape/* 记录算出来。录制和档案馆（录音素材的那一页）都用；纯函数。
   - tape/take：一段录音，指着那一场；body { mime, started, tr? }，tr 是字幕译成哪种语言（BCP 47 的语言码，没有就是不翻）。
   - tape/part：切成的一段文件（每 5 分钟一段，能单独播放），指着那段录音；body { n, file（指纹）, size, t0, dur, mime, lv }，
     lv 是每秒一个 0–9 的音量，画波形用。文件本身按指纹存在服务器上（server/files.py 的 /files/）。
   - tape/mark：标重点，body { t }（从录音开头算的毫秒）。
   - tape/text：转写出来的字，body { segs: [{ t, d, sp, text }], tr? }，几分钟一条；tr 是这几分钟的译文（Soniox 一起译出来的，译文没有时刻）。
   - tape/fix：改一句字，body { t, text }；tape/who：给说话人起名字，body { sp, name }。
   - tape/tr：转写稿的逐句译文，body { lang, segs: [{ t, of, text }] }：t 是原文那一句的时刻；of 是原文那一句（算上改的字）的指纹（textMark），
     对不上就是原文后来改过；同一种语言、同一时刻后签的为准（录完以后用城的 DeepSeek 译，server/ai.py 的 transcript）。
   - tape/end：录完了。没签这一条、又好几分钟没动静的（手机没电了），也算录完了。
   都只认录的人（tape/take 的作者）签的、指着那段录音的；只有 tape/text、tape/tr 另认这一场的主办、记录员和城的协调者签的：
   录的人登不上时由他们补转写、译转写稿（mayFill，和 server/stt.py 的 may_fill 同一份名单）。
   现场的实时字幕不走签名记录（一秒好几条，太碎）：tape/take 里写着一把只用这一回的公钥（cap），
   字幕用它签，经中继的 cap:<这一场> 标签送到开着现场的设备，拿这把公钥验。字幕是原文最近两行 lines，要翻译的再带译文 tr 和语言 lang；
   转写停了、在等重连的，lines 是空的、带 st: "off"（写「字幕已暂停」）。 */
import { domain } from "../../../v02/lib/i18n.js";

const t = domain("os");
export const PART_MS = 5 * 60 * 1000;
/* 多久没动静就当录完了：一段文件五分钟，再宽出一点 */
export const QUIET_MS = 7 * 60 * 1000;
export const capTag = (eventId) => "cap:" + eventId.slice(0, 16);
const HEX = /^[0-9a-f]{64}$/;
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");

/* 字幕能译成的语言：界面带的这几种（Soniox 都能译）。显示名字交给 Intl.DisplayNames，按看的人的语言写 */
export const TR_LANGS = ["en", "zh", "ja", "ko", "th", "vi", "id", "hi", "es", "fr", "de", "pt", "ru"];
/* 转写稿的译文能选的语言（城的 DeepSeek 译，不受 Soniox 限制）：内置界面语言的那几种；码和 server/ai.py 收的一样是 BCP 47 */
export const TEXT_LANGS = ["zh", "zh-Hant", "en", "ja", "ko", "th", "vi", "id", "hi", "es", "fr", "de", "pt", "ru", "my"];
const LANG_CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
/* 一句原文的指纹：FNV-1a（32 位，8 个十六进制字），只用来认出原文改没改，不防伪（防伪靠签名） */
export function textMark(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}
export const trLang = (v) => (typeof v === "string" && TR_LANGS.includes(v) ? v : "");
/* Soniox 回来的字分成原文和译文（translation_status 是 translation 的是译文，没有时刻） */
export const isTranslation = (k) => k?.translation_status === "translation";
/* Soniox 回了错（error_code、error_type，紧跟着就断开）：换一把临时钥匙重连就好的是 retry（一条流满了五小时、临时钥匙到期、超时、忙、它那边出错）；
   要人去管的停下，why 是给录的人看的原因（账户余额或月度预算用完、钥匙不对、请求不对）。句子和服务器的回话（lib/said.js）是同一句 */
export function sttTrouble(j) {
  const code = Number(j?.error_code) || 0, type = String(j?.error_type || "");
  /* key：和钥匙有关（余额、预算、钥匙不对、没权限）。只有这几种值得请服务器再测城的钥匙、给协调者去配的链接 */
  if (code === 402 || /balance|budget/.test(type)) return { retry: false, key: true, why: t("Soniox 账户余额不足") };
  if (type === "temp_api_key_session_expired" || [408, 413, 429].includes(code) || code >= 500) return { retry: true, why: code === 429 ? t("转写服务繁忙，请稍后重试") : "" };
  return { retry: false, key: code === 401 || code === 403, why: t("转写服务出错") };
}
/* 断了以后隔几秒再连：越等越久，连着这么多回都没连上就停下，等录的人按「重试」（每一回都要用掉一把当天的转写钥匙） */
export const STT_WAIT = [2, 5, 10, 20, 40, 60, 60, 60];
/* 一条连接的字，时刻从那条连接开始送声音算；接上录音的时刻（offset 毫秒）。译文没有时刻，原样 */
export const shift = (k, offset) => (isTranslation(k) || !offset ? k
  : { ...k, start_ms: offset + (num(k.start_ms) ?? 0), end_ms: offset + (num(k.end_ms) ?? num(k.start_ms) ?? 0) });
/* 一串字切成一句一句（句号、问号、叹号，中英文都认），取最后几句当字幕 */
export function sentences(s) {
  return (String(s || "").match(/[^。！？!?.…\n]+[。！？!?.…]*/g) || []).map((x) => x.trim()).filter(Boolean);
}

/* 转写稿换成某种语言：每句带上译文和状态（ok 译过、stale 原文后来改过、none 没译）；lang 是 "" 就是原文 */
export function trLines(t, lang) {
  const m = lang ? t.langs.get(lang) : null;
  return t.segs.map((s) => {
    const x = m?.get(s.t);
    return { ...s, tr: x ? x.text : "", state: !lang ? "" : !x ? "none" : x.of === textMark(s.text) ? "ok" : "stale" };
  });
}
/* 这种语言还要译的句子：没译的、原文改过的 */
export const trTodo = (t, lang) => trLines(t, lang).filter((s) => s.state === "none" || s.state === "stale");
/* 译回来的一批（k → 译文）签成几条 tape/tr：of 照交出去的那一版原文算（译的时候原文又改了，这一句照样算过时），一条最多 60 句 */
export function trBodies(lang, got, sent) {
  const segs = Object.entries(got || {}).map(([k, text]) => ({ t: Number(k), text: String(text || "").trim() }))
    .filter((s) => Number.isInteger(s.t) && s.text && sent.has(s.t)).map((s) => ({ t: s.t, of: textMark(sent.get(s.t)), text: s.text.slice(0, 4000) }))
    .sort((a, b) => a.t - b.t);
  const out = [];
  for (let i = 0; i < segs.length; i += 60) out.push({ lang, segs: segs.slice(i, i + 60) });
  return out;
}
/* 看的人默认看哪种：有他界面语言的译文就给译文（zh-TW、zh-HK 认 zh-Hant；zh-CN 认 zh），没有就是原文（""） */
export function langFor(have, loc) {
  const l = String(loc || "");
  return [l, /^zh-(TW|HK|MO)\b|^zh-Hant/i.test(l) ? "zh-Hant" : "", l.split("-")[0]].find((c) => c && have.includes(c)) || "";
}

/* 说话人叫什么：起过名字用名字，没起就是「说话人 1」 */
export const speaker = (tp, sp) => (sp ? tp.names.get(sp) || t("说话人 {sp}", { sp }) : "");
/* 第几毫秒落在哪一段文件里、段里的第几毫秒 */
export function locate(t, ms) {
  for (const p of t.parts) if (ms < p.t0 + p.dur) return { part: p, at: Math.max(0, ms - p.t0) };
  const last = t.parts[t.parts.length - 1];
  return last ? { part: last, at: last.dur } : null;
}
/* 时长写成 12:31 或 1:12:08 */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const two = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}
/* 波形：所有段的音量接起来，压成 n 根柱子（0–1） */
export function bars(t, n = 120) {
  const lv = t.parts.map((p) => p.lv.padEnd(Math.round(p.dur / 1000), "0")).join("");
  if (!lv) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * lv.length) / n), b = Math.max(a + 1, Math.floor(((i + 1) * lv.length) / n));
    let m = 0;
    for (let j = a; j < b; j++) m = Math.max(m, +lv[j]);
    out.push(m / 9);
  }
  return out;
}

/* 把 Soniox 回来的字拼成一句一句：同一个说话人、停顿不到 1.5 秒、不太长，算一句。offset 是这一路声音从录音开头算的起点 */
export function joinTokens(tokens, offset = 0) {
  const out = [];
  let cur = null;
  for (const k of tokens) {
    if (!k || typeof k.text !== "string" || !k.text) continue;
    const t = offset + (num(k.start_ms) ?? 0), end = offset + (num(k.end_ms) ?? num(k.start_ms) ?? 0), sp = k.speaker == null ? "" : String(k.speaker);
    if (!cur || cur.sp !== sp || t - (cur.t + cur.d) > 1500 || cur.text.length > 120) {
      if (cur) out.push(cur);
      cur = { t, d: 0, sp, text: "" };
    }
    cur.text += k.text;
    cur.d = Math.max(cur.d, end - cur.t);
  }
  if (cur) out.push(cur);
  return out.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text);
}

/* 译文一句接一句：上一句的句号后面紧跟着字母的，补一个空格（中文、日文、韩文、泰文不补） */
const NO_SPACE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
export const glue = (a, b) => (/[.!?…]$/.test(a) && /^[\p{L}\p{N}]/u.test(b) && !NO_SPACE.test(b) ? a + " " + b : a + b);

/* ---------- 补转写：录完以后，把没字的几段交给 Soniox 的文件转写（server/stt.py 的 /stt/file） ---------- */
/* 一段里有字的时段：已有的每句前后各宽 20 秒（说话中间的停顿不算没字）；盖不住的时长有一分钟（短的一段是一半）就算缺字 */
const NEAR = 20000, HOLE = 60000;
/* 一条录音里要补的几段（tape() 算出来的）：缺字的、文件指纹不在 skip 里的（本机记着转过、没说话的几段）。
   补转写过的一段（里面有说话人写成「段号-…」的句子，见 fromFile）不再补：后面没人说话的那一截转了也还是没字 */
export function gaps(t, skip = []) {
  const done = new Set(skip);
  return t.parts.filter((p) => {
    const end = p.t0 + p.dur, mark = p.n + 1 + "-";
    if (done.has(p.file) || t.segs.some((s) => s.t >= p.t0 && s.t < end && s.sp.startsWith(mark))) return false;
    const cover = t.segs.map((s) => [Math.max(p.t0, s.t - NEAR), Math.min(end, s.t + s.d + NEAR)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
    let covered = 0, at = p.t0;
    for (const [a, b] of cover) { if (b <= at) continue; covered += b - Math.max(a, at); at = b; }
    return p.dur - covered >= Math.min(HOLE, p.dur / 2);
  });
}
/* 一段的文件转写（Soniox 回的字）变成一条 tape/text 的内容：字的时刻加上这一段的 t0 接到录音上；
   说话人只在一段之内分得清（每段单独转），写成「段号-说话人」（第 12 段的说话人 1 是 12-1），不和别的段的说话人 1 当成同一个人。
   和已有的字时间上重叠的句子不要（实时转写过的不重签）；录的时候选了翻译、这一段原来一个字都没有，才带上这一段的译文（译文没有时刻，分不开）。
   没有新的句子回 null，不签空记录 */
export function fromFile(tokens, part, t) {
  const toks = (Array.isArray(tokens) ? tokens : []).filter((k) => k && typeof k.text === "string");
  const end = part.t0 + part.dur, had = t.segs.filter((s) => s.t < end && s.t + s.d > part.t0);
  const overlaps = (s) => t.segs.some((x) => s.t <= x.t + x.d && x.t <= s.t + s.d);
  const segs = joinTokens(toks.filter((k) => !isTranslation(k)), part.t0).map((s) => ({ ...s, sp: s.sp ? `${part.n + 1}-${s.sp}`.slice(0, 8) : "" })).filter((s) => !overlaps(s));
  if (!segs.length) return null;
  const tr = had.length || !t.tr ? "" : toks.filter(isTranslation).reduce((a, k) => glue(a, k.text), "").trim();
  return { segs, ...(tr ? { tr } : {}) };
}
