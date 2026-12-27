import { domain } from "@pol/locale/words";
import { ArrowUpFromLine, Bike, Gauge, PersonStanding } from "lucide-react";
import type { ReactNode } from "react";
import type { Shape } from "../loading/shapes.ts";
import dynamoPlus from "./dynamo-plus.webp";
import forcedecks from "./forcedecks.webp";
import guideBike from "./guide-bike.svg";
import guideDynamo from "./guide-dynamo.svg";
import guideFd from "./guide-fd.svg";
import guideSeca from "./guide-seca.svg";
import kickrBike from "./kickr-bike.webp";
import secaMbca from "./seca-mbca.webp";

const t = domain("health");

interface Device {
  model: string;
  title: () => string;
  checkpoint: number;
  everyDays: number;
  results: "scans" | "dynamo" | "fd" | "rides";
  shape: Shape;
  icon: ReactNode;
  art: ReactNode;
  photo: { src: string; width: number; height: number };
  guide: string;
}

export const DEVICES = {
  seca: {
    model: "SECA mBCA Pro",
    title: () => t("Body Fat & Muscle"),
    checkpoint: 1,
    everyDays: 28,
    results: "scans",
    shape: "body",
    icon: <PersonStanding />,
    photo: { src: secaMbca, width: 344, height: 640 },
    guide: guideSeca,
    art: (
      <>
        <rect x="8" y="38" width="32" height="5" rx="2" />
        <path d="M24 38V5h-9M12 38V29a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v9M24 15h4" />
        <rect x="28" y="11" width="7" height="9" rx="1.5" />
      </>
    ),
  },
  dynamo: {
    model: "VALD DynaMo Plus",
    title: () => t("Grip Strength"),
    checkpoint: 2,
    everyDays: 28,
    results: "dynamo",
    shape: "grip",
    icon: <Gauge />,
    photo: { src: dynamoPlus, width: 720, height: 287 },
    guide: guideDynamo,
    art: (
      <>
        <path d="M33 15H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h27l4 3V12zM10 15v18" />
        <path d="M37 12h5a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3h-5" />
        <rect x="15" y="19" width="14" height="6" rx="1" />
        <path d="M15.5 29H18M20.8 29h2.5M26 29h2.5" />
      </>
    ),
  },
  fd: {
    model: "VALD ForceDecks",
    title: () => t("Jump & Power"),
    checkpoint: 3,
    everyDays: 14,
    results: "fd",
    shape: "jump",
    icon: <ArrowUpFromLine />,
    photo: { src: forcedecks, width: 720, height: 403 },
    guide: guideFd,
    art: (
      <>
        <path d="M9 13h13v20H4zM39 13H26v20h18zM4 33v3h18v-3M26 33v3h18v-3" />
        <path d="M7 36v3M19 36v3M29 36v3M41 36v3" />
      </>
    ),
  },
  bike: {
    model: "KICKR BIKE SHIFT",
    title: () => t("VO2 max", { $ctx: "station" }),
    checkpoint: 4,
    everyDays: 7,
    results: "rides",
    shape: "wheel",
    icon: <Bike />,
    photo: { src: kickrBike, width: 720, height: 481 },
    guide: guideBike,
    art: (
      <>
        <circle cx="14" cy="31" r="9" />
        <circle cx="31" cy="33" r="5" />
        <path d="M14 22l12-1 6 7M14 40h17v-2M26 21V15h12M18 15h8M20 8v7M15 8h10M31 33l5 3M5 43h38" />
        <path d="M38 17V9h3a4 4 0 0 1 0 8" />
      </>
    ),
  },
} as const satisfies Record<string, Device>;

export type Kind = keyof typeof DEVICES;

export const KINDS: readonly Kind[] = ["seca", "dynamo", "fd", "bike"];

export const kindOf = (name: string): Kind | null => KINDS.find((kind) => kind === name) ?? null;

export const deviceTitle = (kind: Kind): string => DEVICES[kind].title();
