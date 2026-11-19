/* 主线程和 ocr.worker 之间的消息。纯类型和小函数，不碰 Worker。 */
import type { MatchItem, Suggestion } from "./lib/health/ocr/match.ts";
import type { Img, OcrLine } from "./lib/health/ocr/types.ts";

/** 用户自己建的指标（目录里没有，没有预先算好的向量），匹配时现算 */
export interface ExtraMetric {
  code: string;
  name: string;
  unit: string;
}

export type OcrCall =
  | { op: "prepare"; base: string }
  | { op: "recognize"; img: Img }
  | { op: "prepareMatch"; base: string }
  | { op: "match"; items: MatchItem[]; extra: ExtraMetric[] };
export type OcrRequest = OcrCall & { id: number };

export type OcrEvent =
  | { id: number; evt: "download"; done: number; total: number }
  | { id: number; evt: "progress"; done: number; total: number }
  | { id: number; evt: "ready" }
  | { id: number; evt: "lines"; lines: OcrLine[] }
  | { id: number; evt: "matches"; matches: Suggestion[][] }
  | { id: number; evt: "error"; code: "network" | "integrity" | "engine" | "image"; detail?: string };

export const isOcrEvent = (m: unknown): m is OcrEvent => !!m && typeof m === "object" && "evt" in m && "id" in m;
