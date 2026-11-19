// What 设置's 语言 and 数据 hand to their view (ctx.slots.show("hall", hall)).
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

export interface HallApi {
  /** The DID of the person on this device; empty when none is unlocked. */
  me(): string;
  /** The city's host, where records are read again from. */
  host(): string;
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
  /** Calls `changed` when the answers above changed; what it returns stops it. */
  watch(changed: () => void): () => void;
}
