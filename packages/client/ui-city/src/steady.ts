import type { LinkState } from "@pol/device";

export const DROP = 1500;
export const HOLD = 3000;

type Shown = "up" | "back" | "down";

interface Steady {
  read(raw: LinkState, at: number): Shown;
  readonly due: number | undefined;
}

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
