import type { ArcDest, Archive, Block, Chan } from "../../src/model.ts";
import * as data from "./data.ts";

export interface Shape {
  readonly me?: string;
  readonly empty?: boolean;
  readonly steward?: boolean;
  readonly community?: boolean;
}

export function archiveOf({ me = data.ME, empty = false, steward = false, community = false }: Shape): Archive {
  const blocks = (empty ? [] : data.BLOCKS).map((b): Block => {
    const may = data.MAY[b.id] ?? { see: false, talk: false, share: false, open: false, hide: false, drop: false, mine: false };
    return { ...b, inCity: true, may: b.by === me ? { ...may, name: true } : may };
  });
  const mayOf = (c: (typeof data.CHANS)[number]): Chan["may"] => {
    const { auto, drop, ...may } = data.MAY_CHAN[c.id] ?? { add: false, file: false };
    const manage = community && c.id === data.TOPIC ? steward : c.by === me;
    return manage ? { ...may, ...(auto ? { auto, order: true } : {}), ...(drop ? { drop } : {}) } : may;
  };
  const chans = data.CHANS.map(
    (c): Chan => ({
      ...c,
      ...(empty ? { list: [] } : {}),
      ...(community && c.id === data.TOPIC ? { owner: data.CITY.id } : {}),
      may: mayOf(c),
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
    here: { id: data.CITY.id, name: data.CITY.name, member: true, steward },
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
