// 录制's recorder: the part of V0.2's recorder that works the page, in the
// interface plugin (dsh's interface adapter; zumind 0160), handed to the page
// as sources (`rec`, `clock`, `online`) and a few actions.
//
// - The recording is cut every five minutes into a file that plays on its own; each one is handed to the model
//   (part), which keeps the bytes on this device at once and records the part with the file's blob reference; the
//   file goes to the city's host after the record. The meter draws the level and keeps one loudness a second for
//   the file.
// - Transcription: where the city runs speech-to-text (sttOn), each part, once kept, is handed to it (transcribe)
//   and the recorder asks again every few seconds until it is done (heard), which records the part's sentences.
//   While the host does not hold the file yet (it goes after the record) the recorder waits and hands it again,
//   longer each time (STT_WAIT); a failure that needs someone to act stops it, saying why, and the person presses
//   重试.
// - 标重点 records a moment (mark); a photo is made small and kept, and put into the archive with the event
//   (photo). Stopping ends the take and puts it into the archive (end).
// - The recorder works while the page is looked at, as V0.2's did while its page was open: once nobody watches
//   `rec`, a take still running is ended and kept, so nothing is lost, and what was being asked of the
//   speech-to-text service is no longer asked.
// - While a take runs the page is not reloaded into a new release (a reload would stop the recorder and lose the
//   last part: @pol/ui/fresh's hold), and the screen is kept on where the browser lets it.

import { cell, type Source } from "@pol/app-kit";
import { hold } from "@pol/ui/fresh";
import type { TapeDesk, TapeEvent, TapeModel, TapeSeg } from "../model.ts";
import { sttOn } from "./lib/ev.ts";
import { bytesOf, shrink } from "./lib/image.ts";
import { clock as lengthOf, PART_MS, STT_WAIT } from "./lib/tape.ts";

/** How often the recorder asks how far a part's transcription has come (the city's service says every few seconds). */
const ASK_MS = 3000;
/** How often the page's clock moves: every second while a take runs, every minute otherwise. */
const TICK_REC = 1000;
const TICK_IDLE = 60_000;

/** A translate function, as the plugin binds 录制's words. */
export type Say = (src: string, values?: Readonly<Record<string, unknown>>) => string;

/** Where transcription stands: "" off, "on", "retry" waiting to hand a part again, "failed" stopped (`why` says why). */
export type Stt = "" | "on" | "retry" | "failed";

/** A take under way, as the page draws it. */
export interface Rec {
  readonly e: TapeEvent;
  /** The take's ref. */
  readonly take: string;
  readonly started: number;
  /** How many moments were marked. */
  readonly marks: number;
  /** The last sentences heard, in the take's order. */
  readonly shown: readonly TapeSeg[];
  /** The last readings of the level, each from 0 to 1. */
  readonly levels: readonly number[];
  readonly stt: Stt;
  readonly why: string;
  /** Stopped, and being saved. */
  readonly closing: boolean;
  /** The last photos taken, as the addresses they are shown from. */
  readonly photos: readonly string[];
}

export interface Recorder {
  /** The take under way; null when none is. Watching it is the page being looked at. */
  readonly rec: Source<Rec | null>;
  /** The time, moving every second while a take runs and every minute otherwise. */
  readonly clock: Source<number>;
  /** Whether the browser says it is online. */
  readonly online: Source<boolean>;
  /** Starts a take of `e` with the microphone; rejects, in the person's words, when it cannot. */
  start(e: TapeEvent): Promise<void>;
  /** Stops the take under way, ends it and puts it into the archive. */
  stop(): Promise<void>;
  /** Marks this moment of the take under way. */
  mark(): Promise<void>;
  /** Keeps a photo taken during the take under way. */
  photo(file: File): Promise<void>;
  /** Hands again the parts whose transcription stopped. */
  retry(): void;
  /** Ends a take under way and lets go of everything. */
  dispose(): void;
}

