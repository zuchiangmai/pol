import { domain } from "@pol/locale/words";
import type { DynamoMode } from "../../lib/health/lab/dynamo.ts";

const t = domain("health");

interface Movement {
  id: string;
  name: () => string;
  pose: () => string;
  mode: DynamoMode;
}

export const MOVEMENTS: readonly Movement[] = [
  {
    id: "grip",
    name: () => t("Grip strength"),
    pose: () => t("Attach the grip handle. Sit with your elbow bent at 90° by your side, then squeeze as hard as you can."),
    mode: "force",
  },
  {
    id: "shoulder_flexion",
    name: () => t("Shoulder flexion"),
    pose: () => t("Hold the device with your arm straight by your side, then raise it forward and up as far as you can."),
    mode: "rom",
  },
  {
    id: "shoulder_extension",
    name: () => t("Shoulder extension"),
    pose: () => t("Hold the device with your arm straight by your side, then move it backward as far as you can."),
    mode: "rom",
  },
  {
    id: "shoulder_abduction",
    name: () => t("Shoulder abduction"),
    pose: () => t("Hold the device with your arm straight by your side, then raise it out to the side and up as far as you can."),
    mode: "rom",
  },
  {
    id: "shoulder_er",
    name: () => t("Shoulder external rotation"),
    pose: () => t("Keep your upper arm against your body with the elbow bent at 90°. Hold the device and turn your forearm outward."),
    mode: "rom",
  },
  {
    id: "shoulder_ir",
    name: () => t("Shoulder internal rotation"),
    pose: () => t("Keep your upper arm against your body with the elbow bent at 90°. Hold the device and turn your forearm inward."),
    mode: "rom",
  },
  {
    id: "elbow_flexion",
    name: () => t("Elbow flexion"),
    pose: () => t("Hold the device with your arm straight by your side, then bend your elbow as far as you can."),
    mode: "rom",
  },
];

export const movementName = (id: string | null): string => MOVEMENTS.find((m) => m.id === id)?.name() ?? id ?? t("Unknown movement");

export const movementPose = (id: string | null): string | null => MOVEMENTS.find((m) => m.id === id)?.pose() ?? null;
