import { useEffect, useMemo, useState } from "react";
import type { CommandPaletteFace, SwitchApp } from "../model.ts";
import { canSearch, type Match, type SearchApp, searchApp } from "./search.ts";

interface Batch {
  readonly app: SearchApp;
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
    let stopped = false;
    const pending = new Set(request.targets);
    const timer = setTimeout(() => {
      const bus = searchBus();
      for (const app of request.targets) {
        const finish = (matches: Match[] | undefined): void => {
          if (stopped || !pending.delete(app)) return;
          setResponse((previous) => ({
            request,
            batches: [...(previous?.request === request ? previous.batches : []), { app, matches }],
          }));
        };
        if (bus) void searchApp(bus, app, request.query, request.me, request.limit).then(finish, () => finish(undefined));
        else finish(undefined);
      }
    }, 160);
    const deadline = setTimeout(() => {
      if (!pending.size) return;
      const missing = [...pending].map((app) => ({ app, matches: undefined }));
      pending.clear();
      setResponse((previous) => ({ request, batches: [...(previous?.request === request ? previous.batches : []), ...missing] }));
    }, 6000);
    return () => {
      stopped = true;
      clearTimeout(deadline);
      clearTimeout(timer);
    };
  }, [request, searchBus]);
  const batches = response?.request === request ? response.batches : [];
  return {
    sources,
    scope,
    batches,
    pending: batches.length < request.targets.length,
    failed: batches.filter((batch) => batch.matches === undefined).map(({ app }) => app.title),
  };
}