/** What the recorder records through: the model's actions (said in the person's words) and its desk. */
export interface RecorderDeps {
  readonly model: Pick<TapeModel, "begin" | "part" | "mark" | "transcribe" | "heard" | "photo" | "end">;
  readonly desk: Source<TapeDesk>;
  /** Says a line at the foot of the page. */
  readonly say: (text: string, bad?: boolean) => void;
  readonly t: Say;
}

/** While the page is looked at: what its takes ask after stops when it goes. */
interface Session {
  gone: boolean;
  readonly timers: Set<ReturnType<typeof setTimeout>>;
}

/** The take under way, as the recorder holds it. */
interface Running {
  readonly e: TapeEvent;
  readonly take: string;
  readonly started: number;
  readonly stream: MediaStream;
  readonly mime: string;
  readonly session: Session;
  readonly held: () => void;
  readonly failed: Set<number>;
  n: number;
  marks: number;
  levels: number[];
  shown: TapeSeg[];
  stt: Stt;
  why: string;
  photos: string[];
  closing: boolean;
  lock?: { release(): Promise<void> } | undefined;
  mr?: MediaRecorder;
  timer?: ReturnType<typeof setTimeout>;
  meter?: ReturnType<typeof setInterval>;
  ac?: AudioContext;
  segLv?: number[];
}

/** An error's message; `fallback` when it has none. */
const messageOf = (x: unknown, fallback: string): string =>
  x !== null && typeof x === "object" && typeof (x as { message?: unknown }).message === "string" && (x as { message: string }).message
    ? (x as { message: string }).message
    : fallback;

