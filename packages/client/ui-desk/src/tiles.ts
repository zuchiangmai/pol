// What a desktop tile says besides the app's name, as V0.2's desktop drew it
// (sibian-os src/system/desktop.tsx): 出错 for an app that did not come up,
// the app's own line under its name, a red count of what waits for the
// person, and a dot for something not yet seen. The count and the dot are
// what the app's view told the shell (os.waiting, os.unread). And whether an
// app has a tile at all, for this person: what its listing says. No DOM here.

import { type Audience, forPerson, type Standing } from "@pol/contract/market";
import { sentence } from "@pol/locale/said";
import { domain } from "@pol/locale/words";

const tOs = domain("os");

/** What an app said about itself (the React layer's signals). */
export interface TileSignal {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

export interface TileMarks {
  /** V0.2's tile state: "3" is 出错; undefined for an app that runs. */
  readonly state: "3" | undefined;
  /** The small line under the name. */
  readonly note: string;
  /** The red count; undefined when nothing waits. */
  readonly count: string | undefined;
  /** The small dot: something new, when no count is shown. */
  readonly dot: boolean;
  /** What a screen reader says for the tile. */
  readonly label: string;
}

/** A tile's marks; `signal.label` is a source-words pattern with `{n}`, said through the `app` domain. */
export function tileMarks(title: string, error: string | undefined, signal: TileSignal | undefined, app = ""): TileMarks {
  const failed = error !== undefined;
  const waiting = !failed && signal !== undefined && signal.waiting > 0 ? signal.waiting : 0;
  const unread = !failed && signal?.unread === true;
  const note = failed ? tOs("出错") : waiting > 0 && signal?.label ? sentence(app, signal.label, { n: waiting }) : "";
  const count = waiting > 0 ? (waiting > 99 ? "99+" : String(waiting)) : undefined;
  const label = [title, note, waiting > 0 && note === "" ? tOs("{n} 项待处理", { n: waiting }) : "", unread ? tOs("有新消息") : ""]
    .filter(Boolean)
    .join("：");
  return { state: failed ? "3" : undefined, note, count, dot: count === undefined && unread, label };
}

/** An installed app as the desktop reads it: whom it is for and whether it has a tile, as its listing says. */
export interface OnDesk {
  readonly for?: readonly Audience[];
  readonly desk?: boolean;
}

/**
 * False for an app whose listing says it has no tile (`"desk": false`, V0.2's `desktop: false`): it is opened from
 * another app's page or fills a place in one (现场, 录制 from an event; Social Layer inside 活动, 策展, 大使馆).
 */
export const hasTile = (app: OnDesk): boolean => app.desk !== false;

/** True for an app whose listing names whom it is for: its tile waits until the city has been read. */
export const forSome = (app: OnDesk): boolean => (app.for ?? []).length > 0;

/**
 * Whether the desktop draws this app's tile for this person, by the rule the workshop offers it by (@pol/device
 * forPerson). `here` is undefined before the city has been read and when nobody is signed in.
 */
export const tileFor = (app: OnDesk, here: Standing | undefined): boolean => forPerson(app.for ?? [], here);
