import { useEffect, useRef } from "react";
import type { DbClient } from "./db/client.ts";

export function useOnce(db: Pick<DbClient, "revision">): (key: string) => (() => void) | null {
  const last = useRef<string | null>(null);
  const read = useRef((key: string) => {
    const at = `${db.revision()} ${key}`;
    return at === last.current
      ? null
      : () => {
          last.current = at;
        };
  });
  return read.current;
}

export function useLeave(fn: () => void): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => () => latest.current(), []);
}
