import type { LinkState } from "@pol/device";

/** A way that goes is said once it has been gone this long, ms. */
export const DROP = 1500;
/** A way that comes back is believed once it has stayed this long, ms; until then the page says 正在连接…. */
export const HOLD = 3000;

/** What the page says of the way: `up` (nothing), `back` (it came back and is not believed yet: 正在连接…), `down` (离线). */
export type Shown = "up" | "back" | "down";

export interface Steady {
  /** What the page says at `at`, the link being `raw`. */
  read(raw: LinkState, at: number): Shown;
  /** When what is said may change with no new word from the link: read again then; undefined when it will not. */
  readonly due: number | undefined;
}

/** A steady reading of the way, starting from the link as it is when the page opens. */
export function steady(first: LinkState): Steady {
  let shown: Shown = first === "down" ? "down" : "up";
  let downSince: number | undefined;
  let upSince: number | undefined;
  let due: number | undefined;
  return {
    get due() {
      return due;
    },
    read(raw, at) {
      downSince = raw === "down" ? (downSince ?? at) : undefined;
      upSince = raw === "up" ? (upSince ?? at) : undefined;
      if (shown === "up" && downSince !== undefined && at - downSince >= DROP) shown = "down";
      else if (shown === "down" && raw !== "down") shown = "back";
      if (shown === "back") {
        if (raw === "down") shown = "down";
        else if (upSince !== undefined && at - upSince >= HOLD) shown = "up";
      }
      due =
        shown === "up" && downSince !== undefined
          ? downSince + DROP
          : shown === "back" && upSince !== undefined
            ? upSince + HOLD
            : undefined;
      return shown;
    },
  };
}
