// Projection units and helpers handed to workshop apps from @pol/contract.

import type { ProjectionSource } from "@pol/contract/projection";

export type { CityView } from "@pol/contract/city";
export * from "@pol/contract/projection";
export type { HeldRecord, RecordQuery } from "@pol/contract/records";

/**
 * Resolves with `source.getSnapshot()` once its initial local device fold finishes
 * (`status.ready === true`), without waiting on host network sync (`initialSync`).
 */
export async function localReady<V>(source: ProjectionSource<V>): Promise<V> {
  const now = source.status.getSnapshot();
  if (!now.ready) {
    await new Promise<void>((resolve, reject) => {
      const off = source.status.subscribe(() => {
        const st = source.status.getSnapshot();
        if (!st.ready) return;
        off();
        if (st.error !== undefined) reject(new Error(st.error));
        else resolve();
      });
    });
    return source.getSnapshot();
  }
  if (now.error !== undefined) throw new Error(now.error);
  // Flush queued local-query microtasks after a write without using timers (SES-safe) or waiting on host sync.
  for (let i = 0; i < 4; i++) await Promise.resolve();
  const after = source.status.getSnapshot();
  if (after.error !== undefined) throw new Error(after.error);
  return source.getSnapshot();
}
