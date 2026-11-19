/* 录制's page side: the part of V0.2's src/apps/tape/index.js that works the page, kept as it was where it could be.
   - The recording is cut every five minutes into a file that plays on its own; each one is recorded (api.part) and its bytes
     handed to the city (api.keep). The meter draws the level and keeps one loudness a second for the file.
   - The same sound goes to Soniox to be written down, with a key from the city's speech-to-text service (api.transcribe);
     what comes back is joined into sentences and recorded once a minute (api.text). It reconnects when the line drops and
     stops, saying why, when someone has to act; the recorder presses 重试.
   - 标重点 records a moment (api.mark); a photo goes into the event's channel (api.photo). Stopping ends the take and puts
     it into the archive (api.end).
   What changed from V0.2: the records are written by the app (market/tape), through `app`; the files and the
   speech-to-text key wait for the city's services, so `keep`, `photo` and `transcribe` say so, and until they exist a
   file is not kept anywhere (the part stays 未上传). The live captions V0.2 sent to the event's live page went through
   the speech-to-text service with a one-time key; they come back with that service. 离线 is the browser's own word. */
import { sha256 } from "../../v02/lib/sign.js";
import { shrink } from "../../v02/lib/image.js";
import { hold } from "../../v02/lib/fresh.js";
import { cityOff, keyGate, keysHref } from "../../v02/lib/city-off.js";
import { domain } from "../../v02/lib/i18n.js";
import { PART_MS, joinTokens, clock, isTranslation, sentences, sttTrouble, STT_WAIT, shift, glue } from "./lib/tape.js";

const t = domain("tape");

const SONIOX = "wss://stt-rt.soniox.com/transcribe-websocket";

/* A data: address (image.js's shrink) as its bytes and type. */
function bytesOf(src) {
  const [head, data] = String(src).split(",", 2);
  const type = /^data:([^;,]+)/.exec(head)?.[1] || "application/octet-stream";
  const bin = atob(data || "");
  return { type, bytes: Uint8Array.from(bin, (c) => c.charCodeAt(0)) };
}

