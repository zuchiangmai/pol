// The apps a person had on their V0.2 desktop, from their own install and
// uninstall records (os/install, os/uninstall: private records V0.2 kept in
// the browser), read as V0.2's src/system/apps-core.js `signed` reads them: in
// time order an install puts the app there and an uninstall takes it off; an
// id V0.2 renamed counts for the new id (the manifests' `was`); what another
// shell signed with the same key (person-os) is not this desktop's.
//
// V0.2's default apps that the person never installed or removed themselves
// are not here: V0.2 signed nothing for them, and the city's default installs
// bring them (host.ts pass 5b).

import { byTime, collect, type Line } from "./corpus.ts";

/** V0.2 ids that were renamed: the old id, and the id it is now. */
const WAS: Readonly<Record<string, string>> = { polis: "embassy", door: "garden", agora: "kiln" };

export interface OldApps {
  /** Installed by the person and not removed since, by V0.2 app id. */
  readonly kept: readonly string[];
  /** Removed by the person and not installed again since. */
  readonly removed: readonly string[];
}

/** Reads the person's installs out of their own V0.2 records; lines that do not verify count for nothing. */
export function oldApps(lines: Iterable<Line>, oldId: string): OldApps {
  const state = new Map<string, boolean>();
  const own = [...collect(lines).records.values()].filter((r) => r.author === oldId).sort(byTime);
  for (const r of own) {
    const { type, body } = r.rec.e;
    if (type !== "os/install" && type !== "os/uninstall") continue;
    const b = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    if (b.shell !== undefined && b.shell !== "sibian-os") continue;
    if (typeof b.app !== "string" || b.app === "") continue;
    state.set(WAS[b.app] ?? b.app, type === "os/install");
  }
  const ids = [...state.keys()].sort();
  return { kept: ids.filter((id) => state.get(id) === true), removed: ids.filter((id) => state.get(id) === false) };
}
