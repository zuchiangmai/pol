import type { CallRequest, Delta, Receipt, Turn } from "./call.ts";
import type { Check } from "./trust.ts";

/** What the page may see of a verified channel: its checks and pins, never its keys. */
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

/** Why an AI step failed: setting up the channel (network, gateway, custody, upstream) or a call (the rest). */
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

/**
 * One step of a call as it happens, for the waiting panel: a verification check by its id (id-*, up-*, receipt-*,
 * upstream-1, pin) or a stage of the exchange (attest, custody, nodes, cached, seal, send, stream, receipt).
 */
export interface Step {
  id: string;
  status: "run" | "pass" | "fail" | "skip" | "info";
  detail?: string;
  /** The model node a check is about */
  node?: string;
}

/** A request to the AI worker. */
export type AiCall =
  | { op: "channel"; fresh?: boolean }
  | { op: "complete"; key: string; req: CallRequest }
  | { op: "jpeg"; data: Uint8ClampedArray; width: number; height: number; max: number }
  | { op: "cancel"; target: number };
/** A request with its id. */
export type AiRequest = AiCall & { id: number };

/** What the AI worker says back about a request. */
export type AiEvent =
  | { id: number; evt: "channel"; info: ChannelInfo }
  | { id: number; evt: "delta"; delta: Delta }
  | { id: number; evt: "step"; step: Step }
  | { id: number; evt: "done"; turn: Turn; receipt: Receipt; info: ChannelInfo }
  | { id: number; evt: "jpeg"; url: string }
  | { id: number; evt: "error"; code: AiFailCode; detail?: string; checks?: Check[] };

/** Whether a message from the worker is one of its events. */
export const isAiEvent = (m: unknown): m is AiEvent => !!m && typeof m === "object" && "evt" in m && "id" in m;
