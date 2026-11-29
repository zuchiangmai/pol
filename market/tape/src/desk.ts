import {
  type AppContext,
  cell,
  derive,
  FileMaterials,
  type Happening,
  keepFields,
  localReady,
  Materials,
  moment,
  newKey,
  type PAGE_SERVICES,
  readTranscript,
  ref,
  type ServiceBridge,
  sameData,
  TAPE_FILE_TYPE,
  type TakeBody,
  type TakePart,
  type TranscriptSeg,
  transcriptBytes,
} from "@pol/app-kit";
import type { TapeDesk, TapeEvent, TapeHeard, TapeModel, TapeSeg, TapeTake } from "./model.ts";
import { archiveKey, mmss, type Take, Takes } from "./records.ts";
import { tapeUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.stt">;

/** Said when the city does not run speech-to-text (V0.2's words for a city with it off). */
export const NO_STT = "本城尚未启用转写";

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

function sentencesOf(tokens: readonly Token[], n: number, t0: number): TapeSeg[] {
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

function stateOf(h: Happening): TapeEvent["state"] {
  if (h.body.cancelled === true || h.body.state === "cancelled") return "cancelled";
  return h.body.state === "live" || h.body.state === "ended" ? h.body.state : "";
}

function eventOf(h: Happening, city: string): TapeEvent {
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

interface Read {
  readonly takes: ReadonlyMap<string, Take>;
  readonly recordable: ReadonlySet<string>;
}

const EMPTY: TapeDesk = { me: "", city: "", resident: false, stt: false, events: new Map(), candidates: [], takes: [] };

const kept: (was: TapeDesk, next: TapeDesk) => TapeDesk = keepFields;

export function deskOf(ctx: Ctx): TapeModel {
  let read: Read | undefined;
  let lastDesk: TapeDesk = EMPTY;
  let partFiles = new Set<string>();
  const deliveredCell = cell<ReadonlySet<string>>(new Set());
  let generation = 0;

  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(tapeUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const syncDelivered = async (): Promise<void> => {
    const run = ++generation;
    const slice = await localReady(records);
    const me = ctx.city.source.getSnapshot().me ?? "";
    const takes = slice.takesOf(me);
    const parts = takes.flatMap((t) => (t.body.parts ?? []).map((p) => ({ take: ref(t.by, t.key), p })));
    const states = await Promise.all(
      parts.map(({ p }): Promise<string> => (p.blob === undefined ? Promise.resolve("absent") : ctx.files.state(p.file))),
    );
    if (run !== generation) return;
    const nextDelivered = new Set(
      parts.filter(({ p }, i) => p.blob !== undefined && states[i] !== "pending" && states[i] !== "refused").map(({ p }) => p.file),
    );
    partFiles = new Set(parts.map(({ p }) => p.file));
    if (!sameData(nextDelivered, deliveredCell.getSnapshot())) {
      deliveredCell.set(nextDelivered);
    }
  };

  const desk = derive([records, records.status, ctx.city.source, deliveredCell], (slice, status, view, delivered): TapeDesk => {
    if (!status.ready) return lastDesk;
    const to = view.did;
    const me = view.me ?? "";
    const calendar = slice.calendar(view);
    const takes = slice.takesOf(me);
    const items = slice.materialsOf(me);
    const archived = new Set(items.map((i) => i.key));
    const events = calendar.map((h) => eventOf(h, to));
    const standing = new Map(calendar.map((h) => [h.ref, h.standing]));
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
    lastDesk = kept(lastDesk, {
      me,
      city: to,
      resident: view.resident,
      stt: ctx["svc.stt"] !== undefined,
      events: new Map(events.map((e) => [e.id, e])),
      candidates,
      takes: list,
    });
    return lastDesk;
  });

  const load = async (): Promise<void> => {
    await syncDelivered();
    desk.getSnapshot();
  };
  const reload = (): void => void syncDelivered().catch(() => undefined);

  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "tape.desk",
  );
  const unwatch = ctx.files.watch((cid) => {
    if (partFiles.has(cid)) reload();
  });
  ctx.effect(() => unwatch, "tape.files");
  void localReady(records).then(reload, () => undefined);

  const me = (): string => ctx.city.now().me ?? "";
  const own = (take: string): Take => {
    const found = read?.takes.get(take);
    if (found === undefined || found.by !== me()) throw new Error("这段录音不是你录制的");
    return found;
  };
  const partOf = (take: string, n: number): TakePart | undefined => (read?.takes.get(take)?.body.parts ?? []).find((p) => p.n === n);
  const stt = (): ServiceBridge | undefined => ctx["svc.stt"];
  let writing: Promise<unknown> = Promise.resolve();
  const update = <T>(take: string, change: (t: Take) => Promise<{ body: TakeBody; out: T }>): Promise<T> => {
    const run = writing.then(async () => {
      await load();
      const t = own(take);
      const { body, out } = await change(t);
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
