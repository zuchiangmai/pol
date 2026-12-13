import type { Cid } from "@pol/zu";

export interface Plan {
  add: string[];
  drop: string[];
}

export function reconcile(bridged: ReadonlyMap<string, Cid>, listed: Readonly<Record<string, Cid>>): Plan {
  const add: string[] = [];
  const drop: string[] = [];
  for (const name of bridged.keys()) if (!Object.hasOwn(listed, name)) drop.push(name);
  for (const name of Object.keys(listed)) if (!bridged.has(name)) add.push(name);
  return { add, drop };
}
