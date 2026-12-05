import { type Audience, forPerson, isPicture, type Standing } from "@pol/contract/market";
import { sentence } from "@pol/locale/said";
import { domain, lang } from "@pol/locale/words";
import type { CSSProperties } from "react";

const tOs = domain("os");

/** How an installed app looks on its tile, besides its name: its mark, whether it came up, whom it is for. */
export interface Look {
  readonly icon: string;
  readonly color: string;
  /** What went wrong when it last loaded; undefined when it runs. */
  readonly error: string | undefined;
  /** Whom it is for, as its listing says; empty: everyone. */
  readonly for: readonly Audience[];
  /** False when its listing says it has no tile. */
  readonly desk: boolean;
}

/** Each installed app's look, by the app's ID. */
export type Looks = Readonly<Record<string, Look>>;

const APP_COLORS: Readonly<Record<string, { readonly c: string; readonly l: string }>> = {
  blue: { c: "#2e6fa6", l: "#eaf3fb" },
  ink: { c: "#14202b", l: "#dce3ea" },
  green: { c: "#3e7b3b", l: "#e4eccb" },
  violet: { c: "#4a3a7a", l: "#e4def5" },
  clay: { c: "#c8643c", l: "#fbe3d2" },
  teal: { c: "#1f6f6b", l: "#d2efea" },
  rose: { c: "#4e1f2b", l: "#f4d9df" },
};

const ICON_NAME = /^[aip]-[a-z]+$/;

interface Marked {
  readonly icon: string;
  readonly color: string;
}

/** The sprite the tile shows: the app's own, or the plain sheet for a name the sprite does not have. */
export const markIcon = (app: Marked): string => (ICON_NAME.test(app.icon) ? app.icon : "a-sheet");

/** The tile's class for its ground: the picture's own, or `app` for a plain icon on a colour. */
export const markClass = (app: Marked): string => (isPicture(app.icon) && ICON_NAME.test(app.icon) ? app.icon : "app");

/** The ground and ink of a plain icon's tile; none for a picture, whose ground is its class's. */
export function markColors(app: Marked): { readonly c: string; readonly l: string } | undefined {
  if (isPicture(app.icon)) return undefined;
  return APP_COLORS[app.color] ?? APP_COLORS.blue;
}

/** The ground and ink an app's mark is drawn in, as the `--c` and `--l` its tile reads; none for a picture. */
export const groundOf = (look: Marked): CSSProperties | undefined => {
  const colors = markColors(look);
  return colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined;
};

/** What an app's model says on its tile: how many wait for the person, said by `label`, and whether something is new. */
export interface TileSignal {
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

/** An installed app as the home reads it: whom it is for and whether it has a tile, as its listing says. */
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
 * Whether the home draws this app's tile for this person, by the rule the workshop offers it by (@pol/device
 * forPerson). `here` is undefined before the city has been read and when nobody is signed in.
 */
export const tileFor = (app: OnDesk, here: Standing | undefined): boolean => forPerson(app.for ?? [], here);

interface Listed {
  readonly title: string;
  readonly name: string;
}

/**
 * The apps the library lists: in the order of what each is called in the person's language, and with a search only
 * those whose title or name has what was typed in it.
 */
export function listedApps<T extends Listed>(apps: readonly T[], query: string): readonly T[] {
  const asked = query.trim().toLocaleLowerCase();
  const sorted = [...apps].sort((a, b) => a.title.localeCompare(b.title, lang()) || a.name.localeCompare(b.name));
  if (asked === "") return sorted;
  return sorted.filter((app) => app.title.toLocaleLowerCase().includes(asked) || app.name.toLocaleLowerCase().includes(asked));
}
