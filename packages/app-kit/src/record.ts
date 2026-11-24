// A record type as an app uses it: its name, its schema, and reading and
// writing through ctx.store. What comes back is what was signed, typed by the
// schema; a record whose body does not fit is left out.

import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { isValueMap } from "@pol/zu";
import type { AppServices } from "./context.ts";
import { isReadingBody } from "./kinds/v02.ts";
import { malformed } from "./refusal.ts";
import type { Schema } from "./schema.ts";

/** One record, read and checked. */
export interface Item<T> {
  /** The record's CID as text: one version of what is at its path. */
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly to: string | undefined;
  readonly body: T;
  /** True for a record written on this device that the city's host has not kept yet (see `ui.unsent`). */
  readonly pending: boolean;
  /**
   * True for what the city keeps from V0.2 in its author's place (a reading, kinds/v02.ts; zumind 0165):
   * `by` is the author's stand-in `did:v02:<id>`, and nobody acts on it until the author signs it again.
   */
  readonly archived?: true;
  /** For an archived event: whether V0.2 showed it on the city's public calendar at the cut-over. */
  readonly listed?: boolean;
}

export interface RecordType<T> {
  readonly type: string;
  /** Whether a body has this type's shape. */
  fits(body: unknown): body is T;
  /** The record as an item; undefined when it is of another type or its body does not fit. */
  parse(held: HeldRecord): Item<T> | undefined;
  /**
   * What each path refers to now, newest first. Of a query `to` a city, the city's readings of V0.2 records are left
   * out: they are their authors', and readV02's `with` puts them in their authors' place (kinds/v02.ts).
   */
  list(store: AppServices["store"], query?: Omit<RecordQuery, "type">): Promise<Item<T>[]>;
  /**
   * Writes the record at `key`; writing there again replaces it. With no
   * network the record is kept on the device and reaches the city later;
   * `confirmed` is for a record that only counts once the city's host has
   * kept it (a name the first to ask gets): then the write waits for the host
   * and fails when it cannot be reached.
   */
  put(
    store: AppServices["store"],
    input: { readonly key: string; readonly body: T; readonly to?: string; readonly at?: number; readonly confirmed?: boolean },
  ): Promise<void>;
  /** Removes the person's own record at `key`. */
  remove(store: AppServices["store"], input: { readonly key: string; readonly to?: string }): Promise<void>;
}

export function record<T>(type: string, schema: Schema<T>): RecordType<T> {
  const parse = (held: HeldRecord): Item<T> | undefined => {
    const { header, body } = held;
    if (header.type !== type || !schema.is(body)) return undefined;
    return {
      cid: held.cid.toString(),
      by: header.by,
      key: header.key,
      at: Number(header.at),
      to: header.to,
      body,
      pending: held.pending === true,
    };
  };
  return {
    type,
    fits: (body): body is T => schema.is(body),
    parse,
    async list(store, query = {}) {
      const held = await store.query({ ...query, type });
      const city = query.to;
      return held
        .map(parse)
        .filter((item): item is Item<T> => item !== undefined && !(city !== undefined && item.by === city && isReadingBody(item.body)))
        .sort((a, b) => b.at - a.at);
    },
    async put(store, input) {
      if (!schema.is(input.body) || !isValueMap(input.body)) throw malformed(`not a ${type} body`);
      await store.write({
        type,
        key: input.key,
        body: input.body,
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(input.at === undefined ? {} : { at: input.at }),
        ...(input.confirmed === undefined ? {} : { confirmed: input.confirmed }),
      });
    },
    async remove(store, input) {
      await store.remove({ type, key: input.key, ...(input.to === undefined ? {} : { to: input.to }) });
    },
  };
}

/** A key for a new record: the time, then a few characters the caller's clock cannot repeat within a millisecond. */
export function newKey(now: number, salt: string): string {
  let h = 0;
  for (const ch of salt) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `${now.toString(36)}-${h.toString(36).slice(0, 4)}`;
}