/** @param {import("../../os.ts").ViewOs} os @param {import("@pol/app-kit/views/tape").TapeApi} app */
export function flows(os, app) {
  const changes = new Set();
  let soon = 0;
  const changed = () => { if (soon) return; soon = requestAnimationFrame(() => { soon = 0; for (const fn of [...changes]) fn(); }); };
  let rec = null;
  const me = () => app.me;

  /* ---------- 正在录的这一段 ---------- */
  async function start(e) {
    if (rec) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error(t("此浏览器不支持录音"));
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
    /* 转写开着才翻译：字幕译成的语言记进这段录音 */
    const tr = app.sttOn(e) ? app.trTo() : "";
    let take;
    try { take = await app.begin(e.id, { mime, ...(tr ? { tr } : {}) }); } catch (x) { stream.getTracks().forEach((tk) => tk.stop()); throw x; }
    const started = Date.now();
    /* stt：转写到哪一步（"" 没开、wait 在连、on 在转、retry 断了等着重连、failed 停了，why 是原因）；tries 连着几回没连上 */
    rec = { e, take, started, stream, mime, n: 0, marks: 0, sent: 0, levels: [], shown: [], partial: "", finals: [], lastT: -1, stt: "", why: "", tries: 0, photos: [],
      tr, trDone: "", trPartial: "", trSent: 0,
      /* 录着的时候新版接手也不重新载入：载入会掐掉录音机，最后一段就丢了（lib/fresh.js） */
      held: hold() };
    try { rec.lock = await navigator.wakeLock?.request("screen"); } catch (x) { /* 屏幕常亮要不到也照录 */ }
    const r = rec;
    r.flush = setInterval(() => flushText(r), 60000);
    meter();
    segment();
    transcribe();
    changed();
  }

  /* 一段文件：五分钟到了就停下这一个、马上接着录下一个，每一段都是完整能播的文件 */
  function segment() {
    const r = rec;
    if (!r || r.closing) return;
    const mr = new MediaRecorder(r.stream, { ...(r.mime ? { mimeType: r.mime } : {}), audioBitsPerSecond: 64000 });
    const chunks = [], n = r.n++, t0 = Date.now() - r.started, lv = [];
    r.segLv = lv;
    mr.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
    mr.onstop = () => finish(r, n, t0, Date.now() - r.started - t0, chunks, lv.join(""));
    mr.start(1000);
    r.mr = mr;
    r.timer = setTimeout(() => { if (rec === r && !r.closing) { mr.stop(); segment(); } }, PART_MS);
  }
  async function finish(r, n, t0, dur, chunks, lv) {
    if (!chunks.length) return;
    try {
      const blob = new Blob(chunks, { type: r.mime || chunks[0].type });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const fid = await sha256(bytes);
      /* 先签这一段的记录，再把文件交给城 */
      await app.part(r.take, { n, file: fid, size: blob.size, t0, dur, mime: blob.type, lv });
      changed();
      try { await app.keep(bytes, blob.type); r.sent += dur; } catch (x) { /* 城还收不了文件：这一段算未上传 */ }
      changed();
    } catch (x) { os.toast(x.message, true); }
  }

  /* 音量：画电平，也每秒记一个 0–9 存进这一段（档案馆里画波形） */
  function meter() {
    const r = rec, AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC(), an = ac.createAnalyser();
    an.fftSize = 1024;
    ac.createMediaStreamSource(r.stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let sec = [];
    r.ac = ac;
    r.meter = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (const x of buf) s += x * x;
      const v = Math.min(1, Math.sqrt(s / buf.length) * 5);
      r.levels = [...r.levels.slice(-47), v];
      sec.push(v);
      if (sec.length >= 5) { r.segLv?.push(Math.min(9, Math.round(Math.max(...sec) * 9))); sec = []; }
      changed();
    }, 200);
  }

  /* 转写：要一把临时钥匙，连 Soniox，另开一路录音一边录一边送过去；回来的字拼成句，每分钟签一条。
     一条连接断了：过一会儿再要一把新钥匙接着连，越等越久；城的账户余额用完了、钥匙不对，或者连着 STT_WAIT 那么多回都没连上：停下，写明原因和「重试」 */
  async function transcribe() {
    const r = rec;
    if (!r || r.closing || r.ws || r.asking) return;
    clearTimeout(r.again); r.again = 0;
    /* 转写没开（城还没有转写服务）：停下，留着「重试」 */
    if (!app.sttOn(r.e)) { if (r.stt) stopped(r, ""); return; }
    const polis = r.e.polis || "";
    r.asking = true;
    try {
      /* 城的 Soniox 余额已用完、密钥无效：不去要钥匙，停下写明原因（协调者多一个去配的链接） */
      const city = !!(polis && os.city.get(polis)?.members?.has(me()) && (await os.city.keyNow("soniox", polis))?.on);
      if (rec !== r || r.closing || r.ws) return;
      if (city && r.force) {
        r.force = false;
        r.stt = "wait"; r.why = ""; r.whyHref = "";
        changed();
        const before = os.city.key("soniox", polis)?.at || 0;
        const s = await os.city.recheck("soniox", polis);
        if (rec !== r || r.closing || r.ws) return;
        if (s?.on && (s.at || 0) > before && (s.state === "empty" || s.state === "invalid")) {
          const gate = await keyGate(os, polis, ["soniox"]);
          if (rec !== r || r.closing || r.ws) return;
          if (gate.stop) return stopped(r, gate.stop.text, gate.stop.href);
        }
      } else if (city) {
        r.force = false;
        const gate = await keyGate(os, polis, ["soniox"]);
        if (rec !== r || r.closing || r.ws) return;
        const at = os.city.key("soniox", polis)?.at || 0;
        if (gate.stop && !(r.okAt != null && at <= r.okAt)) return stopped(r, gate.stop.text, gate.stop.href);
      }
      r.force = false;
      r.stt = r.tries ? "retry" : "wait";
      changed();
      const k = await app.transcribe(r.take);
      if (rec !== r || r.closing || r.ws) return;
      connect(r, k);
    } catch (x) {
      /* 要钥匙没要到：网络不通、Soniox 忙的，过一会儿再要；城的钥匙不对、余额用完、城没开的，停下 */
      if (rec !== r || r.closing) return;
      if (!x.status) again(r, t("无法连接转写服务"));
      else if (x.status === 502 && ![401, 402, 403].includes(x.up)) again(r, x.message);
      else stopped(r, x.message);
    } finally { r.asking = false; }
  }
  function connect(r, k) {
    /* 钥匙放在握手里（Soniox 的 protocols 写法）；老式的临时钥匙放不进握手，照旧放第一条消息 */
    const hello = !/^snx_temp_\w+$/.test(k.api_key || "");
    const ws = hello ? new WebSocket(SONIOX) : new WebSocket(SONIOX, ["soniox-api-key", k.api_key]);
    let mr = null, off = 0, opened = 0, trouble = null, heard = false;
    r.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ ...(hello ? { api_key: k.api_key } : {}), model: k.model || "stt-rt-v5", audio_format: "auto", language_hints: ["zh", "en"], enable_speaker_diarization: true,
        ...(r.tr ? { translation: { type: "one_way", target_language: r.tr } } : {}) }));
      /* 每条连接一个新的录音机：Soniox 要从文件头开始的一路声音；这条连接上字的时刻从这一刻算 */
      opened = Date.now();
      off = opened - r.started;
      mr = new MediaRecorder(r.stream, r.mime ? { mimeType: r.mime } : {});
      mr.ondataavailable = (ev) => { if (ev.data.size && ws.readyState === 1) ws.send(ev.data); };
      mr.start(250);
      r.mr2 = mr;
      r.stt = "on"; r.why = ""; r.whyHref = "";
      changed();
    };
    ws.onmessage = (m) => {
      let j;
      try { j = JSON.parse(m.data); } catch (x) { return; }
      if (j.error_code || j.error_message) { trouble = sttTrouble(j); return; }
      if (!heard) { heard = true; if (r.e.polis) r.okAt = Math.max(r.okAt ?? 0, os.city.key("soniox", r.e.polis)?.at || 0); }
      /* 原文按时刻拼句；译文没有时刻，接成一长串，字幕取最后两句 */
      const toks = j.tokens || [];
      for (const k of toks) if (k.is_final) { if (isTranslation(k)) r.trDone = glue(r.trDone, k.text); else r.finals.push(shift(k, off)); }
      r.partial = toks.filter((k) => !k.is_final && !isTranslation(k)).map((k) => k.text).join("");
      r.trPartial = toks.filter((k) => !k.is_final && isTranslation(k)).map((k) => k.text).join("");
      if (r.trPartial && /[.!?…]$/.test(r.trDone) && /^\p{L}/u.test(r.trPartial) && !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u.test(r.trPartial)) r.trPartial = " " + r.trPartial;
      /* 字幕只要最后几句：一场下来几万个字，只拿最后一截拼 */
      r.shown = joinTokens(r.finals.slice(-400)).slice(-6);
      if (j.finished) r.done?.();
      changed();
    };
    ws.onclose = () => {
      if (mr && mr.state !== "inactive") mr.stop();
      if (r.ws === ws) r.ws = null;
      r.done?.();
      if (rec !== r || r.closing) return;
      r.partial = ""; r.trPartial = "";
      /* 好好转过一阵（一分钟以上）才断的，从头数等多久 */
      if (opened && Date.now() - opened > 60000) r.tries = 0;
      if (trouble && !trouble.retry) {
        const p = r.e.polis, city = !!(trouble.key && p && usesCity(p));
        let href = "";
        try { href = city && os.city.can("manage", me(), p) ? keysHref(p) : ""; } catch (x) {}
        stopped(r, trouble.why, href);
        if (city) os.city.recheck("soniox", p);
      } else again(r, trouble?.why || "");
    };
  }
  /* 这一场转写用的是不是城的 Soniox 钥匙 */
  const usesCity = (p) => { try { return !!(os.city.get(p)?.members?.has(me()) && os.city.key("soniox", p)?.on); } catch (x) { return false; } };
  /* 过一会儿再连；连着好几回都没连上就停下 */
  function again(r, why) {
    if (r.tries >= STT_WAIT.length) return stopped(r, why || t("无法连接转写服务"));
    r.stt = "retry"; r.why = why; r.whyHref = "";
    r.again = setTimeout(() => transcribe(), STT_WAIT[r.tries++] * 1000);
    changed();
  }
  function stopped(r, why, href = "") { r.stt = "failed"; r.why = why; r.whyHref = href; changed(); }
  /* 录的人按「重试」：从头数 */
  function retrySTT() {
    const r = rec;
    if (!r || r.closing || r.ws || !["failed", "retry"].includes(r.stt)) return;
    r.tries = 0;
    r.force = true;
    transcribe();
  }

  /* 最后一句可能还在长，不急着签；收尾的时候全签 */
  async function flushText(r) {
    const segs = joinTokens(r.finals), ready = (r.closing ? segs : segs.slice(0, -1)).filter((s) => s.t > r.lastT);
    if (!ready.length) return;
    r.lastT = ready[ready.length - 1].t;
    const trAll = r.trDone + (r.closing ? r.trPartial : ""), tr = r.tr ? trAll.slice(r.trSent).trim() : "";
    r.trSent = trAll.length;
    await app.text(r.take, ready, tr || undefined);
  }

  async function mark() {
    const r = rec;
    if (!r) return;
    await app.mark(r.take, Date.now() - r.started);
    r.marks++;
    changed();
  }
  async function photo(file) {
    const r = rec;
    if (!r || !file) return;
    const img = await shrink(file);
    const { bytes, type } = bytesOf(img.src);
    await app.photo(r.take, { bytes, type, w: img.w, h: img.h, title: t("现场 · {time}", { time: clock(Date.now() - r.started) }).slice(0, 60) });
    r.photos = [...r.photos, img.src].slice(-6);
    changed();
  }

  async function stop() {
    const r = rec;
    if (!r || r.closing) return;
    r.closing = true;
    changed();
    clearTimeout(r.timer); clearInterval(r.meter); clearInterval(r.flush); clearTimeout(r.again);
    await new Promise((ok) => { if (!r.mr || r.mr.state === "inactive") return ok(); r.mr.addEventListener("stop", ok, { once: true }); r.mr.stop(); });
    /* 转写那一路：录音机交出最后一块再发空的一帧，Soniox 把剩下的字定下来、回 finished */
    if (r.mr2 && r.mr2.state !== "inactive") await new Promise((ok) => { r.mr2.addEventListener("stop", ok, { once: true }); r.mr2.stop(); setTimeout(ok, 1000); });
    const ws = r.ws;
    if (ws?.readyState === 1) {
      await new Promise((ok) => { r.done = ok; try { ws.send(""); } catch (x) { ok(); } setTimeout(ok, 5000); });
      ws.close();
    } else ws?.close();
    try { await flushText(r); } catch (x) { /* 转写没签上，录音照样放进去 */ }
    r.stream.getTracks().forEach((tk) => tk.stop());
    r.ac?.close();
    r.lock?.release?.();
    try { await app.end(r.take, Date.now() - r.started); } finally { rec = null; r.held(); changed(); }
    os.toast(t("已添加至本场活动"));
  }

  /* ---------- 界面：view.jsx 画，这里给它要的东西和动作，形状照 V0.2 ---------- */
  return {
    get me() { return app.me; },
    world: () => app.world(),
    candidates: () => app.candidates(),
    takes: () => app.takes(),
    start, stop, mark, photo, retrySTT,
    storable: (e) => !!e && app.storable(e),
    rec: () => rec && { e: rec.e, started: rec.started, marks: rec.marks, sent: rec.sent, shown: rec.shown, partial: rec.partial, levels: rec.levels, stt: rec.stt, closing: !!rec.closing, photos: rec.photos,
      why: rec.why, whyHref: rec.whyHref || "", tr: rec.tr, trLines: rec.tr ? sentences(rec.trDone + rec.trPartial).slice(-3) : [] },
    sttOn: (e) => !!e && app.sttOn(e),
    /* 这座城还没开转写：那一行（lib/city-off.js）；不属于我住的城的是 null */
    sttOff: (e) => (e?.polis && !app.sttOn(e) ? cityOff(os, e.polis, "stt") : null),
    /* 在录那一屏给主办、主持一格「进入现场」 */
    moderates: (e) => app.moderates(e),
    trTo: () => app.trTo(),
    setTr: (v) => { app.setTr(v).catch((x) => os.toast(x.message, true)); changed(); },
    online: () => navigator.onLine !== false,
    onChange: (fn) => {
      changes.add(fn);
      const off = app.watch(fn);
      return () => { changes.delete(fn); off(); };
    },
    /* The page goes away: a take still running is ended and kept, so nothing is lost. */
    close: () => { cancelAnimationFrame(soon); soon = 0; if (rec) stop().catch(() => undefined); },
  };
}
