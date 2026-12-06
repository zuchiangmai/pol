import type { Person } from "../model.ts";

export function username(person: Pick<Person, "did" | "name" | "handle">): string {
  const shown = person.handle ?? person.name;
  return shown ? `${shown} · ${person.did}` : person.did;
}
