import { domain } from "@pol/locale/words";

const t = domain("health");

export const DEVICE_MODEL = {
  seca: "SECA mBCA Pro",
  fd: "VALD ForceDecks",
  bike: "KICKR BIKE SHIFT",
  dynamo: "VALD DynaMo Plus",
} as const;

export type Kind = keyof typeof DEVICE_MODEL;

export const CHECKPOINT: Record<Kind, number> = { seca: 1, dynamo: 2, fd: 3, bike: 4 };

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
