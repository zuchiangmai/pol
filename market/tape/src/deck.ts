// What 录制 hands to the view that came with pol (V0.2's recorder): the
// events this person may record, their takes, and the actions that write a
// take's records. All read from the records on this device and kept in
// memory, so the view never waits. The microphone and the recorder are the
// page's; the app's compartment has no clock, no timer and no network, and its
// time is ctx.clock's.
//
// Each five-minute file is kept on this device at once (ctx.files) and its
// tape/part record holds the blob reference, so the city's host takes the file
// once the record has reached it. The city's speech-to-text service (svc.stt,
// optional) transcribes a file the host holds: the page hands it a part and
// asks again until it is done, and the sentences become a tape/text record.
// V0.2's live captions came from a key for the provider's stream; the city's
// service gives none, so there are no live captions, only each part's text.

import {
  type AppContext,
  FileMaterials,
  type Happening,
  Materials,
  moment,
  newKey,
  type PAGE_SERVICES,
  readCalendar,
  ref,
  type ServiceBridge,
} from "@pol/app-kit";
import { type TapeApi, type TapeEvent, type TapeHeard, type TapeSeg, type TapeTake, TR_LANGS } from "@pol/app-kit/views/tape";
import { archiveKey, type Mark, Marks, mmss, type Part, Parts, type Take, Takes, Texts } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "files", "svc.stt">;

/** Where the caption language is kept on this device (ctx.data). */
export const SETTING = "tape/setting";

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

const trLang = (v: unknown): string => (typeof v === "string" && TR_LANGS.includes(v) ? v : "");

/** Where a host has taken the event: started, ended, cancelled, or not yet ("" before it starts). */
function stateOf(h: Happening): TapeEvent["state"] {
  if (h.body.cancelled === true || h.body.state === "cancelled") return "cancelled";
  return h.body.state === "live" || h.body.state === "ended" ? h.body.state : "";
}

/** A calendar event in the shape V0.2's views read. */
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
    // V0.2's 下一环节 presses: pol's events do not record them.
    steps: [],
    state: stateOf(h),
    stateAt: 0,
    polis: city,
  };
}

interface Read {
  readonly me: string;
  readonly resident: boolean;
  readonly world: ReadonlyMap<string, TapeEvent>;
  /** Where each event stands on the calendar, by ref. */
  readonly standing: ReadonlyMap<string, Happening["standing"]>;
  /** This person's takes, by ref. */
  readonly takes: ReadonlyMap<string, Take>;
  readonly parts: readonly Part[];
  /** Whether each of this person's parts is in a file the city's host holds, by the part's record key. */
  readonly delivered: ReadonlyMap<string, boolean>;
  readonly marks: readonly Mark[];
  /** Keys of this person's archive items. */
  readonly archived: ReadonlySet<string>;
  readonly tr: string;
}

