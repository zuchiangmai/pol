export interface Running {
  readonly did?: unknown;
  readonly name?: unknown;
  readonly about?: unknown;
  readonly site?: unknown;
}

/** A city to start as: its DID is known. */
export type Named = Running & { readonly did: string };

const named = (x: Running | undefined): x is Named => typeof x?.did === "string" && x.did !== "";

export function startCity(asked: Running | undefined, lastSeen: Running | undefined, built: string | undefined): Named | undefined {
  if (named(asked)) return asked;
  if (named(lastSeen)) return lastSeen;
  if (built !== undefined && built !== "") return { did: built };
  return undefined;
}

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
