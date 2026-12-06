import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ConfigIssue, type Field, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { listen } from "@pol/boot/http";
import type { Context } from "cordis";
import { CityIndex } from "./index.ts";

export const name = "city-index";

function address(fallback: string): Field<string> {
  const text = field.string(fallback);
  return (value) => {
    const v = text(value);
    let protocol: string;
    try {
      protocol = new URL(v).protocol;
    } catch {
      throw new ConfigIssue(`${JSON.stringify(v)} is not an address such as https://plc.zuzalu.ink`);
    }
    if (protocol !== "https:" && protocol !== "http:") throw new ConfigIssue(`${JSON.stringify(v)} is not an http or https address`);
    return v;
  };
}

const viaField: Field<Record<string, string>> = (value) => {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ConfigIssue(
      'via maps a site\'s origin to the address to ask it at, such as { "https://polis.exe.xyz": "http://127.0.0.1:4100" }',
    );
  const out: Record<string, string> = {};
  for (const [site, at] of Object.entries(value)) {
    let origin: string | undefined;
    try {
      origin = new URL(site).origin;
    } catch {
      origin = undefined;
    }
    if (origin !== site) throw new ConfigIssue(`${JSON.stringify(site)} is not a site's origin such as https://polis.exe.xyz`);
    out[site] = address("")(at);
  }
  return out;
};

export interface Config {
  readonly directory: string;
  readonly port: number;
  readonly hostname: string;
  readonly file: string | undefined;
  readonly everyMs: Volatile<number>;
  readonly recheckMs: Volatile<number>;
  readonly retryMs: Volatile<number>;
  readonly keepMs: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly via: Record<string, string>;
}

export const Config = fields<Config>({
  directory: address("http://127.0.0.1:4101"),
  port: field.integer(0, 65535, 4103),
  hostname: field.string("127.0.0.1"),
  file: field.optional(field.string()),
  everyMs: field.volatile(field.integer(10, 86_400_000, 60_000)),
  recheckMs: field.volatile(field.integer(0, 604_800_000, 3_600_000)),
  retryMs: field.volatile(field.integer(0, 604_800_000, 60_000)),
  keepMs: field.volatile(field.integer(0, 2_592_000_000, 259_200_000)),
  timeoutMs: field.volatile(field.integer(100, 120_000, 8_000)),
  via: viaField,
});

export async function apply(ctx: Context, config: LiveFields<Config>): Promise<void> {
  const log = ctx.logger("city-index");
  const index = new CityIndex({
    directory: config.directory,
    recheckMs: config.recheckMs,
    retryMs: config.retryMs,
    keepMs: config.keepMs,
    timeoutMs: config.timeoutMs,
    via: config.via,
    parallel: 8,
  });
  const file = config.file === undefined ? undefined : resolve(config.file);
  if (file && existsSync(file)) {
    let kept: unknown;
    try {
      kept = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      kept = undefined;
    }
    if (index.restore(kept)) log.info("going on from operation %d (%s)", index.position, file);
    else log.warn("%s is not what this index keeps; reading the directory from the start", file);
  }
  const keep = (): void => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(index.save()));
    renameSync(`${file}.tmp`, file);
  };

  const server = await listen(index.handler, config.port, config.hostname);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  const round = async (): Promise<void> => {
    running = true;
    try {
      try {
        const read = await index.readDirectory();
        if (read > 0) log.debug("read %d operations from the directory, up to %d", read, index.position);
      } catch (err) {
        log.warn("the directory could not be read: %s", err instanceof Error ? err.message : String(err));
      }
      await index.checkSites();
      if (!stopped) keep();
    } finally {
      running = false;
    }
  };
  const next = (): void => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => void round().finally(next), readLive(config.everyMs));
  };
  ctx.on("loader/volatile-update", () => {
    if (!stopped && !running) next();
  });
  ctx.effect(
    () => () => {
      stopped = true;
      clearTimeout(timer);
      server.closeAllConnections();
      server.close();
    },
    "city-index server",
  );
  void round().finally(next);
  log.info("city index on http://%s:%d/cities, reading %s", config.hostname, config.port, config.directory);
}
