// pub's core (zumind 0149): the cache of a city's public data organized into
// facts. It folds a city's public records in the order their `seq` gives,
// keeps the city's offices as it goes (governance.ts), and hands each record
// to the methods that read its class (app-kit's pub/: one shared copy of each
// method, pure). The facts are not signed and not written to any log; anyone
// with the same records works out the same facts, so they can be worked out
// again from the records at any time.
//
// The city's log that numbered the records (`seq`) and pol-log that handed it
// out were dropped by zumind 0158. What orders the fold instead is open in
// that decision; until it is settled the fold is left as it is, and nothing
// feeds it yet.
//
// Records this device wrote that the city has not numbered yet are pending:
// they are applied after every numbered record, to a copy, so that the
// numbered fold stays as the city's order makes it. When the city numbers one,
// it comes in again through push at its place.
//
// What the fold does not see again: a body that comes after its record was
// folded. The caller folds the records again for that, as it does when a
// method's version changes.

import { type CityAt, classOf, type LogRecord, type Method } from "@pol/app-kit/pub";
import { type Header, recordCid, type ValueMap } from "@pol/zu";
import { Governance } from "./governance.ts";

export type { CityAt, LogRecord, Method } from "@pol/app-kit/pub";

// A method's state is its own; each is read back through its own Method<S>.
type AnyMethod = Method<any>;

export class Pub {
  /** The city's DID. */
  readonly city: string;
  readonly methods: readonly AnyMethod[];
  private readonly states = new Map<AnyMethod, unknown>();
  private readonly governance: Governance;
  private last = 0;
  private readonly pending: LogRecord[] = [];
  /** The states with the pending records applied, while nothing changed since. */
  private view: Map<AnyMethod, unknown> | undefined;

  constructor(city: string, methods: readonly AnyMethod[]) {
    const names = new Set<string>();
    for (const m of methods) {
      if (names.has(m.name)) throw new Error(`two methods are called ${m.name}`);
      names.add(m.name);
      this.states.set(m, m.init());
    }
    this.city = city;
    this.methods = methods;
    this.governance = new Governance(city);
  }

  /** The highest number folded; 0 before any. */
  get head(): number {
    return this.last;
  }

  /** The city's offices after the numbered records folded so far. */
  get now(): CityAt {
    return this.governance.at;
  }

  /**
   * Folds the next record of the city's log. A number at or below the head was
   * folded already and is left alone; numbers may skip (a device keeps only some classes).
   */
  push(rec: LogRecord): void {
    if (rec.seq === undefined) throw new Error(`record ${rec.cid} has no number: pend it`);
    if (rec.seq <= this.last) return;
    this.last = rec.seq;
    const waiting = this.pending.findIndex((p) => p.cid === rec.cid);
    if (waiting >= 0) this.pending.splice(waiting, 1);
    this.view = undefined;
    const cls = classOf(rec.type);
    // A record is judged by the city the records before it made; then it takes its own part in the city.
    for (const m of this.methods) if (m.classes.includes(cls)) m.step(this.states.get(m), rec, this.governance.at);
    this.governance.push(rec);
  }

  /**
   * Takes a record this device wrote that the city has not numbered yet: it is
   * applied after the numbered ones, judged by the city as they leave it. A
   * pending city/role record changes no office: the city's chain is the city's to order.
   */
  pend(rec: LogRecord): void {
    if (rec.seq !== undefined) throw new Error(`record ${rec.cid} has a number: push it`);
    if (this.pending.some((p) => p.cid === rec.cid)) return;
    this.pending.push(rec);
    this.view = undefined;
  }

  /** The records waiting for a number, in the order they were pended. */
  get unnumbered(): readonly LogRecord[] {
    return this.pending;
  }

  /** A method's state, pending records applied; read it with the method's read functions, do not change it. */
  facts<S>(method: Method<S>): S {
    if (!this.states.has(method)) throw new Error(`method ${method.name} is not run here`);
    if (this.pending.length === 0) return this.states.get(method) as S;
    if (!this.view) {
      const view = new Map<AnyMethod, unknown>();
      for (const m of this.methods) {
        const state = m.clone(this.states.get(m));
        for (const rec of this.pending) if (m.classes.includes(classOf(rec.type))) m.step(state, rec, this.governance.at);
        view.set(m, state);
      }
      this.view = view;
    }
    return this.view.get(method) as S;
  }
}

/** Folds a city's log from the start: the records in the city's order, then the pending ones. */
export function fold(city: string, methods: readonly AnyMethod[], records: Iterable<LogRecord>, pending: Iterable<LogRecord> = []): Pub {
  const pub = new Pub(city, methods);
  const numbered = [...records].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  for (const rec of numbered) pub.push(rec);
  for (const rec of pending) pub.pend(rec);
  return pub;
}

/**
 * A record as the fold reads it, from its header (as the device's store
 * gives it). `seq` is absent for a record the city has not numbered;
 * `body` is undefined when it is not held.
 */
export function logRecord(input: {
  readonly header: Header;
  readonly body?: ValueMap | undefined;
  readonly seq?: number;
  readonly got?: number;
  /** The record's CID, when the caller has it; worked out from the header otherwise. */
  readonly cid?: string;
}): LogRecord {
  const { header } = input;
  return {
    ...(input.seq === undefined ? {} : { seq: input.seq }),
    cid: input.cid ?? recordCid(header).toString(),
    by: header.by,
    to: header.to,
    type: header.type,
    key: header.key,
    at: Number(header.at),
    ...(input.got === undefined ? {} : { got: input.got }),
    prev: header.prev.map(String),
    body: header.body === null ? null : input.body,
  };
}
