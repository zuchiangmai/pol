// What 布告栏 hands to its view (ctx.views.show("bulletin", board)). The view
// came with pol and is V0.2's (packages/ui/src/views/bulletin.tsx); this is
// what it reads and does, in the shape V0.2's view was written against. Every
// reader answers at once, from what the app has already read: the view never
// waits. `watch` says when the answers changed.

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

export interface BulletinBoard {
  readonly me: string | undefined;
  /** The city the person is in; null until it has been read. */
  city(): BoardCity | null;
  /** Whether the person may post and take down here. */
  can(city: BoardCity): boolean;
  programs(city: BoardCity): readonly BoardProgram[];
  /** Reads again. */
  load(): void;
  /** How many residents the city has. */
  count(city: BoardCity): number;
  /** The notices signed by someone in office, newest first. */
  notices(city: BoardCity): readonly BoardNotice[];
  today(city: BoardCity): BoardDay;
  watch(listener: () => void): () => void;
  /** True once the notice is kept on this device. */
  post(text: string): Promise<boolean>;
  takeDown(notice: BoardNotice): Promise<boolean>;
}

/** The longest notice, in code points (V0.2's NOTICE_MAX). */
export const NOTICE_MAX = 1000;
