import type { Source } from "@pol/app-kit/source";
import type { LiveCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.live": LiveModel;
  }
}

export const SAY_MAX = 280;

export const UNDECIDED = "u";
export type SeatKey = number | typeof UNDECIDED;

export interface LiveEvent {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string | undefined;
  readonly place: string;
  readonly polis: string;
  readonly scope: "public" | "polis" | "link";
  readonly review: "" | "ok" | "pending" | "no";
  readonly state: "" | "live" | "ended" | "cancelled";
  readonly hosts: readonly string[];
  readonly mods: readonly string[];
  readonly going: number;
  readonly approved: number;
  readonly here: number;
  readonly amGoing: boolean;
  readonly amApproved: boolean;
  readonly amHere: boolean;
  readonly canWrite: boolean;
  readonly checkin: boolean;
  readonly live?: boolean;
}

export interface Thought {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly text: string;
  readonly likes: ReadonlySet<string>;
  readonly ups: number;
  readonly state: "open" | "hide";
  readonly own: boolean;
  readonly anon?: boolean;
  readonly mine?: boolean;
  readonly liked?: boolean;
  readonly pending: boolean;
  readonly re?: string;
  readonly mark?: "off" | "dup";
  readonly dupOf?: string;
}

export interface View {
  readonly id: number;
  readonly name: string;
  readonly say: string;
  readonly slot: number;
  readonly of: readonly string[];
}

export interface ViewDoc {
  readonly t: number;
  readonly n: number;
  readonly views: readonly View[];
  readonly agree: string;
  readonly off?: readonly string[];
  readonly loose?: readonly string[];
  readonly full?: number;
  readonly most?: number;
  readonly last?: boolean;
  readonly readThrough?: { readonly at: number; readonly id: string };
}

export interface Placed {
  readonly total: number;
  readonly people: number;
  readonly views: readonly { readonly id: number; readonly slot: number; readonly n: number }[];
  readonly undecided: number;
  readonly mine: SeatKey | null;
  readonly seats: readonly { readonly key: SeatKey; readonly slot: number; readonly n: number }[];
  readonly of: ReadonlyMap<string, number>;
}

export interface RoomView extends View {
  readonly n: number;
  readonly says: readonly Thought[];
}

export interface RoomReport {
  readonly by: string;
  readonly key: string;
  readonly title: string;
  readonly about: string;
  readonly archivedAt: number;
  readonly pending: boolean;
}

export interface Room {
  readonly open: readonly Thought[];
  readonly flow: readonly Thought[];
  readonly hidden: readonly Thought[];
  readonly placed: Placed;
  readonly view: ViewDoc | null;
  readonly views: readonly RoomView[];
  readonly agree: Thought | null;
  readonly off: readonly Thought[];
  readonly loose: readonly Thought[];
  readonly primer: readonly Thought[];
  readonly voices: number;
  readonly heard: "off" | "idle" | "busy";
  readonly pending: number;
  readonly report: RoomReport | null;
  readonly mySeat?: string;
}

export interface LiveCity {
  readonly id: string;
  readonly name: string;
  readonly resident: boolean;
  readonly manage: boolean;
}

export interface Live {
  readonly read: boolean;
  readonly settled: boolean;
  readonly syncing: boolean;
  readonly me: string;
  readonly city: LiveCity;
  readonly ai: boolean;
  readonly anon?: boolean;
  readonly events: ReadonlyMap<string, LiveEvent>;
  readonly rooms: ReadonlyMap<string, Room>;
}

interface SayOptions {
  readonly named?: boolean;
  readonly re?: string;
}

export interface LiveModel {
  readonly sources: { readonly live: Source<Live> };
  readonly commands: LiveCommands;
  say(event: string, text: string, options?: SayOptions): Promise<void>;
  like(event: string, thought: string, on: boolean): Promise<void>;
  prepare?(event: string): Promise<void>;
  hide(event: string, thought: string): Promise<void>;
  restore(event: string, thought: string): Promise<void>;
  mark(event: string, thought: string, as: "off" | "dup", of?: string): Promise<void>;
  unmark(event: string, thought: string): Promise<void>;
  seal(event: string, input?: { readonly title?: string; readonly about?: string }): Promise<void>;
  draftAbout(event: string): Promise<string>;
  ask(event: string, poke: boolean): Promise<void>;
  poll(event: string): Promise<void>;
}
