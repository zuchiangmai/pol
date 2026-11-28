// What 布告栏's two sides share (packages/ui/README.md): the object layer
// (index.ts, board.ts) hands the page this model, and the interface plugin
// (client/) draws it. Types only, and the one limit both sides hold a notice
// to; neither side imports the other's code.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 布告栏's model, provided by the door for the app (packages/device views.ts show). */
    "model.bulletin": BulletinModel;
  }
}

/** The longest notice, in code points. */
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
  /** True for a notice written on this device that the city's host has not kept yet. */
  readonly pending: boolean;
  /** Kept by the city from V0.2 for a coordinator who has not upgraded yet: nobody takes it down. */
  readonly archived?: boolean;
}

export interface BoardEvent {
  readonly id: string;
  readonly start: number;
  readonly title: string;
  /** The IANA zone the event's times are written in; none or empty: the viewer's. */
  readonly tz?: string;
}

/** The viewer's day: [from, to), the events on it, and what happened in the city during it. */
export interface BoardDay {
  readonly from: number;
  readonly to: number;
  readonly events: readonly BoardEvent[];
  readonly joined: number;
  readonly posted: number;
}

/** One open residency programme. No record type carries these yet, so the list is empty. */
export interface BoardProgram {
  readonly id: string;
  readonly title: string;
  readonly from?: number;
  readonly to?: number;
  readonly until?: number;
  readonly seats?: number;
}

/** The board as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface Board {
  /** False while the local projection has not completed its first fold. */
  readonly loaded?: boolean;
  /** The city the person is in; null until it has been read. */
  readonly city: BoardCity | null;
  /** Whether the person may post and take down here: they hold the coordinator's office now. */
  readonly can: boolean;
  /** How many residents the city has. */
  readonly residents: number;
  /** The notices signed by someone in office, and those the city keeps from V0.2, newest first. */
  readonly notices: readonly BoardNotice[];
  readonly programs: readonly BoardProgram[];
  readonly today: BoardDay;
}

export interface BulletinModel {
  readonly sources: { readonly board: Source<Board> };
  /** Keeps a notice on this device (it is sent when the city can be reached): true once kept, false for one empty or too long. */
  post(text: string): Promise<boolean>;
  /** Takes down the notice the board shows under `id`: true once done, false for one it does not show. */
  takeDown(id: string): Promise<boolean>;
}
