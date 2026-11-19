/* 录制's page side: the part of V0.2's src/apps/tape/index.js that works the page, kept as it was where it could be.
   - The recording is cut every five minutes into a file that plays on its own; each one is handed to the app (api.part),
     which keeps the bytes on this device at once and records the part with the file's blob reference; the file goes to
     the city's host after the record. The meter draws the level and keeps one loudness a second for the file.
   - Transcription: where the city runs speech-to-text (api.sttOn), each part, once kept, is handed to it (api.transcribe)
     and the page asks again every few seconds until it is done (api.heard), which records the part's sentences. While the
     host does not hold the file yet (it goes after the record) the page waits and hands it again, longer each time
     (STT_WAIT); a failure that needs someone to act stops it, saying why, and the recorder presses 重试.
   - 标重点 records a moment (api.mark); a photo is kept and put into the archive with the event (api.photo). Stopping
     ends the take and puts it into the archive (api.end).
   What changed from V0.2: the records and files are the app's (market/tape). V0.2 asked its server for a key to the
   provider's live stream and showed captions as people spoke; the city's speech-to-text service transcribes a kept file
   and gives no such key, so the text comes a part (five minutes) at a time and nothing is translated. 离线 is the
   browser's own word. */
import { shrink } from "../../v02/lib/image.js";
import { hold } from "../../v02/lib/fresh.js";
import { cityOff } from "../../v02/lib/city-off.js";
import { domain } from "../../v02/lib/i18n.js";
import { PART_MS, clock, STT_WAIT } from "./lib/tape.js";

const t = domain("tape");
/* How often the page asks how far a part's transcription has come (the city's service says every few seconds). */
const ASK_MS = 3000;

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
  /* The page has gone: no more asking. */
  let gone = false;
  const timers = new Set();
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!gone) fn(); }, ms); timers.add(id); };

  /* ---------- 正在录的这一段 ---------- */
  async function start(e) {
    if (rec) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error(t("此浏览器不支持录音"));
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
    /* 转写开着才翻译：字幕译成的语言记进这段录音（本城的转写不翻译） */
    const tr = app.sttOn(e) && app.translates() ? app.trTo() : "";
    let take;
    try { take = await app.begin(e.id, { mime, ...(tr ? { tr } : {}) }); } catch (x) { stream.getTracks().forEach((tk) => tk.stop()); throw x; }
    const started = Date.now();
    /* stt：转写到哪一步（"" 没开、wait 在连、on 在转、retry 断了等着重连、failed 停了，why 是原因）；tries 连着几回没连上 */
    rec = { e, take, started, stream, mime, n: 0, marks: 0, levels: [], shown: [], partial: "", stt: app.sttOn(e) ? "on" : "", why: "", photos: [], failed: new Set(),
      tr, trDone: "", trPartial: "",
      /* 录着的时候新版接手也不重新载入：载入会掐掉录音机，最后一段就丢了（lib/fresh.js） */
      held: hold() };
    try { rec.lock = await navigator.wakeLock?.request("screen"); } catch (x) { /* 屏幕常亮要不到也照录 */ }
    meter();
    segment();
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
      /* 这一段先存进本机、签进记录；记录送到城以后文件跟着送 */
      await app.part(r.take, { n, t0, dur, mime: blob.type, lv }, bytes);
      changed();
      if (app.sttOn(r.e)) listen(r, n);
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

  /* 转写：存好的一段交给城的转写服务，隔几秒问一次，转好了由应用签成 tape/text，字幕显示最后几句。
     主机还没有这段文件（gone：文件在记录之后才送）、没联网、服务忙的：过一会儿再交，越等越久；连着 STT_WAIT 那么多回都不行、
     或者要人去管的（今天的用完了、城没开）：停下，写明原因和「重试」 */
  async function listen(r, n, tries = 0) {
    let job;
    try { job = await app.transcribe(r.take, n); }
    catch (x) { return trouble(r, n, x, tries, () => listen(r, n, tries + 1)); }
    if (rec === r && r.stt === "retry") { r.stt = "on"; r.why = ""; changed(); }
    ask(r, n, job, 0);
  }
  async function ask(r, n, job, tries) {
    if (gone) return;
    let got;
    try { got = await app.heard(r.take, n, job); }
    catch (x) { return trouble(r, n, x, tries, () => ask(r, n, job, tries + 1)); }
    if (!got.done) return later(() => ask(r, n, job, 0), ASK_MS);
    if (got.failed) { r.failed.add(n); return stopped(r, got.failed); }
    if (rec === r && got.segs.length) { r.shown = [...r.shown, ...got.segs].sort((a, b) => a.t - b.t).slice(-6); changed(); }
  }
  /* 等一等能好的（gone、offline、busy、timeout）：过一会儿再试；别的停下 */
  function trouble(r, n, x, tries, again) {
    if (gone) return;
    const wait = x?.word === "gone" || x?.step === "wait";
    if (wait && tries < STT_WAIT.length) {
      if (rec === r && x?.word !== "gone") { r.stt = "retry"; r.why = x.message; changed(); }
      return later(again, STT_WAIT[tries] * 1000);
    }
    r.failed.add(n);
    stopped(r, x?.message || t("无法连接转写服务"));
  }
  function stopped(r, why) { r.stt = "failed"; r.why = why; changed(); }
  /* 录的人按「重试」：停下的几段从头再交 */
  function retrySTT() {
    const r = rec;
    if (!r || r.closing || !["failed", "retry"].includes(r.stt)) return;
    const todo = [...r.failed];
    r.failed.clear();
    r.stt = "on"; r.why = "";
    changed();
    for (const n of todo) listen(r, n);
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
    clearTimeout(r.timer); clearInterval(r.meter);
    await new Promise((ok) => { if (!r.mr || r.mr.state === "inactive") return ok(); r.mr.addEventListener("stop", ok, { once: true }); r.mr.stop(); });
    /* 最后一段在 onstop 里交给应用；它的转写在后台接着问，页面开着就签上 */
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
    rec: () => rec && { e: rec.e, started: rec.started, marks: rec.marks, sent: app.sent(rec.take), shown: rec.shown, partial: rec.partial, levels: rec.levels, stt: rec.stt, closing: !!rec.closing, photos: rec.photos,
      why: rec.why, whyHref: "", tr: rec.tr, trLines: [] },
    sttOn: (e) => !!e && app.sttOn(e),
    translates: () => app.translates(),
    /* 这座城还没开转写：那一行（lib/city-off.js）；不属于我住的城的是 null */
    /* pol: off here is the host running no speech-to-text for this device (a coordinator is shown it while its key
       is missing, and sttOn is then true): there is no key to set in 大使馆, so the line has no 前往配置 */
    sttOff: (e) => (e?.polis && !app.sttOn(e) ? cityOff(os, e.polis, "stt", false) : null),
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
    close: () => { cancelAnimationFrame(soon); soon = 0; if (rec) stop().catch(() => undefined); gone = true; for (const id of timers) clearTimeout(id); timers.clear(); },
  };
}
