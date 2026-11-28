import { compareCid, retractRecordsAtPath, type Unit } from "@pol/contract/projection";
import type { Cid, Header, ValueMap } from "@pol/zu";
import type { LogRecord } from "./model.ts";

export interface LogFoldEntry {
  readonly id: string;
  readonly record: LogRecord;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

export type LogFoldState = ReadonlyMap<string, LogFoldEntry>;

const EMPTY_STATE: LogFoldState = new Map();

function buildRecord(id: string, header: Header, pending: boolean): LogRecord {
  return {
    id,
    type: header.type,
    key: header.key,
    by: header.by,
    to: header.to,
    at: Number(header.at),
    prev: header.prev.map((c: Cid) => c.toString()),
    removal: header.body === null,
    pending,
    refused: undefined,
  };
}

/** Pure order-invariant fold unit over all local records held on this device. */
export function logRecordsUnit(settleMs: number): Unit<LogFoldState, readonly LogFoldEntry[]> {
  return {
    key: "app-log.book",
    reads: [{ all: true }],
    version: 1,
    localOnly: true,
    settleMs,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record) {
      const id = record.cid.toString();
      const pending = record.pending === true;
      const prev = state.get(id);
      if (prev !== undefined && prev.record.pending === pending && (prev.body !== undefined) === (record.body !== undefined)) {
        return state;
      }
      const next = new Map(state);
      next.set(id, {
        id,
        record: prev !== undefined && prev.record.pending === pending ? prev.record : buildRecord(id, record.header, pending),
        header: record.header,
        body: record.body,
      });
      return next;
    },
    retract: retractRecordsAtPath,
    view(state) {
      return [...state.values()].sort((a, b) => a.record.at - b.record.at || compareCid(a.id, b.id));
    },
  };
}
