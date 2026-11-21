// What 健康服务台's registration hands its page (index.ts): the model's
// sources as hooks and its actions; and what the page does on its side, which
// touches the browser and so is done in the plugin's apply: asking the health
// backend (whether this person is staff, the board, each request, signed by
// the model), sealing a result entered by hand to the person's key, the
// camera, printing, a device's code. Types only, and the screens the page
// moves between.

import type { MainProps, Source } from "@pol/ui";
import type { HealthDeskModel } from "../model.ts";
import type { Board, Result, Session, Staff, Who } from "./lib/desk.ts";
import type { Built, ManualObs } from "./lib/submit.ts";

/** Whether this person is staff of the desk, as the backend said when the page was opened. */
export type Gate =
  | { readonly k: "loading" }
  | { readonly k: "noaccess" }
  | { readonly k: "error"; readonly code: string }
  | { readonly k: "ready"; readonly admins: readonly string[] };

/** The code a new staff member shows an admin (a health-pass JWS, protocol 4 staff), made again every 30 seconds while shown. */
export interface PassNow {
  readonly text: string | null;
  readonly figure: QrFigure | null;
}

/** The board as last fetched: null until it has been once; `at`, when it was; `err`, the code of the last fetch that failed. */
export interface BoardNow {
  readonly board: Board | null;
  readonly at: number;
  readonly err: string | null;
}

/** A QR code as V0.2 drew it (lib/ui.js qr): its size in modules, margin included, its ground and its modules. */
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
    readonly notes: HealthDeskModel["sources"]["notes"];
    readonly recent: HealthDeskModel["sources"]["recent"];
    /** This device's desk account id: who this staff member is at the backend. */
    readonly account: HealthDeskModel["sources"]["account"];
    /** The code to show an admin; made while listened to. */
    readonly pass: Source<PassNow>;
  };

  // Whether this person is staff: asked of the backend while the page is open (the gate hook).
  /** Asks again (重新检查). */
  recheck(): void;
  /** The backend said this person is not staff (any more): the page says so until asked again. */
  revoke(): void;
  /** Fetches the board now. */
  refresh(): void;

  // The desk's requests (protocol 4), each signed as the staff member. One that failed for the network is sent
  // again as it was signed, the next time the same thing is asked (the backend answers it as it answered the first).
  who(qr: string): Promise<Result<Who>>;
  start(qr: string, target: { readonly device: string } | { readonly room: string; readonly until: number }): Promise<Result<Session>>;
  stop(session: string): Promise<Done>;
  submit(a: { readonly qr: string; readonly device: string; readonly id: string; readonly ct: string }): Promise<Done>;
  claim(pending: string, qr: string): Promise<Done>;
  staff(): Promise<Result<Staff>>;
  /** Adds the person whose desk code `pass` is, as the backend checks it, under `name`. */
  staffAdd(pass: string, name: string): Promise<Result<Staff>>;
  staffRemove(id: string): Promise<Result<Staff>>;
  /** A result entered by hand: attested by the backend and sealed to the key in `qr`, ready to submit. */
  seal(o: { readonly qr: string; readonly device: string; readonly obs: readonly ManualObs[] }): Promise<Built>;

  // The model's actions (model.ts).
  readonly setNote: HealthDeskModel["setNote"];
  readonly addRecent: HealthDeskModel["addRecent"];
  readonly dropRecent: HealthDeskModel["dropRecent"];

  // The page's side.
  /** The camera's viewfinder in `box`, reading QR codes; what it returns closes it. */
  lens(box: HTMLElement, onCode: (code: string) => void): () => void;
  /** Prints the page (the device codes). */
  print(): void;
  /** The QR code of a device's self-service page, at the city's address; undefined when it cannot be made. */
  deviceCode(device: string): Promise<QrFigure | undefined>;
  /** Now, in milliseconds. */
  now(): number;
}

export type DeskProps = MainProps<DeskFace, "health-desk">;
export type T = DeskProps["t"];

/** Where the page is. */
export type Screen =
  | { readonly k: "board" }
  | { readonly k: "pending" }
  | { readonly k: "codes" }
  | { readonly k: "staff" }
  | { readonly k: "customer"; readonly qr: string; readonly who: Who }
  | { readonly k: "running"; readonly qr: string; readonly session: Session }
  | { readonly k: "checkin"; readonly qr: string; readonly uid: string; readonly room?: string }
  | { readonly k: "submit"; readonly qr: string; readonly uid: string };

/** What the page hands each screen: its props, and the page's own moves. */
export interface Kit {
  readonly p: DeskProps;
  readonly t: T;
  /** The app's name, as on its tile. */
  readonly title: string;
  /** Whether this person is an admin of the desk: they may manage its staff. */
  readonly admin: boolean;
  go(s: Screen): void;
  /** Back to the board, fetched again. */
  home(): void;
  /** Asks again who `qr` is and shows them; back to the board, saying why, when that fails. */
  customer(qr: string): Promise<void>;
  /** Says a request failed; a refusal for want of staff closes the desk. */
  fail(code: string, context?: string): void;
}