export function recorderOf({ model, desk, say, t }: RecorderDeps): Recorder {
  const now = cell<Rec | null>(null);
  let running: Running | null = null;
  let session: Session = { gone: true, timers: new Set() };
  let watchers = 0;

  // ---------- the page's clock ----------
  const time = cell(Date.now());
  let clockWatchers = 0;
  let ticking: ReturnType<typeof setInterval> | undefined;
  const arm = (): void => {
    clearInterval(ticking);
    ticking = undefined;
    if (clockWatchers === 0) return;
    time.set(Date.now());
    ticking = setInterval(() => time.set(Date.now()), running ? TICK_REC : TICK_IDLE);
  };

  const publish = (): void => {
    const r = running;
    now.set(
      r && {
        e: r.e,
        take: r.take,
        started: r.started,
        marks: r.marks,
        shown: r.shown,
        levels: r.levels,
        stt: r.stt,
        why: r.why,
        closing: r.closing,
        photos: r.photos,
      },
    );
  };

  const later = (s: Session, fn: () => void, ms: number): void => {
    const id = setTimeout(() => {
      s.timers.delete(id);
      if (!s.gone) fn();
    }, ms);
    s.timers.add(id);
  };

  /* ---------- 正在录的这一段 ---------- */
  async function start(e: TapeEvent): Promise<void> {
    if (running) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error(t("此浏览器不支持录音"));
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    let take: string;
    try {
      take = await model.begin(e.id, { mime });
    } catch (x) {
      for (const tk of stream.getTracks()) tk.stop();
      throw x;
    }
    running = {
      e,
      take,
      started: Date.now(),
      stream,
      mime,
      session,
      // While recording, a new release does not reload the page: a reload would stop the recorder and lose the last part.
      held: hold(),
      failed: new Set(),
      n: 0,
      marks: 0,
      levels: [],
      shown: [],
      stt: sttOn(desk.getSnapshot(), e) ? "on" : "",
      why: "",
      photos: [],
      closing: false,
    };
    const r = running;
    try {
      r.lock = await (
        navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } }
      ).wakeLock?.request("screen");
    } catch {
      /* 屏幕常亮要不到也照录 */
    }
    meter(r);
    segment(r);
    arm();
    publish();
    // The page went while the microphone was being asked for: the take is ended and kept at once.
    if (r.session.gone) await stop();
  }

  /* 一段文件：五分钟到了就停下这一个、马上接着录下一个，每一段都是完整能播的文件 */
  function segment(r: Running): void {
    if (running !== r || r.closing) return;
    const mr = new MediaRecorder(r.stream, { ...(r.mime ? { mimeType: r.mime } : {}), audioBitsPerSecond: 64000 });
    const chunks: Blob[] = [];
    const n = r.n++;
    const t0 = Date.now() - r.started;
    const lv: number[] = [];
    r.segLv = lv;
    mr.ondataavailable = (ev) => {
      if (ev.data.size) chunks.push(ev.data);
    };
    mr.onstop = () => void finish(r, n, t0, Date.now() - r.started - t0, chunks, lv.join(""));
    mr.start(1000);
    r.mr = mr;
    r.timer = setTimeout(() => {
      if (running === r && !r.closing) {
        mr.stop();
        segment(r);
      }
    }, PART_MS);
  }
  async function finish(r: Running, n: number, t0: number, dur: number, chunks: Blob[], lv: string): Promise<void> {
    if (!chunks.length) return;
    try {
      const blob = new Blob(chunks, { type: r.mime || chunks[0]?.type || "" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      /* 这一段先存进本机、签进记录；记录送到城以后文件跟着送 */
      await model.part(r.take, { n, t0, dur, mime: blob.type, lv }, bytes);
      if (sttOn(desk.getSnapshot(), r.e)) void listen(r, n);
    } catch (x) {
      say(messageOf(x, ""), true);
    }
  }

  /* 音量：画电平，也每秒记一个 0–9 存进这一段（档案馆里画波形） */
  function meter(r: Running): void {
    const AC = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    const an = ac.createAnalyser();
    an.fftSize = 1024;
    ac.createMediaStreamSource(r.stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let sec: number[] = [];
    r.ac = ac;
    r.meter = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (const x of buf) s += x * x;
      const v = Math.min(1, Math.sqrt(s / buf.length) * 5);
      r.levels = [...r.levels.slice(-47), v];
      sec.push(v);
      if (sec.length >= 5) {
        r.segLv?.push(Math.min(9, Math.round(Math.max(...sec) * 9)));
        sec = [];
      }
      if (running === r) publish();
    }, 200);
  }

  /* 转写：存好的一段交给城的转写服务，隔几秒问一次，转好了由应用写进这段录音的转写稿（一个文件，录音的记录里写它的 CID），字幕显示最后几句。
     主机还没有这段文件（gone：文件在记录之后才送）、没联网、服务忙的：过一会儿再交，越等越久；连着 STT_WAIT 那么多回都不行、
     或者要人去管的：停下，写明原因和「重试」 */
  async function listen(r: Running, n: number, tries = 0): Promise<void> {
    let job: string;
    try {
      job = await model.transcribe(r.take, n);
    } catch (x) {
      return trouble(r, n, x, tries, () => void listen(r, n, tries + 1));
    }
    if (running === r && r.stt === "retry") {
      r.stt = "on";
      r.why = "";
      publish();
    }
    return ask(r, n, job, 0);
  }
  async function ask(r: Running, n: number, job: string, tries: number): Promise<void> {
    if (r.session.gone) return;
    let got: Awaited<ReturnType<TapeModel["heard"]>>;
    try {
      got = await model.heard(r.take, n, job);
    } catch (x) {
      return trouble(r, n, x, tries, () => void ask(r, n, job, tries + 1));
    }
    if (!got.done) return later(r.session, () => void ask(r, n, job, 0), ASK_MS);
    if (got.failed) {
      r.failed.add(n);
      return stopped(r, got.failed);
    }
    if (running === r && got.segs.length) {
      r.shown = [...r.shown, ...got.segs].sort((a, b) => a.t - b.t).slice(-6);
      publish();
    }
  }
  /* 等一等能好的（gone、offline、busy、timeout）：过一会儿再试；别的停下 */
  function trouble(r: Running, n: number, x: unknown, tries: number, again: () => void): void {
    if (r.session.gone) return;
    const said = (x ?? {}) as { word?: unknown; step?: unknown };
    const wait = said.word === "gone" || said.step === "wait";
    const until = STT_WAIT[tries];
    if (wait && until !== undefined) {
      if (running === r && said.word !== "gone") {
        r.stt = "retry";
        r.why = messageOf(x, "");
        publish();
      }
      later(r.session, again, until * 1000);
      return;
    }
    r.failed.add(n);
    stopped(r, messageOf(x, t("无法连接转写服务")));
  }
  function stopped(r: Running, why: string): void {
    r.stt = "failed";
    r.why = why;
    if (running === r) publish();
  }

  async function stop(): Promise<void> {
    const r = running;
    if (!r || r.closing) return;
    r.closing = true;
    publish();
    clearTimeout(r.timer);
    clearInterval(r.meter);
    await new Promise<void>((ok) => {
      const mr = r.mr;
      if (!mr || mr.state === "inactive") return ok();
      mr.addEventListener("stop", () => ok(), { once: true });
      mr.stop();
    });
    /* 最后一段在 onstop 里交给应用；它的转写在后台接着问，页面开着就签上 */
    for (const tk of r.stream.getTracks()) tk.stop();
    void r.ac?.close();
    void r.lock?.release().catch(() => undefined);
    try {
      await model.end(r.take, Date.now() - r.started);
    } finally {
      running = null;
      r.held();
      arm();
      publish();
    }
    say(t("已添加至本场活动"));
  }

  // The page went: a take still running is ended and kept, and what its parts asked of the service is asked no more.
  const close = (): void => {
    if (running) stop().catch((x: unknown) => say(messageOf(x, ""), true));
    session.gone = true;
    for (const id of session.timers) clearTimeout(id);
    session.timers.clear();
  };

  const online = cell(globalThis.navigator?.onLine !== false);
  const heard = (): void => online.set(globalThis.navigator?.onLine !== false);
  globalThis.addEventListener?.("online", heard);
  globalThis.addEventListener?.("offline", heard);

  return {
    rec: {
      getSnapshot: now.getSnapshot,
      subscribe(listener) {
        const off = now.subscribe(listener);
        watchers += 1;
        if (watchers === 1) session = { gone: false, timers: new Set() };
        let on = true;
        return () => {
          if (!on) return;
          on = false;
          off();
          watchers -= 1;
          if (watchers === 0) close();
        };
      },
    },
    clock: {
      getSnapshot: time.getSnapshot,
      subscribe(listener) {
        const off = time.subscribe(listener);
        clockWatchers += 1;
        if (clockWatchers === 1) arm();
        let on = true;
        return () => {
          if (!on) return;
          on = false;
          off();
          clockWatchers -= 1;
          if (clockWatchers === 0) arm();
        };
      },
    },
    online,
    start,
    stop,
    async mark() {
      const r = running;
      if (!r) return;
      await model.mark(r.take, Date.now() - r.started);
      r.marks++;
      publish();
    },
    async photo(file) {
      const r = running;
      if (!r) return;
      const bad = t("无法读取图片");
      const img = await shrink(file, { bad });
      const { bytes, type } = bytesOf(img.src, bad);
      await model.photo(r.take, {
        bytes,
        type,
        w: img.w,
        h: img.h,
        title: t("现场 · {time}", { time: lengthOf(Date.now() - r.started) }).slice(0, 60),
      });
      r.photos = [...r.photos, img.src].slice(-6);
      if (running === r) publish();
    },
    /* 录的人按「重试」：停下的几段从头再交 */
    retry() {
      const r = running;
      if (!r || r.closing || (r.stt !== "failed" && r.stt !== "retry")) return;
      const todo = [...r.failed];
      r.failed.clear();
      r.stt = "on";
      r.why = "";
      publish();
      for (const n of todo) void listen(r, n);
    },
    dispose() {
      close();
      watchers = 0;
      clockWatchers = 0;
      arm();
      globalThis.removeEventListener?.("online", heard);
      globalThis.removeEventListener?.("offline", heard);
    },
  };
}
