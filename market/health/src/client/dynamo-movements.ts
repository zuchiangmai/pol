import { domain } from "@pol/locale/words";
import type { DynamoMode } from "./dynamo-model.ts";

const t = domain("health");

interface Movement {
  id: string;
  name: () => string;
  pose: () => string;
  modes: readonly DynamoMode[];
  verified: boolean;
}

const ALL: readonly Movement[] = [
  {
    id: "grip",
    name: () => t("Grip strength"),
    pose: () => t("Attach the grip handle. Sit with your elbow bent at 90° by your side, then squeeze as hard as you can."),
    modes: ["force"],
    verified: false,
  },
  {
    id: "shoulder_flexion",
    name: () => t("Shoulder flexion"),
    pose: () => t("Hold the device with your arm straight by your side, then raise it forward and up as far as you can."),
    modes: ["rom"],
    verified: true,
  },
  {
    id: "shoulder_extension",
    name: () => t("Shoulder extension"),
    pose: () => t("Hold the device with your arm straight by your side, then move it backward as far as you can."),
    modes: ["rom"],
    verified: false,
  },
  {
    id: "shoulder_abduction",
    name: () => t("Shoulder abduction"),
    pose: () => t("Hold the device with your arm straight by your side, then raise it out to the side and up as far as you can."),
    modes: ["rom"],
    verified: false,
  },
  {
    id: "shoulder_er",
    name: () => t("Shoulder external rotation"),
    pose: () => t("Keep your upper arm against your body with the elbow bent at 90°. Hold the device and turn your forearm outward."),
    modes: ["rom"],
    verified: false,
  },
  {
    id: "shoulder_ir",
    name: () => t("Shoulder internal rotation"),
    pose: () => t("Keep your upper arm against your body with the elbow bent at 90°. Hold the device and turn your forearm inward."),
    modes: ["rom"],
    verified: false,
  },
  {
    id: "elbow_flexion",
    name: () => t("Elbow flexion"),
    pose: () => t("Hold the device with your arm straight by your side, then bend your elbow as far as you can."),
    modes: ["rom"],
    verified: false,
  },
];

export const movementsFor = (trial: boolean): readonly Movement[] => ALL.filter((m) => m.verified || trial);

export const MOVEMENTS: readonly Movement[] = movementsFor(import.meta.env.DEV);

export const movementName = (id: string | null): string => ALL.find((m) => m.id === id)?.name() ?? id ?? t("Unknown movement");

export const movementPose = (id: string | null): string | null => ALL.find((m) => m.id === id)?.pose() ?? null;
