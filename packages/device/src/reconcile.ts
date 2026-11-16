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
  for (const [name, spec] of Object.entries(listed)) {
    const was = bridged.get(name);
    if (was === undefined) add.push(name);
    else if (!was.equals(spec)) {
      // TODO(human): the host still lists this service, but now follows another
      // description (a new CID under the same name). Decide what the device does:
      // put `name` in drop and add to restart the bridge, or leave it as it is.
    }
  }
  return { add, drop };
}
