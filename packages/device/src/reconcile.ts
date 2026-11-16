// Which services the device should bridge after it reads a host's zu-svc list.

import type { Cid } from "@pol/zu";

export interface Plan {
  /** Services to bridge now: each becomes `svc.<name>` on the device. */
  add: string[];
  /** Bridged services to take down: plugins that inject them stop. */
  drop: string[];
}

/**
 * Compares what the device has bridged with what the host lists now.
 * `bridged` and `listed` map a service name to the CID of the description it follows.
 */
export function reconcile(bridged: ReadonlyMap<string, Cid>, listed: Readonly<Record<string, Cid>>): Plan {
  const add: string[] = [];
  const drop: string[] = [];
  for (const name of bridged.keys()) if (!(name in listed)) drop.push(name);
  // A service the host still lists under another description (a new CID) is
  // left as it is: under one name a description only changes in ways that keep
  // older callers working (svc.md "Changing a Description"), so the plugins
  // using it keep running, and see the new description when the bridge is made
  // again. The owner chose this over restarting the bridge (2026-11-16).
  for (const name of Object.keys(listed)) if (!bridged.has(name)) add.push(name);
  return { add, drop };
}
