// A record as the device's store reads it, asks for it and writes it (packages/device records.ts keeps them;
// specs/record.md says what a record is): what an app and the kernel both know of records.

import type { Cid, Header, ValueMap } from "@pol/zu";

export interface RecordQuery {
  readonly by?: string;
  readonly to?: string;
  /** A type, or a class such as `app/*`. */
  readonly type?: string;
  readonly key?: string;
  /** Records replaced or removed too, not only what each path refers to now. */
  readonly all?: boolean;
}

/** A record as read: its header, checked, and its body when one is held that matches. */
export interface HeldRecord {
  readonly cid: Cid;
  readonly header: Header;
  readonly body: ValueMap | undefined;
  /** True for a record written on this device that the host has not kept yet. */
  readonly pending?: true;
}

export interface WriteInput {
  readonly type: string;
  readonly key: string;
  readonly body: ValueMap;
  readonly to?: string;
  readonly prev?: readonly Cid[];
  /** Defaults to now. A city's governance records need the host's clock (specs/city.md). */
  readonly at?: number;
  /**
   * The record only counts once the host has kept it (a name the first to ask
   * gets, a step in a chain the host orders): the write waits for the host's
   * word and fails when the host cannot be reached. A city's governance
   * records are always written so.
   */
  readonly confirmed?: boolean;
}
