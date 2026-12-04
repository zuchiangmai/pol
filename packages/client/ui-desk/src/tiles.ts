import { type Audience, forPerson, type Standing } from "@pol/contract/market";
import { sentence } from "@pol/locale/said";
import { domain } from "@pol/locale/words";

const tOs = domain("os");

interface TileSignal {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

interface TileMarks {
  readonly state: "3" | undefined;
  readonly note: string;
  readonly count: string | undefined;
  readonly dot: boolean;
  readonly label: string;
}

/** A tile's marks; `signal.label` is a source-words pattern with `{n}`, said through the `app` domain. */
export function tileMarks(title: string, error: string | undefined, signal: TileSignal | undefined, app = ""): TileMarks {
  const failed = error !== undefined;
  const waiting = !failed && signal !== undefined && signal.waiting > 0 ? signal.waiting : 0;
  const unread = !failed && signal?.unread === true;
  const note = failed ? tOs("Couldn’t run") : waiting > 0 && signal?.label ? sentence(app, signal.label, { n: waiting }) : "";
  const count = waiting > 0 ? (waiting > 99 ? "99+" : String(waiting)) : undefined;
  const label = [title, note, waiting > 0 && note === "" ? tOs("{n} waiting", { n: waiting }) : "", unread ? tOs("New messages") : ""]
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
