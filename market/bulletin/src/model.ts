import type { Source } from "@pol/app-kit";
import type { BulletinCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.bulletin": BulletinModel;
  }
}

export const NOTICE_MAX = 1000;

export interface BoardCity {
  readonly id: string;
  readonly name: string;
}

export interface BoardNotice {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly body: { readonly text: string };
  readonly pending: boolean;
  readonly archived?: boolean;
}

interface BoardEvent {
  readonly id: string;
  readonly start: number;
  readonly title: string;
  readonly tz?: string;
}

export interface BoardDay {
  readonly from: number;
  readonly to: number;
  readonly events: readonly BoardEvent[];
  readonly joined: number;
  readonly posted: number;
}

export interface BoardProgram {
  readonly id: string;
  readonly title: string;
  readonly from?: number;
  readonly to?: number;
  readonly until?: number;
  readonly seats?: number;
}

export interface Board {
  readonly me?: string | undefined;
  readonly loaded?: boolean;
  readonly city: BoardCity | null;
  readonly can: boolean;
  readonly residents: number;
  readonly notices: readonly BoardNotice[];
  readonly programs: readonly BoardProgram[];
  readonly today: BoardDay;
}

export function canWithdraw(board: Board, notice: BoardNotice): boolean {
  return board.can && !!board.city && !notice.archived && notice.by !== board.city.id && notice.by === board.me;
}

export interface BulletinModel {
  readonly sources: { readonly board: Source<Board> };
  readonly commands: BulletinCommands;
}
