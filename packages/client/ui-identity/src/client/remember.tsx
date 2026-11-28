import type { Person } from "../model.ts";

/**
 * The username the key is filed under: the person's handle in this city (or their name), then their DID —
 * 「logan.zuchiangmai.com · did:zu:…」. Read at a glance; and the DID in it still finds them after a new name
 * (recover.ts accountOf), as V0.2 filed 「名字 · 账号」 (lib/pm.js entryUser). The DID alone when they have neither yet.
 */
export function username(person: Pick<Person, "did" | "name" | "handle">): string {
  const shown = person.handle ?? person.name;
  return shown ? `${shown} · ${person.did}` : person.did;
}
