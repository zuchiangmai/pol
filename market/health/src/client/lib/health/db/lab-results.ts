import type { DynamoSide } from "../lab/dynamo.ts";

export interface BodyScan {
  start_ms: number;
  tz_min: number;
  device: string;
  values: Record<string, number | string | null>;
}

export interface FdTrial {
  uid: string;
  start_ms: number;
  tz_min: number;
  device: string;
  test: string;
  values: Record<string, number | string | null>;
}

export function sideOf(detail: unknown): DynamoSide | null {
  if (typeof detail !== "string") return null;
  try {
    const side = (JSON.parse(detail) as { s?: unknown }).s;
    return side === "left" || side === "right" ? side : null;
  } catch {
    return null;
  }
}
