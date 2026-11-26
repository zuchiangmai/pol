// A record as the device's store reads it, asks for it and writes it (packages/device records.ts keeps them;
// specs/record.md says what a record is): what an app and the kernel both know of records.

import { Cid, type Header, type ValueMap } from "@pol/zu";

export interface RecordQuery {
  readonly by?: string;
  readonly to?: string;
  /** A type, or a class such as `app/*`. */
  readonly type?: string;
  readonly key?: string;
  /** Inclusive lower bound on `at`, in milliseconds. */
  readonly since?: number | bigint;
  /** Exclusive upper bound on `at`, in milliseconds. */
  readonly until?: number | bigint;
  /** Maximum records to return, ordered most recent first (`at DESC, cid DESC`). */
  readonly limit?: number;
  /** Opaque pagination cursor (`<at>.<cid>`) continuing strictly after an earlier record. */
  readonly from?: string;
  /** Records replaced or removed too, not only what each path refers to now. */
  readonly all?: boolean;
}

/** Encodes a pagination cursor (`<at>.<cid>`) in `specs/query.md` answer order. */
export function recordCursor(at: number | bigint, cid: Cid | string): string {
  return `${at}.${typeof cid === "string" ? cid : cid.toString()}`;
}

/** Parses a `<at>.<cid>` cursor, or returns `undefined` when malformed. */
export function parseRecordCursor(from: string): { readonly at: bigint; readonly cid: Cid } | undefined {
  const dot = from.indexOf(".");
  if (dot <= 0) return undefined;
  const atText = from.slice(0, dot);
  if (!/^-?(?:0|[1-9][0-9]*)$/.test(atText)) return undefined;
  try {
    const at = BigInt(atText);
    if (at > 2n ** 63n - 1n || at < -(2n ** 63n)) return undefined;
    return { at, cid: Cid.parse(from.slice(dot + 1)) };
  } catch {
    return undefined;
  }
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
