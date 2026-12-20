import type { InteractionField } from "@pol/app-kit";
import { placeUnavailable } from "@pol/ui-kit/generative";
import { useEffect, useEffectEvent, useState } from "react";
import type { CardBridge, PlaceSource, VenueList, VenueQuery } from "../interaction-loop.ts";

interface Request {
  key: string;
  source: PlaceSource;
  filter: VenueQuery;
  selectedId?: string;
  name: string;
}
interface Result {
  key: string;
  items: VenueList;
  failed?: boolean;
}

function normalize(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

export function venueRequest(
  job: string,
  act: { app: string; command: string },
  field: string,
  rule: InteractionField,
  args: Record<string, unknown>,
  name?: string,
  id?: string,
) {
  const source = { job, app: act.app, command: act.command, field };
  const counts = [rule.countField, rule.expectedField].map((key) => key && args[key]).filter((n): n is number => typeof n === "number");
  const count = counts.length ? Math.max(...counts) : undefined;
  const filter: VenueQuery = {
    ...(typeof args.start === "number" ? { start: args.start } : {}),
    ...(typeof args.end === "number" ? { end: args.end } : {}),
    ...(typeof count === "number" ? { count } : {}),
  };
  const ref = rule.localOnly ? (id ?? args[field]) : rule.binding && args[rule.binding];
  const label = rule.localOnly ? name : args[field];
  return {
    key: JSON.stringify([source, filter, ref, label]),
    source,
    filter,
    name: typeof label === "string" ? label : "",
    ...(typeof ref === "string" && ref.trim() ? { selectedId: ref.trim() } : {}),
  };
}

export function useVenueOptions(cards: CardBridge | undefined, requests: readonly Request[]) {
  const [results, setResults] = useState<readonly Result[]>([]);
  const [revision, refresh] = useState(0);
  const [open, setOpen] = useState(false);
  const signature = JSON.stringify([requests.map((v) => v.key), revision]);
  const [completed, setCompleted] = useState("");
  const read = useEffectEvent(async () => {
    const reader = cards?.venues;
    if (!reader) return [];
    return Promise.all(
      requests.map(async (req) => {
        try {
          return { key: req.key, items: await reader(req.source, req.filter) };
        } catch {
          return { key: req.key, items: [], failed: true };
        }
      }),
    );
  });
  const enabled = !!cards?.venues && requests.length > 0;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const timer = setTimeout(() => {
      void read().then((next) => {
        if (!live) return;
        setResults(next);
        setCompleted(signature);
      });
    }, 80);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, signature]);
  const retry = () => {
    setResults([]);
    refresh((n) => n + 1);
  };
  return {
    open,
    retry,
    close() {
      setOpen(false);
      retry();
    },
    options(req: Request) {
      const result = results.find((r) => r.key === req.key);
      const items = result?.items ?? [];
      const matching = items.filter((i) => normalize(i.name) === normalize(req.name));
      const selected = req.selectedId ? items.find((i) => i.id === req.selectedId) : matching.length === 1 ? matching[0] : undefined;
      const loading = enabled && completed !== signature;
      const missing = !!(req.selectedId && !selected) || (!req.selectedId && matching.length > 1);
      const invalid = loading || !!result?.failed || missing || !!(selected && placeUnavailable(selected));
      return {
        selected,
        invalid,
        missing,
        props: {
          options: items,
          selectedId: req.selectedId,
          loading,
          failed: result?.failed,
          retry,
          onOpenChange(next: boolean) {
            setOpen(next);
            if (next) retry();
          },
        },
      };
    },
  };
}
