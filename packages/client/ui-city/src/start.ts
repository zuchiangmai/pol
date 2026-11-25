// Which city the device's page starts as (apps/web main.ts). The host's own word (pol-city) comes first; with no answer in time, the
// city this device saw last on this origin; before the first time, the city the build names (VITE_CITY).
//
// A page with none of the three does not start: a city it was not told is a city that may not exist, and what the
// page signs is signed to it (the upgrade's v02/from among them) and never reaches the city. That happened on
// 2026-11-21 to a resident opening /upgrade while the host restarted for V0.2's import: the page took the
// development default and their link went to no city. Such a page asks the host again until it answers.

export interface Running {
  readonly did?: unknown;
  readonly name?: unknown;
  readonly about?: unknown;
}

/** A city to start as: its DID is known. */
export type Named = Running & { readonly did: string };

const named = (x: Running | undefined): x is Named => typeof x?.did === "string" && x.did !== "";

/** The city to start as, or undefined: nothing says which city this is, and the host must be asked again. */
export function startCity(asked: Running | undefined, lastSeen: Running | undefined, built: string | undefined): Named | undefined {
  if (named(asked)) return asked;
  if (named(lastSeen)) return lastSeen;
  if (built !== undefined && built !== "") return { did: built };
  return undefined;
}

/**
 * Asks with `ask` until `startCity` has a city, waiting between asks (1 s, doubling to 8 s). Returns the host's own
 * answer when it gave one (for the page to keep as the city seen last), and the city to start as.
 */
export async function untilCity(
  ask: () => Promise<Running | undefined>,
  lastSeen: Running | undefined,
  built: string | undefined,
  sleep: (ms: number) => Promise<void>,
): Promise<{ asked: Running | undefined; running: Named }> {
  let asked = await ask();
  let running = startCity(asked, lastSeen, built);
  for (let wait = 1000; running === undefined; wait = Math.min(wait * 2, 8000)) {
    await sleep(wait);
    asked = await ask();
    running = startCity(asked, lastSeen, built);
  }
  return { asked, running };
}

/**
 * Resolves the city to boot with: local-first when `lastSeen` or `built` (`VITE_CITY`) already names a city (returning
 * immediately in 0 ms while `ask` refreshes `pol-city` in the background), and waiting on `untilCity` only when
 * nothing on this device or in the build names a city yet.
 */
export async function bootCity(
  ask: () => Promise<Running | undefined>,
  lastSeen: Running | undefined,
  built: string | undefined,
  sleep: (ms: number) => Promise<void>,
  onAsked?: (asked: Named, started: Named) => void,
): Promise<{ asked: Running | undefined; running: Named }> {
  const immediate = startCity(undefined, lastSeen, built);
  if (immediate !== undefined) {
    void ask()
      .then((asked) => {
        if (named(asked)) onAsked?.(asked, immediate);
      })
      .catch(() => undefined);
    return { asked: undefined, running: immediate };
  }
  const res = await untilCity(ask, lastSeen, built, sleep);
  if (named(res.asked)) onAsked?.(res.asked, res.running);
  return res;
}
