import type { MainProps, Source } from "@pol/ui";
import type { HealthDeskModel } from "../model.ts";
import type { BikeLine, Board, Result, RoomStay, Session, Staff, Who } from "./lib/desk.ts";
import type { Built, ManualObs } from "./lib/submit.ts";

export type Gate =
  | { readonly k: "loading" }
  | { readonly k: "noaccess" }
  | { readonly k: "error"; readonly code: string }
  | { readonly k: "ready"; readonly admins: readonly string[] };

export interface PassNow {
  readonly text: string | null;
  readonly figure: QrFigure | null;
}

export interface BoardNow {
  readonly board: Board | null;
  readonly at: number;
  readonly err: string | null;
}

export interface QrFigure {
  readonly size: number;
  readonly ground: string;
  readonly light: string;
  readonly ink: string;
  readonly dark: string;
}

type Done = Result<Record<string, never>>;

export interface DeskFace {
  readonly hooks: {
    readonly gate: Source<Gate>;
    readonly board: Source<BoardNow>;
    readonly rooms: Source<readonly RoomStay[] | null>;
    readonly bikes: Source<readonly BikeLine[] | null>;
    readonly notes: HealthDeskModel["sources"]["notes"];
    readonly recent: HealthDeskModel["sources"]["recent"];
    readonly account: HealthDeskModel["sources"]["account"];
    readonly pass: Source<PassNow>;
  };

  recheck(): void;
  revoke(): void;
  refresh(): void;

  who(qr: string): Promise<Result<Who>>;
  start(qr: string, target: { readonly device: string } | { readonly room: string; readonly until: number }): Promise<Result<Session>>;
  stop(session: string): Promise<Done>;
  release(room: string, from: number): Promise<Result<{ room: string; to: number }>>;
  roomsNow(): Promise<Result<RoomStay[]>>;
  roomMove(a: {
    readonly room: string;
    readonly from: number;
    readonly to?: string;
    readonly prev?: { readonly room: string; readonly from: number };
  }): Promise<Result<{ room: string; name: string; from: number }>>;
  bikeEnd(device: string, from: number): Promise<Done>;
  bikeClear(device: string): Promise<Done>;
  submit(a: { readonly qr: string; readonly device: string; readonly id: string; readonly ct: string }): Promise<Done>;
  claim(pending: string, qr: string): Promise<Done>;
  staff(): Promise<Result<Staff>>;
  staffAdd(pass: string, name: string): Promise<Result<Staff>>;
  staffRemove(id: string): Promise<Result<Staff>>;
  seal(o: { readonly qr: string; readonly device: string; readonly obs: readonly ManualObs[] }): Promise<Built>;

  readonly setNote: HealthDeskModel["setNote"];
  readonly addRecent: HealthDeskModel["addRecent"];
  readonly dropRecent: HealthDeskModel["dropRecent"];

  lens(box: HTMLElement, onCode: (code: string) => void): () => void;
  print(): void;
  deviceCode(device: string): Promise<QrFigure | undefined>;
  now(): number;
}

export type DeskProps = MainProps<DeskFace, "health-desk">;
export type T = DeskProps["t"];

export type Screen =
  | { readonly k: "board" }
  | { readonly k: "pending" }
  | { readonly k: "codes" }
  | { readonly k: "staff" }
  | { readonly k: "customer"; readonly qr: string; readonly who: Who }
  | { readonly k: "running"; readonly qr: string; readonly session: Session }
  | { readonly k: "checkin"; readonly qr: string; readonly uid: string; readonly room?: string }
  | { readonly k: "submit"; readonly qr: string; readonly uid: string };

export interface Kit {
  readonly p: DeskProps;
  readonly t: T;
  readonly title: string;
  readonly admin: boolean;
  go(s: Screen): void;
  home(): void;
  customer(qr: string): Promise<void>;
  fail(code: string, context?: string): void;
}
