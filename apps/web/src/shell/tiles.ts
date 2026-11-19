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
