// 录制's model: the city's calendar and the person's takes, read from the
// records on this device into one source (model.ts TapeDesk), and the actions
// that write a take's records. The microphone and the recorder are the
// interface plugin's (client/); the app's compartment has no clock, no timer
// and no network, and its time is ctx.clock's.
//
// It reads when the app comes up, and again whenever records change here or
// a file reaches the city's host. Only that first reading may ask the host for
// the city's chain (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. A part of the desk that did not change keeps its reference.
//
// A take is one record and a few files (app-kit kinds/tape.ts). Each
// five-minute file is kept on this device at once (ctx.files) and the take's
// record is written again with it in its parts, the blob reference with it,
// so the city's host takes the file once the record has reached it. The
// city's speech-to-text service (svc.stt, optional) transcribes a file the
// host holds: the recorder hands it a part and asks again until it is done,
// and the part's sentences go into the take's transcript file, which the
// take's record names. Every write of a take goes after the one before it.
// V0.2's live captions came from a key for the provider's stream; the city's
// service gives none, so there are no live captions, only each part's text,
// and nothing is translated.

import {
  type AppContext,
  cell,
  FileMaterials,
  type Happening,
  Materials,
  moment,
  newKey,
  type PAGE_SERVICES,
  readCalendar,
  readTranscript,
  ref,
  type ServiceBridge,
  sliceUnit,
  TAPE_FILE_TYPE,
  type TakeBody,
  type TakePart,
  type TranscriptSeg,
  transcriptBytes,
} from "@pol/app-kit";
import type { TapeDesk, TapeEvent, TapeHeard, TapeModel, TapeSeg, TapeTake } from "./model.ts";
import { archiveKey, mmss, type Take, Takes } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.stt">;

/** Said when the city does not run speech-to-text (V0.2's words for a city with it off). */
export const NO_STT = "本城尚未启用转写";

/** One piece of the service's text, with its times in milliseconds from the start of the file. */
interface Token {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly speaker?: string;
}

const tokensOf = (value: unknown): Token[] =>
  (Array.isArray(value) ? value : []).filter(
    (k): k is Token =>
      k !== null && typeof k === "object" && typeof k.text === "string" && Number.isFinite(k.start) && Number.isFinite(k.end),
  );

/**
 * The service's text of part `n`, starting `t0` into the take, as sentences (V0.2's joinTokens and fromFile): the
 * same speaker, a pause under 1.5 s and not too long make one sentence. Speakers are told apart within one file
 * only, so speaker 1 of part 12 is written "12-1".
 */
export function sentencesOf(tokens: readonly Token[], n: number, t0: number): TapeSeg[] {
  const out: { t: number; d: number; sp: string; text: string }[] = [];
  let cur: { t: number; d: number; sp: string; text: string } | undefined;
  for (const k of tokens) {
    if (k.text === "") continue;
    const t = t0 + Math.max(0, k.start);
    const end = t0 + Math.max(0, k.end);
    const sp = k.speaker === undefined || k.speaker === "" ? "" : `${n + 1}-${k.speaker}`.slice(0, 8);
    if (cur === undefined || cur.sp !== sp || t - (cur.t + cur.d) > 1500 || cur.text.length > 120) {
      if (cur) out.push(cur);
      cur = { t, d: 0, sp, text: "" };
    }
    cur.text += k.text;
    cur.d = Math.max(cur.d, end - cur.t);
  }
  if (cur) out.push(cur);
  return out
    .map((x) => ({ t: Math.round(x.t), d: Math.round(x.d), sp: x.sp, text: x.text.trim().slice(0, 2000) }))
    .filter((x) => x.text !== "");
}

/** Where a host has taken the event: started, ended, cancelled, or not yet ("" before it starts). */
function stateOf(h: Happening): TapeEvent["state"] {
  if (h.body.cancelled === true || h.body.state === "cancelled") return "cancelled";
  return h.body.state === "live" || h.body.state === "ended" ? h.body.state : "";
}

