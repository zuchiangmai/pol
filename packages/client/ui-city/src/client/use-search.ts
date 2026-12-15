import { useEffect, useMemo, useState } from "react";
import type { CommandPaletteFace, SwitchApp } from "../model.ts";
import { canSearch, type Match, type SearchApp, searchApp } from "./search.ts";

interface Batch {
  readonly app: SearchApp;
  readonly pending: boolean;
  readonly syncing: boolean;
  readonly matches: readonly Match[] | undefined;
}

interface Scope {
  readonly apps: readonly SwitchApp[];
  readonly did: string;
  readonly me: string | undefined;
  readonly resident: boolean;
  readonly roles: readonly string[];
  readonly loaded: boolean;
}

export function canSee(audience: readonly string[], { loaded, resident, roles }: Pick<Scope, "loaded" | "resident" | "roles">): boolean {
  return audience.length === 0 || (loaded && audience.some((kind) => (kind === "resident" && resident) || roles.includes(kind)));
}

export function useCitySearch(
  searchBus: CommandPaletteFace["searchBus"],
  query: string,
  filter: string,
  { apps, did, me, resident, loaded, roles }: Scope,
  watch?: CommandPaletteFace["watchSearch"],
) {
  const sources = useMemo(() => {
    if (!did || !loaded) return [];
    return apps.filter((app): app is SearchApp => canSee(app.for, { resident, loaded, roles }) && canSearch(app, me));
  }, [apps, did, me, loaded, resident, roles]);
  const scope = filter === "apps" || sources.some((app) => app.name === filter) ? filter : "";
  const request = useMemo(
    () => ({
      query,
      me,
      targets: query ? sources.filter((a) => !scope || a.name === scope) : [],
      limit: scope ? 50 : 5,
    }),
    [sources, me, query, scope],
  );
  const [response, setResponse] = useState<{ request: typeof request; batches: readonly Batch[] }>();

  useEffect(() => {
    setResponse(undefined);
    if (!request.targets.length) return;
    const results = new Map<SearchApp, Batch>();
    const subscriptions = request.targets.map((app) => {
      let stopped = false;
      let running = false;
      let dirty = false;
      let syncing = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let matches: Match[] | undefined;
      let round = 0;
      const publish = () => {
        results.set(app, { app, matches, pending: running || timer !== undefined, syncing });
        setResponse({ request, batches: [...results.values()] });
      };
      const start = () => {
        timer = undefined;
        running = true;
        dirty = false;
        const id = ++round;
        const finish = (next: Match[] | undefined) => {
          if (stopped || !running || id !== round) return;
          clearTimeout(deadline);
          running = false;
          matches = next;
          if (dirty) schedule();
          publish();
        };
        deadline = setTimeout(() => finish(undefined), 6000);
        const bus = searchBus();
        if (bus) void searchApp(bus, app, request.query, request.me, request.limit).then(finish, () => finish(undefined));
        else finish(undefined);
      };
      function schedule() {
        if (running) dirty = true;
        else timer ??= setTimeout(start, 160);
      }
      schedule();
      const off = watch?.(app.name, (changed, busy) => {
        if (stopped) return;
        if (changed) schedule();
        syncing = busy;
        publish();
      });
      return () => {
        stopped = true;
        clearTimeout(timer);
        clearTimeout(deadline);
        off?.();
      };
    });
    return () => {
      for (const off of subscriptions) off();
    };
  }, [request, searchBus, watch]);
  const batches = response?.request === request ? response.batches : [];
  return {
    sources,
    scope,
    batches,
    pending: batches.length < request.targets.length || batches.some((b) => b.pending),
    syncing: batches.some((b) => b.syncing),
    failed: batches.filter((batch) => !batch.pending && batch.matches === undefined).map(({ app }) => app.title),
  };
}
