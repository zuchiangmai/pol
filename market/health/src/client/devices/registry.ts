import { domain } from "@pol/locale/words";

const t = domain("health");

export const DEVICES = {
  seca: { model: "SECA mBCA Pro", checkpoint: 1, everyDays: 28, results: "scans" },
  dynamo: { model: "VALD DynaMo Plus", checkpoint: 2, everyDays: 28, results: "dynamo" },
  fd: { model: "VALD ForceDecks", checkpoint: 3, everyDays: 14, results: "fd" },
  bike: { model: "KICKR BIKE SHIFT", checkpoint: 4, everyDays: 7, results: "rides" },
} as const;

export type Kind = keyof typeof DEVICES;

export const KINDS: readonly Kind[] = ["seca", "dynamo", "fd", "bike"];

export const kindOf = (name: string): Kind | null => KINDS.find((kind) => kind === name) ?? null;

export function deviceTitle(kind: Kind): string {
  switch (kind) {
    case "seca":
      return t("Body Fat & Muscle");
    case "fd":
      return t("Jump & Power");
    case "bike":
      return t("VO2 Max");
    case "dynamo":
      return t("Grip Strength");
  }
}
