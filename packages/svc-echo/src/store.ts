// Host-side state store for `@pol/svc-echo`: keeps per-city quota settings,
// monthly call counters, and recent discovery job summaries in `<root>/echo/<city>.json`
// (mode 0600, host-readable only), written whole and at once with the one before kept
// as a backup (svc-kit StateFile). A file that cannot be read is moved aside and its
// backup read; with no good backup the service answers `busy` rather than starting
// over with nothing used this month. API keys stay in `@pol/svc-kit`'s `cityKeys` store.

import { join } from "node:path";
import type { EchoProviderId } from "@pol/contract/svc/echo";
import { StateFile } from "@pol/svc-kit";
import type { NormalizedCandidate } from "./normalize.ts";

export interface EchoHostSettings {
  readonly perEvent: number;
  readonly perMonth: number;
}

export interface EchoJobChannelState {
  readonly id: string;
  readonly status: "queued" | "running" | "done" | "skipped" | "failed";
  readonly found: number;
  readonly why?: string;
}

export interface EchoJobRecord {
  readonly event: string;
  readonly state: "running" | "judging" | "done" | "stopped" | "failed";
  readonly at: number;
  readonly finishedAt?: number;
  readonly calls: number;
  readonly maxCalls: number;
  readonly found: number;
  readonly kept: number;
  readonly unsure: number;
  readonly excluded: number;
  readonly error?: string;
  readonly channels: readonly EchoJobChannelState[];
  readonly items: readonly NormalizedCandidate[];
}

export interface EchoCityStateData {
  readonly settings: EchoHostSettings;
  readonly usage: Readonly<Record<string, number>>;
  readonly invalidProviders: Readonly<Record<string, boolean>>;
  readonly jobs: Readonly<Record<string, EchoJobRecord>>;
}

export interface EchoStateStore {
  read(): EchoCityStateData;
  writeSettings(settings: EchoHostSettings): EchoHostSettings;
  addUsage(month: string, calls: number): number;
  usageOf(month: string): number;
  markProviderInvalid(provider: EchoProviderId, invalid: boolean): void;
  isProviderInvalid(provider: EchoProviderId): boolean;
  putJob(job: EchoJobRecord): void;
  getJob(event: string): EchoJobRecord | undefined;
}

const DEFAULT_SETTINGS: EchoHostSettings = { perEvent: 40, perMonth: 400 };

function safeCityFile(city: string): string {
  return `${city.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function fileEchoStateStore(
  root: string,
  city: string,
  defaults = DEFAULT_SETTINGS,
  warn?: (message: string) => void,
): EchoStateStore {
  const readState = (v: unknown): EchoCityStateData | undefined => {
    if (!isObject(v)) return undefined;
    const parsed = v as Partial<EchoCityStateData>;
    return {
      settings: {
        perEvent:
          typeof parsed.settings?.perEvent === "number" && parsed.settings.perEvent >= 1
            ? Math.min(500, Math.round(parsed.settings.perEvent))
            : defaults.perEvent,
        perMonth:
          typeof parsed.settings?.perMonth === "number" && parsed.settings.perMonth >= 1
            ? Math.min(50_000, Math.round(parsed.settings.perMonth))
            : defaults.perMonth,
      },
      usage: parsed.usage && typeof parsed.usage === "object" ? parsed.usage : {},
      invalidProviders: parsed.invalidProviders && typeof parsed.invalidProviders === "object" ? parsed.invalidProviders : {},
      jobs: parsed.jobs && typeof parsed.jobs === "object" ? parsed.jobs : {},
    };
  };
  const file = new StateFile<EchoCityStateData>(join(root, "echo", safeCityFile(city)), {
    read: readState,
    empty: () => ({ settings: defaults, usage: {}, invalidProviders: {}, jobs: {} }),
    ...(warn ? { warn } : {}),
  });
  const load = (): EchoCityStateData => file.load();
  const save = (next: EchoCityStateData): void => file.save(next);

  return {
    read: load,
    writeSettings(settings) {
      const clean: EchoHostSettings = {
        perEvent: Math.max(1, Math.min(500, Math.round(settings.perEvent))),
        perMonth: Math.max(1, Math.min(50_000, Math.round(settings.perMonth))),
      };
      save({ ...load(), settings: clean });
      return clean;
    },
    addUsage(month, calls) {
      const cur = load();
      const nextCalls = (cur.usage[month] ?? 0) + Math.max(0, Math.round(calls));
      save({ ...cur, usage: { ...cur.usage, [month]: nextCalls } });
      return nextCalls;
    },
    usageOf(month) {
      return load().usage[month] ?? 0;
    },
    markProviderInvalid(provider, invalid) {
      const cur = load();
      const next = { ...cur.invalidProviders };
      if (invalid) next[provider] = true;
      else delete next[provider];
      save({ ...cur, invalidProviders: next });
    },
    isProviderInvalid(provider) {
      return load().invalidProviders[provider] === true;
    },
    putJob(job) {
      const cur = load();
      // Keep the 60 most recent event jobs so the state file stays bounded.
      const entries = Object.entries({ ...cur.jobs, [job.event]: job })
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, 60);
      save({ ...cur, jobs: Object.fromEntries(entries) });
    },
    getJob(event) {
      return load().jobs[event];
    },
  };
}
