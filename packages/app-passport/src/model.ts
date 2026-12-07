import type { Source } from "@pol/app-kit";
import type { PassportCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.passport": PassportModel;
  }
}

export const REDO_MS = 30_000;

type VisaKind = "resident" | "past" | "held" | "waiting" | "visit";

export interface VisaPage {
  readonly city: string;
  readonly name: string;
  readonly about: string;
  readonly hue: number;
  readonly kind: VisaKind;
  readonly coordinator: boolean;
  readonly here: boolean;
  readonly handle: string;
  readonly from: number | undefined;
  readonly until: number | undefined;
  readonly inviter: string;
  readonly busy: boolean;
  readonly error: string;
  readonly admit?: "open" | "manual";
  readonly closed?: number;
  readonly offline: boolean;
  readonly reserved?: string;
  readonly assigned?: string;
}

export interface Holder {
  readonly did: string | undefined;
  readonly name: string;
}

export interface Booklet {
  readonly holder: Holder;
  readonly pages: readonly VisaPage[];
  readonly now: number;
}

export interface Wanted {
  readonly city: string;
  readonly n: number;
}

export interface HeldVisaInvite {
  readonly city: string;
  readonly cityName: string;
  readonly handle: string;
  readonly cardName: string;
  readonly inviter: string;
}

export interface Met {
  readonly who: string;
  readonly name: string;
  readonly at: number;
  readonly city: string;
  readonly cityName: string;
  readonly standing: "resident" | "coordinator" | "not" | "unknown" | "";
}

export type Took =
  | { readonly kind: "city"; readonly city: string }
  | { readonly kind: "met"; readonly met: Met }
  | { readonly kind: "login"; readonly code: string }
  | { readonly kind: "no"; readonly why: string };

export interface PassportModel {
  readonly sources: {
    readonly booklet: Source<Booklet>;
    readonly wanted: Source<Wanted | null>;
    readonly held: Source<HeldVisaInvite | null>;
  };
  readonly commands: PassportCommands;
  code(city: string | undefined): Promise<string>;
  claim(city: string, keep?: boolean): Promise<void>;
  settle(city: string, keep: boolean): Promise<void>;
  ask(city: string, invitation: string, note?: string): Promise<void>;
  take(text: string): Promise<Took>;
  turned(n: number): Promise<void>;
}
