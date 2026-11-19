/* The part of V0.2's lib/tape.js the recorder's page needs (sibian-os src/lib/tape.js), kept as it was: the length of a
   file, the caption languages, how Soniox's words are joined into sentences and translations, and what its errors mean.
   How a take is folded from its records is 录制's own side now (market/tape); the languages come from its contract. */
import { domain } from "../../../v02/lib/i18n.js";
import { TR_LANGS } from "@pol/app-kit/views/tape";

export { TR_LANGS };
const t = domain("os");
export const PART_MS = 5 * 60 * 1000;
/* 多久没动静就当录完了：一段文件五分钟，再宽出一点 */
export const QUIET_MS = 7 * 60 * 1000;
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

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

/* 时长写成 12:31 或 1:12:08 */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const two = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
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
