import type { ArcDest, Archive, Block, Chan } from "../../src/model.ts";
import * as data from "./data.ts";

export interface Shape {
  /** Who is looking. */
  readonly me?: string;
  /** No material at all. */
  readonly empty?: boolean;
  /** 档案馆 is switched off for the events (it is on by default). */
  readonly off?: boolean;
  /** Who the events' hosts named as crew. */
  readonly crew?: readonly string[];
}

/** The archive the model would hand over for the made-up world; who may do what is as data.ts says. */
export function archiveOf({ me = data.ME, empty = false, off = false, crew = [] }: Shape): Archive {
  const blocks = (empty ? [] : data.BLOCKS).map(
    (b): Block => ({
      ...b,
      inCity: true,
      may: data.MAY[b.id] ?? { see: false, talk: false, share: false, open: false, hide: false, drop: false, mine: false },
    }),
  );
  const chans = data.CHANS.map(
    (c): Chan => ({
      ...(empty ? { ...c, list: [] } : c),
      ...(c.ev ? { ev: { ...c.ev, ...(off ? {} : { enabled: true as const }), ...(crew.length ? { crew } : {}) } } : {}),
      may: data.MAY_CHAN[c.id] ?? { add: false, file: false },
    }),
  );
  const dests = chans
    .filter((c) => c.may.add)
    .map(
      (c): ArcDest => ({
        id: c.id,
        kind: c.kind === "event" ? "event" : "topic",
        title: c.title,
        ...(c.ev ? { start: c.ev.start, tz: c.ev.tz } : {}),
        files: c.may.file,
        open: true,
      }),
    );
  return {
    read: true,
    me,
    here: { id: data.CITY.id, name: data.CITY.name, member: true, steward: false },
    residents: [...data.RESIDENTS],
    chans: new Map(chans.map((c) => [c.id, c])),
    blocks: new Map(blocks.map((b) => [b.id, b])),
    conns: new Map(),
    comments: empty ? new Map() : data.COMMENTS,
    cities: new Map([
      [data.CITY.id, { id: data.CITY.id, name: data.CITY.name, members: new Set(data.RESIDENTS), coordinators: new Set() }],
    ]),
    tapes: new Map([[data.TAPE.id, data.TAPE]]),
    dests,
    ai: "",
    cards: false,
  };
}