/** A calendar event as the recorder reads it. */
export function eventOf(h: Happening, city: string): TapeEvent {
  return {
    id: h.ref,
    title: h.body.title,
    start: h.body.start,
    end: h.body.end,
    place: h.body.place,
    tz: h.body.tz,
    host: h.host,
    hosts: h.hosts ?? [h.host],
    crew: h.body.crew ?? [],
    mods: h.body.mods ?? [],
    agenda: (h.body.agenda ?? []).map((a) => ({ at: a.at, title: a.title, who: a.who })),
    state: stateOf(h),
    polis: city,
  };
}

/** What the desk was read from, kept for the actions. */
interface Read {
  /** This person's takes, by ref. */
  readonly takes: ReadonlyMap<string, Take>;
  /** The refs of the events this person may record. */
  readonly recordable: ReadonlySet<string>;
}

const EMPTY: TapeDesk = { me: "", city: "", resident: false, stt: false, events: new Map(), candidates: [], takes: [] };

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a, (_, v: unknown) => (v instanceof Map ? [...v] : v)) ===
  JSON.stringify(b, (_, v: unknown) => (v instanceof Map ? [...v] : v));

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: TapeDesk, next: TapeDesk): TapeDesk {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const desk: TapeDesk = {
    me: next.me,
    city: next.city,
    resident: next.resident,
    stt: next.stt,
    events: keep(was.events, next.events),
    candidates: keep(was.candidates, next.candidates),
    takes: keep(was.takes, next.takes),
  };
  return (Object.keys(desk) as (keyof TapeDesk)[]).every((k) => desk[k] === was[k]) ? was : desk;
}

