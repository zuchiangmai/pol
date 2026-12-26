import { createContext, useContext } from "react";
import { type Stamped, type Visits, visitDay } from "../../board/check-ins.tsx";
import type { Kind } from "../device-names.ts";
import { startOf } from "../forcedecks/fd-model.ts";
import type { Results } from "./outcome.ts";

interface StampBook {
  results: Results;
  stamped: Stamped | null;
  reviews: number;
  keep(kind: Kind, at: number): void;
}

const Book = createContext<StampBook>({
  results: { scans: null, fd: null, rides: null, dynamo: null },
  stamped: null,
  reviews: 0,
  keep: () => {},
});

export const StampBookProvider = Book.Provider;
export const useStampBook = (): StampBook => useContext(Book);

export const visitsOf = (r: Results): Visits => ({
  seca: (r.scans ?? []).map((s) => s.start_ms),
  dynamo: (r.dynamo ?? []).filter((x) => x.mode !== null).map((x) => x.start_ms),
  fd: (r.fd ?? []).map(startOf),
  bike: (r.rides ?? []).map((x) => x.start_ms),
});

export function entryOf(book: Pick<StampBook, "results" | "stamped">, kind: Kind, at: number, now: number) {
  const day = visitDay(at, now);
  const days = new Set(
    visitsOf(book.results)
      [kind].map((ms) => visitDay(ms, now))
      .filter((d) => d <= day),
  );
  const last = book.stamped?.[kind];
  return { day, nth: days.add(day).size, done: last !== undefined && visitDay(last, now) >= day };
}
