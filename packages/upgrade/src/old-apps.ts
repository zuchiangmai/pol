import { byTime, collect, type Line } from "./corpus.ts";

const WAS: Readonly<Record<string, string>> = { polis: "embassy", door: "garden", agora: "kiln" };

const ADOPT: Readonly<Record<string, readonly string[]>> = {
  bulletin: ["notice/post", "notice/off"],
  friends: ["link/know", "link/forget", "name/pet"],
  garden: ["site/tree"],
  hack: ["hack/setup", "hack/project", "hack/edit", "hack/join", "hack/score", "hack/rank"],
  sola: ["sola/bind", "sola/follow", "sola/pick"],
  tape: ["tape/take"],
};

export interface OldApps {
  /** Installed by the person and not removed since, by V0.2 app id. */
  readonly kept: readonly string[];
  /** Removed by the person and not installed again since. */
  readonly removed: readonly string[];
}

/** Reads the person's installs out of their own V0.2 records; lines that do not verify count for nothing. */
export function oldApps(lines: Iterable<Line>, oldId: string): OldApps {
  const state = new Map<string, boolean>();
  const types = new Set<string>();
  const own = [...collect(lines).records.values()].filter((r) => r.author === oldId).sort(byTime);
  for (const r of own) {
    const { type, body } = r.rec.e;
    const b = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    if (b.shell !== undefined && b.shell !== "sibian-os") continue;
    types.add(type);
    if (type !== "os/install" && type !== "os/uninstall") continue;
    if (typeof b.app !== "string" || b.app === "") continue;
    state.set(WAS[b.app] ?? b.app, type === "os/install");
  }
  for (const [app, adopted] of Object.entries(ADOPT)) {
    if (!state.has(app) && adopted.some((type) => types.has(type))) state.set(app, true);
  }
  const ids = [...state.keys()].sort();
  return { kept: ids.filter((id) => state.get(id) === true), removed: ids.filter((id) => state.get(id) === false) };
}
