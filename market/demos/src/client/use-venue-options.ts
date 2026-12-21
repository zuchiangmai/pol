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
  binding?: string;
  allowId: boolean;
}
interface Result {
  key: string;
  items: VenueList;
  failed?: boolean;
}

function normalize(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

export function resolveVenue(req: Request, items: VenueList) {
  const name = normalize(req.name);
  const matches = !req.selectedId && name ? items.filter((item) => normalize(item.name) === name) : [];
  const id = req.selectedId ?? (req.allowId ? req.name : undefined);
  const exact = id ? items.filter((item) => item.id === id) : [];
  const selected = exact.length === 1 && !matches.some((item) => item.id !== id) ? exact[0] : undefined;
  const choices = new Set(!selected && req.binding && !req.selectedId ? [...matches, ...exact] : []);
  return {
    selected,
    suggest: choices.size > 0,
    missing: !selected && (!!req.selectedId || choices.size > 0),
    options: choices.size ? [...choices, ...items.filter((item) => !choices.has(item))] : items,
  };
}

export function venueRequest(
  job: string,
  act: { app: string; command: string },
  field: string,
  rule: InteractionField,
  args: Record<string, unknown>,
  name?: string,
  id?: string,
  custom = false,
): Request {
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
  const binding = rule.localOnly ? undefined : rule.binding;
  const allowId = !!binding && !custom;
  return {
    key: JSON.stringify([source, filter, ref, label, allowId]),
    source,
    filter,
    ...(binding ? { binding } : {}),
    allowId,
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
      const { selected, missing, suggest, options } = resolveVenue(req, items);
      const loading = enabled && completed !== signature;
      const failed = !!result?.failed || (!enabled && !!req.binding);
      const invalid = loading || failed || missing || !!(selected && placeUnavailable(selected));
      return {
        selected,
        invalid,
        missing,
        props: {
          options,
          selectedId: selected?.id ?? req.selectedId,
          suggest,
          loading,
          failed,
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
