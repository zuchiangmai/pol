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
  for (const name of Object.keys(listed)) if (!bridged.has(name)) add.push(name);
  return { add, drop };
}
