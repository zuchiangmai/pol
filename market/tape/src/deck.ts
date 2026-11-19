// What 录制 hands to the view that came with pol (V0.2's recorder): the
// events this person may record, their takes, and the actions that write a
// take's records. All read from the records on this device and kept in
// memory, so the view never waits. The microphone, the recorder and the
// connection to the speech-to-text provider are the page's; the app's
// compartment has no clock, no timer and no network, and its time is ctx.clock's.

import { type AppContext, type Happening, Materials, moment, newKey, type PAGE_SERVICES, readCalendar, ref } from "@pol/app-kit";
import { type SttKey, type TapeApi, type TapeEvent, type TapeTake, TR_LANGS } from "@pol/app-kit/views/tape";
import { archiveKey, type Mark, Marks, mmss, type Part, Parts, type Take, Takes, Texts } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data">;

/** Where the caption language is kept on this device (ctx.data). */
export const SETTING = "tape/setting";

/** Files are not carried yet: the city's file service is still being built (packages/ui/README.md, 现在还没有的). */
export const NO_FILES = "files are not carried yet: the city's file service is still being built";
/** Nor is speech-to-text: the city's transcription service is still being built. */
export const NO_STT = "speech-to-text is not carried yet: the city's transcription service is still being built";

const trLang = (v: unknown): string => (typeof v === "string" && TR_LANGS.includes(v) ? v : "");

/** A calendar event in the shape V0.2's views read. */
export function eventOf(h: Happening, city: string): TapeEvent {
  return {
    id: h.ref,
    title: h.body.title,
    start: h.body.start,
    end: h.body.end,
    place: h.body.place,
    tz: undefined,
    host: h.host,
    hosts: [h.host],
    crew: [],
    mods: [],
    agenda: [],
    steps: [],
    state: h.body.cancelled === true ? "cancelled" : "",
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
  readonly marks: readonly Mark[];
  /** Keys of this person's archive items. */
  readonly archived: ReadonlySet<string>;
  readonly tr: string;
}

export function deckOf(ctx: Ctx): TapeApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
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
      read = {
        me,
        resident: view.resident,
        world: new Map(calendar.map((h) => [h.ref, eventOf(h, to)])),
        standing: new Map(calendar.map((h) => [h.ref, h.standing])),
        takes: new Map(takes.map((t) => [ref(t.by, t.key), t])),
        parts,
        marks,
        archived: new Set(items.map((i) => i.key)),
        tr: trLang(setting.find((s) => s.key === "tr")?.value.lang),
      };
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "tape.deck");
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
    if (found === undefined || found.by !== me()) throw new Error("这段录音不是你录的");
    return found;
  };
  const partsOf = (take: string): Part[] => (read?.parts ?? []).filter((p) => p.body.take === take);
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
            // For now no part's file reaches the city: that ends when the city's file service does.
            left: partsOf(id).length,
            block: read?.archived.has(archiveKey(t.key)) ? ref(t.by, archiveKey(t.key)) : "",
            pending: t.pending,
          }),
        );
      return list.sort((a, b) => b.at - a.at).slice(0, 20);
    },
    storable: (e) => e.polis === ctx.city.now().did && ctx.city.now().resident,
    moderates: (e) => isHost(e) || e.mods.includes(me()),
    // For now speech-to-text is off everywhere: that ends when the city's transcription service exists.
    sttOn: () => false,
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
      if (e === undefined || !recordable(e)) throw new Error("你不能为这一场录音");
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
    async part(take, part) {
      const t = own(take);
      await Parts.put(ctx.store, {
        key: `${t.key}-p${part.n}`,
        to: ctx.city.now().did,
        body: {
          take,
          n: part.n,
          file: part.file,
          size: part.size,
          t0: part.t0,
          dur: part.dur,
          mime: part.mime.slice(0, 60),
          lv: part.lv.replace(/[^0-9]/g, "").slice(0, 3600),
        },
      });
      await load();
    },
    async keep() {
      throw new Error(NO_FILES);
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
    async text(take, segs, tr) {
      own(take);
      const clean = segs
        .filter((x) => x.text.trim() !== "")
        .slice(0, 2000)
        .map((x) => ({ t: Math.round(x.t), d: Math.round(x.d), sp: x.sp.slice(0, 8), text: x.text.slice(0, 2000) }));
      if (clean.length === 0) return;
      const extra = tr !== undefined && tr.trim() !== "" ? { tr: tr.slice(0, 20_000) } : {};
      await Texts.put(ctx.store, { key: newKey(ctx.clock.now(), take), to: ctx.city.now().did, body: { take, segs: clean, ...extra } });
    },
    async transcribe(take): Promise<SttKey> {
      own(take);
      throw new Error(NO_STT);
    },
    async photo(take) {
      own(take);
      throw new Error(NO_FILES);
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
