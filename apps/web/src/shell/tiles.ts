// What a desktop tile says besides the app's name, as V0.2's desktop drew it
// (sibian-os src/system/desktop.tsx): 出错 for an app that did not come up,
// the app's own line under its name, a red count of what waits for the
// person, and a dot for something not yet seen. The count and the dot are
// what the app's view told the shell (os.waiting, os.unread). No DOM here.

import { domain } from "@pol/ui/words";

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

export function tileMarks(title: string, error: string | undefined, signal: TileSignal | undefined): TileMarks {
  const failed = error !== undefined;
  const waiting = !failed && signal !== undefined && signal.waiting > 0 ? signal.waiting : 0;
  const unread = !failed && signal?.unread === true;
  const note = failed ? tOs("出错") : waiting > 0 ? (signal?.label ?? "") : "";
  const count = waiting > 0 ? (waiting > 99 ? "99+" : String(waiting)) : undefined;
  const label = [title, note, waiting > 0 && note === "" ? tOs("{n} 项待处理", { n: waiting }) : "", unread ? tOs("有新消息") : ""]
    .filter(Boolean)
    .join("：");
  return { state: failed ? "3" : undefined, note, count, dot: count === undefined && unread, label };
}

/** What an app's page says when the app did not come up (V0.2's words). */
export const failedLine = (error: string): string => tOs("无法打开：{why}", { why: error });

/** The publisher of the apps that come with pol (packages/app-workshop POL). */
const POL = "pol";

/**
 * The apps V0.2 drew on the desktop only for the people who run the city: its
 * manifests' `for` and `inviters` (sibian-os src/apps/<app>/manifest.js), read
 * by src/system/desk-core.js `allowed`. They are the city's default installs
 * after the upgrade, so everyone has them; only their tiles follow the office.
 */
const OFFICE: Readonly<Record<string, { readonly for: "coordinators" | "curators"; readonly inviters?: true }>> = {
  embassy: { for: "coordinators", inviters: true },
  curate: { for: "curators" },
  echo: { for: "coordinators" },
};

/**
 * The apps V0.2 never drew on the desktop (its manifests' `desktop: false`): they are opened from an event's page or
 * fill a place in another app's page (现场, 录制, 黑客松 from an event; Social Layer inside 活动, 策展 and 大使馆).
 */
const NO_TILE: ReadonlySet<string> = new Set(["hack", "live", "sola", "tape"]);

/** True for an app that came with pol and that V0.2 kept off the desktop: installed, running, and with no tile. */
export const offDesk = (name: string, publisher: string): boolean => publisher === POL && NO_TILE.has(name);

/** What the person is in the city on this device. */
export interface Standing {
  readonly resident: boolean;
  readonly roles: ReadonlySet<string>;
}

/** True for an app that came with pol and that V0.2 drew only for some offices: its tile waits until the city has been read. */
export const forOffice = (name: string, publisher: string): boolean => publisher === POL && name in OFFICE;

/**
 * Whether the desktop draws this app's tile for this person, as V0.2 did:
 * every app but the three above for everyone; 策展 for coordinators and
 * curators; 大使馆 and 回声 for coordinators, and 大使馆 also for an inviter who
 * lives here. Before the city has been read (`here` undefined) such a tile is
 * not drawn. A resident's own app of the same name is not concerned.
 */
export function tileFor(name: string, publisher: string, here: Standing | undefined): boolean {
  const rule = publisher === POL ? OFFICE[name] : undefined;
  if (!rule) return true;
  if (!here) return false;
  if (rule.inviters && here.resident && here.roles.has("inviter")) return true;
  const coordinator = here.roles.has("coordinator");
  return rule.for === "coordinators" ? coordinator : coordinator || here.roles.has("curator");
}
