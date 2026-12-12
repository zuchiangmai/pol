import { nonEmptyEnv, parseEnvBoolean, readCliConfig, resolveConfigDataDir } from "@pol/command/config-store";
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
export type Options = { city?: string | undefined; dir?: string | undefined; local?: boolean | undefined };

export function client(options: Options) {
  const dir = resolveConfigDataDir(options.dir);
  const config = readCliConfig(dir);
  const saved = readSavedCity(dir);
  const city = options.city ?? nonEmptyEnv(process.env.POL_CITY) ?? config.city ?? saved?.origin ?? saved?.did;
  const local = options.local ?? parseEnvBoolean(process.env.POL_LOCAL) ?? config.local ?? false;
  const url = city && /^https?:\/\//.test(city) ? new URL(city) : undefined;
  if (city !== undefined && ((!url && !city.startsWith("did:")) || url?.username || url?.password)) {
    throw new Error("Use a city URL or DID.");
  }
  const flags = ["--json", "--dir", dir];
  if (city) flags.push("--city", city);
  if (local) flags.push("--local");

  async function call(args: string[], signal?: AbortSignal, progress?: Progress): Promise<Reply> {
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
    const code = await runCommandCli([...args, ...flags], io, signal ? { signal } : {});
    if (signal?.aborted) throw new Error("Cancelled.");
    const result = record(out ? JSON.parse(out) : undefined);
    if (code !== 0 || result.ok !== true) {
      throw new Error(text(record(result.error).messageKey) || "Couldn’t open this page.");
    }
    const sync = record(result.sync);
    return { data: record(result.data), status: sync.offline === true ? "offline" : sync.settled === false ? "partial" : "" };
  }

  return { call, local, host: url?.origin, label: url?.host ?? (city === saved?.did ? saved?.label : city) ?? "This device" };
}

export type Client = ReturnType<typeof client>;