export function deckOf(ctx: Ctx): TapeApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  /** The reading under way, and the one that waits for it to end. */
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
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
  const readOnce = async (): Promise<void> => {
    {
      const view = await ctx.city.refresh();
      const to = view.did;
      const me = view.me ?? "";
      // Nobody on this device yet: no takes are theirs, and the host is asked nothing in nobody's name.
      const mine = { to, by: me };
      const own = <T>(list: (query: typeof mine) => Promise<T[]>): Promise<T[]> => (me === "" ? Promise.resolve([]) : list(mine));
      const [calendar, takes, parts, marks, items, setting] = await Promise.all([
        readCalendar(ctx.store, view),
        own((q) => Takes.list(ctx.store, q)),
        own((q) => Parts.list(ctx.store, q)),
        own((q) => Marks.list(ctx.store, q)),
        own((q) => Materials.list(ctx.store, q)),
        ctx.data.read(SETTING),
      ]);
      const states = await Promise.all(
        parts.map((p): Promise<string> => (p.body.blob === undefined ? Promise.resolve("absent") : ctx.files.state(p.body.file))),
      );
      read = {
        me,
        resident: view.resident,
        world: new Map(calendar.map((h) => [h.ref, eventOf(h, to)])),
        standing: new Map(calendar.map((h) => [h.ref, h.standing])),
        takes: new Map(takes.map((t) => [ref(t.by, t.key), t])),
        parts,
        // A part with no blob reference has no file behind it; one kept here and not yet taken (or refused) is not there.
        delivered: new Map(parts.map((p, i) => [p.key, p.body.blob !== undefined && states[i] !== "pending" && states[i] !== "refused"])),
        marks,
        archived: new Set(items.map((i) => i.key)),
        tr: trLang(setting.find((s) => s.key === "tr")?.value.lang),
      };
    }
    say();
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "tape.deck");
  // A file reached the city's host, or was refused: the counts of what is left change.
  const unwatch = ctx.files.watch(reload);
  ctx.effect(() => unwatch, "tape.files");
  reload();

  const me = (): string => ctx.city.now().me ?? "";
  const isHost = (e: TapeEvent): boolean => me() !== "" && e.hosts.includes(me());
  /**
   * Who may record an event (V0.2's mayRecord): its host and recorders, whenever they like, and any resident of
   * the city once it is on the calendar. A cancelled one is not recorded.
   */
  const recordable = (e: TapeEvent): boolean =>
    e.state !== "cancelled" && (isHost(e) || e.crew.includes(me()) || (ctx.city.now().resident && read?.standing.get(e.id) === "on"));

  const candidates = (): TapeEvent[] => {
    const now = ctx.clock.now();
    const mineFirst = (e: TapeEvent): number => Number(isHost(e) || e.crew.includes(me()));
    return [...(read?.world.values() ?? [])]
      .filter(recordable)
      .sort((a, b) => mineFirst(b) - mineFirst(a) || Math.abs(a.start - now) - Math.abs(b.start - now) || a.start - b.start);
  };

  /** The person's own take, by ref; throws when it is someone else's or unknown. */
  const own = (take: string): Take => {
    const found = read?.takes.get(take);
    if (found === undefined || found.by !== me()) throw new Error("这段录音不是你录制的");
    return found;
  };
  const partsOf = (take: string): Part[] => (read?.parts ?? []).filter((p) => p.body.take === take);
  const delivered = (p: Part): boolean => read?.delivered.get(p.key) === true;
  const stt = (): ServiceBridge | undefined => ctx["svc.stt"];
  const lengthOf = (take: Take, id: string): number => {
    const parts = partsOf(id);
    if (parts.length > 0) return Math.max(...parts.map((p) => p.body.t0 + p.body.dur));
    return take.body.end === undefined ? 0 : take.body.end - take.body.start;
  };

  return {
    get me() {
      return me();
    },
    world: () => read?.world ?? new Map(),
    candidates,
    takes() {
      const list = [...(read?.takes ?? [])]
        .filter(([, t]) => t.by === me())
        .map(
          ([id, t]): TapeTake => ({
            id,
            event: t.body.event,
            at: t.body.start,
            dur: lengthOf(t, id),
            left: partsOf(id).filter((p) => !delivered(p)).length,
            block: read?.archived.has(archiveKey(t.key)) ? ref(t.by, archiveKey(t.key)) : "",
            pending: t.pending,
          }),
        );
      return list.sort((a, b) => b.at - a.at).slice(0, 20);
    },
    storable: (e) => e.polis === ctx.city.now().did && ctx.city.now().resident,
    moderates: (e) => isHost(e) || e.mods.includes(me()),
    // The service transcribes what the city's host holds: only where the files are kept there.
    sttOn: (e) => stt() !== undefined && e.polis === ctx.city.now().did && ctx.city.now().resident,
    translates: () => false,
    sent: (take) =>
      partsOf(take)
        .filter(delivered)
        .reduce((sum, p) => sum + p.body.dur, 0),
    trTo: () => read?.tr ?? "",
    async setTr(lang) {
      await ctx.data.write(SETTING, "tr", { lang: trLang(lang) });
      await load();
    },
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async begin(event, take) {
      if (read === undefined) await load();
      const e = read?.world.get(event);
      if (e === undefined || !recordable(e)) throw new Error("你不能为这场活动录音");
      const now = ctx.clock.now();
      const key = newKey(now, event);
      const tr = trLang(take.tr);
      await Takes.put(ctx.store, {
        key,
        to: ctx.city.now().did,
        body: { event, title: e.title, start: now, ...(take.mime === "" ? {} : { mime: take.mime.slice(0, 60) }), ...(tr ? { tr } : {}) },
      });
      await load();
      return ref(me(), key);
    },
    async part(take, part, bytes) {
      const t = own(take);
      const mime = part.mime.slice(0, 60);
      // Kept on this device at once; the record names it, and the host takes the file once it holds the record.
      const kept = await ctx.files.put(bytes, mime === "" ? "audio/webm" : mime);
      await Parts.put(ctx.store, {
        key: `${t.key}-p${part.n}`,
        to: ctx.city.now().did,
        body: {
          take,
          n: part.n,
          file: kept.cid,
          size: kept.size,
          t0: part.t0,
          dur: part.dur,
          mime: kept.type.slice(0, 60),
          lv: part.lv.replace(/[^0-9]/g, "").slice(0, 3600),
          blob: kept.ref,
        },
      });
      await load();
      return kept.cid;
    },
    async mark(take, t) {
      own(take);
      await Marks.put(ctx.store, {
        key: newKey(ctx.clock.now(), take),
        to: ctx.city.now().did,
        body: { take, at: Math.max(0, Math.round(t)) },
      });
      await load();
    },
    async transcribe(take, n) {
      own(take);
      const part = partsOf(take).find((p) => p.body.n === n);
      if (part?.body.blob === undefined) throw new Error("这一段没有录音文件");
      const service = stt();
      if (service === undefined) throw new Error(NO_STT);
      const { job } = await service.call("start", { ref: part.body.blob.ref, mime: part.body.mime });
      // The service answered without a job: said as V0.2 said a transcription that did not come out.
      if (typeof job !== "string" || job === "") throw new Error("转写失败，请重试");
      return job;
    },
    async heard(take, n, job): Promise<TapeHeard> {
      const t = own(take);
      const part = partsOf(take).find((p) => p.body.n === n);
      if (part === undefined) throw new Error("这一段没有录音文件");
      const service = stt();
      if (service === undefined) throw new Error(NO_STT);
      const got = await service.call("get", { job });
      if (got.done !== true) return { done: false, segs: [] };
      if (typeof got.failed === "string") return { done: true, failed: got.failed, segs: [] };
      const segs = sentencesOf(tokensOf(got.tokens), n, part.body.t0).slice(0, 2000);
      // One record for each part: asking again after it is done writes the same sentences in the same place.
      if (segs.length > 0) await Texts.put(ctx.store, { key: `${t.key}-p${n}`, to: ctx.city.now().did, body: { take, segs } });
      return { done: true, segs };
    },
    async photo(take, picture) {
      const t = own(take);
      const kept = await ctx.files.put(picture.bytes, picture.type);
      const now = ctx.clock.now();
      const key = newKey(now, picture.title);
      // The blob reference rides along so the city's host takes the picture (the shared arc/file names it by CID alone).
      const body = {
        kind: "image" as const,
        title: picture.title.trim().slice(0, 120) || t.body.title,
        file: { cid: kept.cid, type: kept.type.slice(0, 120), size: kept.size },
        w: Math.round(picture.w),
        h: Math.round(picture.h),
        event: t.body.event,
        blob: kept.ref,
      };
      await FileMaterials.put(ctx.store, { key, to: ctx.city.now().did, body });
      return ref(me(), key);
    },
    async end(take, dur) {
      const t = own(take);
      const to = ctx.city.now().did;
      const now = ctx.clock.now();
      if (t.body.end === undefined) await Takes.put(ctx.store, { key: t.key, to, body: { ...t.body, end: now } });
      const marks = (read?.marks ?? []).filter((m) => m.body.take === take).sort((a, b) => a.body.at - b.body.at);
      const length = Math.max(0, Math.round(dur));
      await Materials.put(ctx.store, {
        key: archiveKey(t.key),
        to,
        body: {
          kind: "note",
          title: `录音 · ${t.body.title}`.slice(0, 120),
          text: [
            `${moment(t.body.start, ctx.clock.zone())} · 时长 ${mmss(length)}`,
            ...marks.map((m) => `${mmss(m.body.at)} ${m.body.text ?? "重点"}`),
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
