/* 服务台各页共用的类型：当前页、上下文。不放界面文字。 */
import type { ViewOs } from "../../os.ts";
import type { Board, Desk, Result, Session, Who } from "./lib/health/desk/desk.ts";
import type { Notes } from "./lib/health/desk/notes.ts";
import type { Recent } from "./lib/health/desk/recent.ts";

/** 服务台用到的 os：pol 的壳交给视图的那一份 */
export type DeskOs = ViewOs;

export type Screen =
  | { k: "board" }
  | { k: "pending" }
  | { k: "codes" }
  | { k: "staff" }
  | { k: "customer"; qr: string; who: Who }
  | { k: "running"; qr: string; session: Session }
  | { k: "reissue"; qr: string; uid: string }
  | { k: "checkin"; qr: string; uid: string; room?: string }
  | { k: "submit"; qr: string; uid: string };

export interface Deps {
  /** 测试注入：时钟、刷新间隔、密文上限 */
  now?: () => number;
  pollMs?: number;
  maxCt?: number;
}

export interface Ctx {
  os: DeskOs;
  desk: Desk;
  notes: Notes;
  /** 最近扫码（本机，24 小时、最多 20 人） */
  recent: Recent;
  board: Board | null;
  /** 看板最近一次取成功的时刻（毫秒），还没取到是 0 */
  boardAt: number;
  admin: boolean;
  now: () => number;
  maxCt: number | undefined;
  /** 顾客的称呼：有备注用备注，没有是「顾客 ·· 后四码」 */
  label(uid: string): string;
  /** 本机备注的原文，没有是空串 */
  noteOf(uid: string): string;
  setNote(uid: string, text: string): void;
  /** 取这些身份号的备注，只在要画的时候才读 */
  want(uids: string[]): void;
  go(s: Screen): void;
  /** 回到看板 */
  home(): void;
  /** 重新取一次这位顾客（who）并回到他的页；取不到回看板 */
  customer(qr: string): Promise<void>;
  /** 失败时的提示条 */
  fail(code: string, context?: string): void;
  /** 立刻刷新看板 */
  refresh(): void;
  /** 做一个动作。V0.2 在网络出错时记下签好的请求重发；pol 的记录先存在本机、由内核送出，没有要重发的 */
  act<T>(key: string, run: (o: { signed?: unknown }) => Promise<Result<T>>): Promise<Result<T>>;
}