export function deskOf(ctx: Ctx): TapeModel {
  const desk = cell(EMPTY);
  let read: Read | undefined;
  let opened = false;
  /** The reading under way, and the one that waits for it to end. */
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  /** The files of this person's takes, as the last reading found them: only how one of these stands changes the desk. */
  let partFiles = new Set<string>();

  const readOnce = async (): Promise<void> => {
    const view = opened ? await ctx.city.settled() : await ctx.city.refresh();
    opened = true;
    const to = view.did;
    const me = view.me ?? "";
    // Nobody on this device yet: no takes are theirs, and the host is asked nothing in nobody's name.
    const mine = { to, by: me };
    const own = <T>(list: (query: typeof mine) => Promise<T[]>): Promise<T[]> => (me === "" ? Promise.resolve([]) : list(mine));
    const [calendar, takes, items] = await Promise.all([
      readCalendar(ctx.store, view),
      own((q) => Takes.list(ctx.store, q)),
      own((q) => Materials.list(ctx.store, q)),
    ]);
    const parts = takes.flatMap((t) => (t.body.parts ?? []).map((p) => ({ take: ref(t.by, t.key), p })));
    const states = await Promise.all(
      parts.map(({ p }): Promise<string> => (p.blob === undefined ? Promise.resolve("absent") : ctx.files.state(p.file))),
    );
    // A part with no blob reference has no file behind it; one kept here and not yet taken (or refused) is not there.
    const delivered = new Set(
      parts.filter(({ p }, i) => p.blob !== undefined && states[i] !== "pending" && states[i] !== "refused").map(({ p }) => p.file),
    );
    partFiles = new Set(parts.map(({ p }) => p.file));
    const archived = new Set(items.map((i) => i.key));
    const events = calendar.map((h) => eventOf(h, to));
    const standing = new Map(calendar.map((h) => [h.ref, h.standing]));
    /**
     * Who may record an event (V0.2's mayRecord): its host and recorders, whenever they like, and any resident of
     * the city once it is on the calendar. A cancelled one is not recorded.
     */
    const recordable = (e: TapeEvent): boolean =>
      e.state !== "cancelled" &&
      ((me !== "" && (e.hosts.includes(me) || e.crew.includes(me))) || (view.resident && standing.get(e.id) === "on"));
    const partsOf = (take: Take): readonly TakePart[] => take.body.parts ?? [];
    const lengthOf = (take: Take): number => {
      const of = partsOf(take);
      if (of.length > 0) return Math.max(...of.map((p) => p.t0 + p.dur));
      return take.body.end === undefined ? 0 : take.body.end - take.body.start;
    };
    const byRef = new Map(takes.map((t) => [ref(t.by, t.key), t]));
    const list = [...byRef]
      .map(
        ([id, t]): TapeTake => ({
          id,
          event: t.body.event,
          at: t.body.start,
          dur: lengthOf(t),
          left: partsOf(t).filter((p) => !delivered.has(p.file)).length,
          sent: partsOf(t)
            .filter((p) => delivered.has(p.file))
            .reduce((sum, p) => sum + p.dur, 0),
          block: archived.has(archiveKey(t.key)) ? ref(t.by, archiveKey(t.key)) : "",
          pending: t.pending,
        }),
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, 20);
    const candidates = events.filter(recordable);
    read = { takes: byRef, recordable: new Set(candidates.map((e) => e.id)) };
    desk.set(
      kept(desk.getSnapshot(), {
        me,
        city: to,
        resident: view.resident,
        // The service transcribes what the city's host holds: only where the files are kept there.
        stt: ctx["svc.stt"] !== undefined,
        events: new Map(events.map((e) => [e.id, e])),
        candidates,
        takes: list,
      }),
    );
  };

  // One reading at a time; a change that comes meanwhile is read once more after it, and whoever asked for that
  // reading waits for it: an action reads its own write before it resolves.
  const load = (): Promise<void> => {
    if (running !== undefined) {
      const next = (): Promise<void> => {
        queued = undefined;
        return load();
      };
      queued ??= running.then(next, next);
      return queued;
    }
    running = readOnce().finally(() => {
      running = undefined;
    });
    return running;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the desk: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("tape.records", [
      { to: cityDid, type: "ev/*" },
      { to: cityDid, type: "tape/*" },
      { to: cityDid, type: "arc/*" },
      { to: cityDid, type: "sola/auto" },
      { to: cityDid, type: "v02/link" },
    ]),
  );
  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "tape.desk",
  );
  // A file reached the city's host, or was refused: the counts of what is left change.
  // Another file (a transcript fetched for 档案馆, a picture) does not: the desk is not read again for it.
  const unwatch = ctx.files.watch((cid) => {
    if (partFiles.has(cid)) reload();
  });
  ctx.effect(() => unwatch, "tape.files");
  reload();

  const me = (): string => ctx.city.now().me ?? "";
  /** The person's own take, by ref; throws when it is someone else's or unknown. */
  const own = (take: string): Take => {
    const found = read?.takes.get(take);
    if (found === undefined || found.by !== me()) throw new Error("这段录音不是你录制的");
    return found;
  };
  const partOf = (take: string, n: number): TakePart | undefined => (read?.takes.get(take)?.body.parts ?? []).find((p) => p.n === n);
  const stt = (): ServiceBridge | undefined => ctx["svc.stt"];
  /**
   * Writes the person's take again, changed by `change` from the take as the records on this device have it now:
   * one write of a take after another, so a part, a mark and a transcript that come together all stay.
   */
  let writing: Promise<unknown> = Promise.resolve();
  const update = <T>(take: string, change: (t: Take) => Promise<{ body: TakeBody; out: T }>): Promise<T> => {
    const run = writing.then(async () => {
      await load();
      const t = own(take);
      const { body, out } = await change(t);
      // Nothing changed (a take ended before): nothing is signed.
      if (body === t.body) return out;
      await Takes.put(ctx.store, { key: t.key, to: ctx.city.now().did, body });
      await load();
      return out;
    });
    writing = run.catch(() => undefined);
    return run;
  };

  return {
    sources: { desk },

    async begin(event, take) {
      if (read === undefined) await load();
      const e = desk.getSnapshot().events.get(event);
      if (e === undefined || !read?.recordable.has(event)) throw new Error("你不能为这场活动录音");
      const now = ctx.clock.now();
      const key = newKey(now, event);
      await Takes.put(ctx.store, {
        key,
        to: ctx.city.now().did,
        body: { event, title: e.title, start: now, ...(take.mime === "" ? {} : { mime: take.mime.slice(0, 60) }) },
      });
      await load();
      return ref(me(), key);
    },
    async part(take, part, bytes) {
      own(take);
      const mime = part.mime.slice(0, 60);
      // Kept on this device at once; the take's record names it, and the host takes the file once it holds the record.
      const file = await ctx.files.put(bytes, mime === "" ? "audio/webm" : mime);
      const entry: TakePart = {
        n: part.n,
        file: file.cid,
        size: file.size,
        t0: part.t0,
        dur: part.dur,
        mime: file.type.slice(0, 60),
        lv: part.lv.replace(/[^0-9]/g, "").slice(0, 3600),
        blob: file.ref,
      };
      return update(take, async (t) => {
        const parts = [...(t.body.parts ?? []).filter((p) => p.n !== part.n), entry].sort((a, b) => a.n - b.n);
        return { body: { ...t.body, parts }, out: file.cid };
      });
    },
    async mark(take, t) {
      own(take);
      const at = Math.max(0, Math.round(t));
      await update(take, async (x) => ({ body: { ...x.body, marks: [...(x.body.marks ?? []), { at }] }, out: undefined }));
    },
    async transcribe(take, n) {
      own(take);
      const part = partOf(take, n);
      if (part?.blob === undefined) throw new Error("这一段没有录音文件");
      const service = stt();
      if (service === undefined) throw new Error(NO_STT);
      const { job } = await service.call("start", { ref: part.blob.ref, mime: part.mime });
      // The service answered without a job: said as V0.2 said a transcription that did not come out.
      if (typeof job !== "string" || job === "") throw new Error("转写失败，请重试");
      return job;
    },
    async heard(take, n, job): Promise<TapeHeard> {
      own(take);
      const part = partOf(take, n);
      if (part === undefined) throw new Error("这一段没有录音文件");
      const service = stt();
      if (service === undefined) throw new Error(NO_STT);
      const got = await service.call("get", { job });
      if (got.done !== true) return { done: false, segs: [] };
      if (typeof got.failed === "string") return { done: true, failed: got.failed, segs: [] };
      const segs = sentencesOf(tokensOf(got.tokens), n, part.t0).slice(0, 2000);
      if (segs.length === 0) return { done: true, segs };
      // The part's sentences go into the take's transcript in place of what it had for those minutes: asking again
      // after it is done writes the same transcript.
      await update(take, async (t) => {
        const had = t.body.text === undefined ? undefined : await ctx.files.read(t.body.text.file);
        const before = had === undefined ? undefined : readTranscript(had);
        const end = part.t0 + part.dur;
        const others: TranscriptSeg[] = (before?.segs ?? []).filter((x) => x.t < part.t0 || x.t >= end);
        const all = [...others, ...segs].sort((a, b) => a.t - b.t);
        const file = await ctx.files.put(transcriptBytes({ segs: all, ...(before?.tr ? { tr: before.tr } : {}) }), TAPE_FILE_TYPE);
        return { body: { ...t.body, text: { file: file.cid, size: file.size, blob: file.ref } }, out: undefined };
      });
      return { done: true, segs };
    },
    async photo(take, picture) {
      const t = own(take);
      const file = await ctx.files.put(picture.bytes, picture.type);
      const now = ctx.clock.now();
      const key = newKey(now, picture.title);
      // The blob reference rides along so the city's host takes the picture (the shared arc/file names it by CID alone).
      const body = {
        kind: "image" as const,
        title: picture.title.trim().slice(0, 120) || t.body.title,
        file: { cid: file.cid, type: file.type.slice(0, 120), size: file.size },
        w: Math.round(picture.w),
        h: Math.round(picture.h),
        event: t.body.event,
        blob: file.ref,
      };
      await FileMaterials.put(ctx.store, { key, to: ctx.city.now().did, body });
      return ref(me(), key);
    },
    async end(take, dur) {
      own(take);
      const to = ctx.city.now().did;
      const t = await update(take, async (x) => ({
        body: x.body.end === undefined ? { ...x.body, end: ctx.clock.now() } : x.body,
        out: x,
      }));
      const marks = [...(t.body.marks ?? [])].sort((a, b) => a.at - b.at);
      const length = Math.max(0, Math.round(dur));
      await Materials.put(ctx.store, {
        key: archiveKey(t.key),
        to,
        body: {
          kind: "note",
          title: `录音 · ${t.body.title}`.slice(0, 120),
          text: [
            `${moment(t.body.start, ctx.clock.zone())} · 时长 ${mmss(length)}`,
            ...marks.map((m) => `${mmss(m.at)} ${m.text ?? "重点"}`),
          ].join("\n\n"),
          event: t.body.event,
          tags: ["录制"],
        },
      });
      await load();
      return ref(t.by, archiveKey(t.key));
    },
  };
}
