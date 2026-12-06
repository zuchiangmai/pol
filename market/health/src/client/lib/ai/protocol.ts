import type { CallRequest, Delta, Receipt, Turn } from "./call.ts";
import type { Check } from "./trust.ts";

export interface ChannelInfo {
  at: number;
  model: string;
  notAfter: number;
  composeHash: string;
  reviewed: boolean;
  source: string;
  gateway: Check[];
  pinned: { id: string; endpoint: string; expiresAt: number; checks: Check[] }[];
}

export type AiFailCode =
  | "network"
  | "gateway"
  | "custody"
  | "upstream"
  | "auth"
  | "quota"
  | "rate"
  | "shared"
  | "session"
  | "http"
  | "e2ee"
  | "cancelled"
  | "image"
  | "crash";

export interface Step {
  id: string;
  status: "run" | "pass" | "fail" | "skip" | "info";
  detail?: string;
  node?: string;
}

export type AiCall =
  | { op: "channel"; fresh?: boolean }
  | { op: "complete"; key: string; req: CallRequest }
  | { op: "jpeg"; data: Uint8ClampedArray; width: number; height: number; max: number }
  | { op: "cancel"; target: number };
export type AiRequest = AiCall & { id: number };

export type AiEvent =
  | { id: number; evt: "channel"; info: ChannelInfo }
  | { id: number; evt: "delta"; delta: Delta }
  | { id: number; evt: "step"; step: Step }
  | { id: number; evt: "done"; turn: Turn; receipt: Receipt; info: ChannelInfo }
  | { id: number; evt: "jpeg"; url: string }
  | { id: number; evt: "error"; code: AiFailCode; detail?: string; checks?: Check[] };

export const isAiEvent = (m: unknown): m is AiEvent => !!m && typeof m === "object" && "evt" in m && "id" in m;
