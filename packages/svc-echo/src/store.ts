// Host-side state store for `@pol/svc-echo`: keeps per-city quota settings,
// monthly call counters, and recent discovery job summaries in `<root>/echo/<city>.json`
// (mode 0600, host-readable only). API keys stay in `@pol/svc-kit`'s `cityKeys` store.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EchoProviderId } from "@pol/contract/svc/echo";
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

export function fileEchoStateStore(root: string, city: string, defaults = DEFAULT_SETTINGS): EchoStateStore {
  const file = join(root, "echo", safeCityFile(city));
  let cached: EchoCityStateData | undefined;

  const load = (): EchoCityStateData => {
    if (cached) return cached;
    if (!existsSync(file)) {
      cached = { settings: defaults, usage: {}, invalidProviders: {}, jobs: {} };
      return cached;
    }
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<EchoCityStateData>;
      cached = {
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
      return cached;
    } catch {
      cached = { settings: defaults, usage: {}, invalidProviders: {}, jobs: {} };
      return cached;
    }
  };

  const save = (next: EchoCityStateData): void => {
    cached = next;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // Non-POSIX filesystems ignore chmod.
    }
  };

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
