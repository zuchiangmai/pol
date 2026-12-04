import type { ArcDest, Archive, Block, Chan } from "../../src/model.ts";
import * as data from "./data.ts";

export interface Shape {
  /** Who is looking. */
  readonly me?: string;
  /** No material at all. */
  readonly empty?: boolean;
}

/** The archive the model would hand over for the made-up world; who may do what is as data.ts says. */
export function archiveOf({ me = data.ME, empty = false }: Shape): Archive {
  const blocks = (empty ? [] : data.BLOCKS).map((b): Block => {
    const may = data.MAY[b.id] ?? { see: false, talk: false, share: false, open: false, hide: false, drop: false, mine: false };
    return { ...b, inCity: true, may: b.by === me ? { ...may, name: true } : may };
  });
  const mayOf = (c: (typeof data.CHANS)[number]): Chan["may"] => {
    const { auto, drop, ...may } = data.MAY_CHAN[c.id] ?? { add: false, file: false };
    return c.by === me ? { ...may, ...(auto ? { auto, order: true } : {}), ...(drop ? { drop } : {}) } : may;
  };
  const chans = data.CHANS.map((c): Chan => ({ ...(empty ? { ...c, list: [] } : c), may: mayOf(c) }));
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
