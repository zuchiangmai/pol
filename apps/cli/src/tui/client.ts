import { terminalPreferences } from "@pol/bundle-cli/preferences";
import { type CliConfig, resolveCliDefaults } from "@pol/command/config-store";
import { readSavedCity } from "@pol/command/service";
import { runCommandCli } from "../command.ts";

export type Data = Record<string, unknown>;

function isRecord(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function record(value: unknown): Data {
  return isRecord(value) ? value : {};
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export type Progress = (event: Data) => void;
export type Reply = { data: Data; status: "offline" | "partial" | "" };
export type Options = {
  city?: string | undefined;
  dir?: string | undefined;
  local?: boolean | undefined;
  readTimeoutMs?: number | string | undefined;
};

export class AccountChanged extends Error {}

export type Client = {
  label: string;
  local: boolean;
  host: string | undefined;
  device?: {
    dir: string;
    city?: string;
    config: CliConfig;
    readTimeoutMs: number;
    options: Options;
    appearance: ReturnType<typeof terminalPreferences>;
  };
  call(args: string[], signal?: AbortSignal, progress?: Progress, expectedDid?: string | null): Promise<Reply>;
};

export function client(options: Options): Client {
  const { dir, city: preferred, local, config, readTimeoutMs } = resolveCliDefaults(options);
  const appearance = terminalPreferences(dir);
  const saved = readSavedCity(dir);
  const city = preferred ?? saved?.origin ?? saved?.did;
  const url = city && /^https?:\/\//.test(city) ? new URL(city) : undefined;
  if (city !== undefined && ((!url && !city.startsWith("did:")) || url?.username || url?.password)) {
    throw new Error("Use a city URL or DID.");
  }
  const flags = ["--json", "--dir", dir, "--read-timeout-ms", String(readTimeoutMs)];
  if (city) flags.push("--city", city);

  async function call(args: string[], signal?: AbortSignal, progress?: Progress, expectedDid?: string | null): Promise<Reply> {
    let out = "";
    const io = {
      isTTY: false,
      stdout: (line: string) => {
        out += line;
      },
      stderr: (line: string) => {
        if (!progress || !line.startsWith("{")) return;
        const event = record(JSON.parse(line));
        if (event.event === "progress") progress(event);
      },
    };
    const mode = args.includes("--local") || args.includes("--no-local") ? [] : [local ? "--local" : "--no-local"];
    const code = await runCommandCli([...args, ...flags, ...mode], io, {
      ...(signal ? { signal } : {}),
      ...(expectedDid !== undefined ? { expectedDid } : {}),
    });
    if (signal?.aborted) throw new Error("Cancelled.");
    const result = record(out ? JSON.parse(out) : undefined);
    if (code !== 0 || result.ok !== true) {
      const error = record(result.error);
      if (error.code === "conflict" && error.field === "expectedDid") throw new AccountChanged();
      throw new Error(text(error.messageKey) || "Couldn’t open this page.");
    }
    const sync = record(result.sync);
    return { data: record(result.data), status: sync.offline === true ? "offline" : sync.settled === false ? "partial" : "" };
  }

  const label = url?.host ?? (city === saved?.did ? saved?.label : city) ?? "This device";
  return { call, local, host: url?.origin, label, device: { dir, config, readTimeoutMs, options, appearance, ...(city ? { city } : {}) } };
}
