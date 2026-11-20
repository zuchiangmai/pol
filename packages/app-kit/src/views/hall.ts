// What 设置's 语言 and 数据 hand to their view (ctx.views.show("hall", hall)).
// The view came with pol and is V0.2's 市政厅 (packages/ui/src/views/hall/),
// the two sections pol lacked. The plugin is packages/app-hall. The language
// is the page's own business (V0.2's i18n.js keeps it on this device), so it
// is not here; what is here is what the device keeps.

/** What this device keeps, counted from the kernel's stores. */
export interface HallData {
  /** Every record held, replaced and removed ones included. */
  readonly records: number;
  /** Of them, signed by the person on this device. */
  readonly mine: number;
  /** Written here and not kept by the city's host yet. */
  readonly pending: number;
  /** Written here and refused by the city's host. */
  readonly refused: number;
}

/** The files records refer to that this device holds. */
export interface HallFiles {
  readonly kept: number;
  /** Of them, not given to the city's host yet. */
  readonly pending: number;
}

/** What reading again from the city's host did. */
export interface HallRecovered {
  /** Records held before, and after. */
  readonly before: number;
  readonly after: number;
}

/** The person's space on the city's host (garden, zumind 0140), in bytes. */
export interface HallSpace {
  readonly used: number;
  readonly quota: number;
}

/** A record the person signed, newest first: its type and when. */
export interface HallSigned {
  readonly type: string;
  readonly at: number;
  /** The name of the app on this device that signs this type; absent when none does. */
  readonly app?: string;
  /** That app's short name, the domain its title is said in in the person's language (@pol/ui/words appTitle); absent for a resident's app, whose title is as they wrote it. */
  readonly appName?: string;
}

/** A city the page keeps (ctx.places, zumind 0157), as 设置 › 城 lists it. */
export interface HallCity {
  readonly did: string;
  /** Its name, or the end of its DID while it says none. */
  readonly name: string;
  /** What it says it is. */
  readonly about?: string;
  /** Its site, from its DID document. */
  readonly host?: string;
  /** How the person stands there; undefined while not known. */
  readonly standing?: "coordinator" | "curator" | "resident" | "waiting" | "visitor";
  /** The page's own city: its host serves the page. It is not removed. */
  readonly own: boolean;
  /** The city the page shows now. */
  readonly shown: boolean;
  /** No dot for it. */
  readonly quiet: boolean;
  /** Records written to it that this device holds. */
  readonly records: number;
  /** Whether this city has no coordinator besides the person. */
  readonly lastCoordinator: boolean;
}

export interface HallApi {
  /** The DID of the person on this device; empty when none is unlocked. */
  me(): string;
  /** The city's name, for saying where records go. */
  city(): string;
  /** The person's space on the city's host; undefined when it cannot be read now (offline, or no garden). */
  space(): Promise<HallSpace | undefined>;
  /** The newest records the person signed on this device, at most `n`. */
  signed(n: number): readonly HallSigned[];
  /** How many apps are installed on this device. */
  apps(): number;
  /** The city's host, where records are read again from. */
  host(): string;
  /** False until the device's records have been counted once: data() and signed() are not yet known. */
  settled(): boolean;
  data(): HallData;
  files(): Promise<HallFiles>;
  /**
   * Reads again from the city's host: the person's own records, and every
   * set this device has read before, compared with the host's. What the host
   * has and this device lacks is fetched; what this device wrote and the host
   * lacks is sent. Nothing on this device is deleted. Throws when the host
   * cannot be reached.
   */
  recover(): Promise<HallRecovered>;
  /** The cities the page keeps, in the order of the city list; empty on a page that keeps none. */
  cities(): readonly HallCity[];
  /** Turns a city's dot off (quiet) or on. */
  quiet(did: string, on: boolean): void;
  /** Takes off the list a city the person only visited; false for one they live in, the page's own or the shown. */
  forgetCity(did: string): boolean;
  /** Leaves a city the person lives in (the passport signs it); fails with what to say when it cannot. */
  leave(did: string): Promise<void>;
  /** Calls `changed` when the answers above changed; what it returns stops it. */
  watch(changed: () => void): () => void;
}
