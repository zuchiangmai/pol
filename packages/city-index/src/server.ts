// The city index as a row (zumind 0153): it listens on its own port, beside
// the directory, and reads the directory and the cities' sites every
// `everyMs`. In the dev profile it reads the development directory; on the
// preview nginx gives it /directory/cities; beside https://plc.zuzalu.ink it
// is to be /cities. With `file`, what it read is kept there, so a restart goes
// on from the last operation read; without it, it reads the directory from
// the start. While the directory or a site cannot be reached, it answers from
// what it read last.
// A site that does not answer is asked again after `retryMs`, then twice as
// long, up to `recheckMs`, so a host that was still starting is listed soon.
// `via` asks a site at another address: on the preview the index runs on the
// city's own machine, which cannot reach its public https address.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ConfigIssue, type Field, field, fields } from "@pol/boot/config";
import { listen } from "@pol/boot/http";
import type { Context } from "cordis";
import { CityIndex } from "./index.ts";

export const name = "city-index";

/** An http or https address, refused when the config is loaded otherwise. */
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

/** Sites' origins, each with the address to ask it at instead; refused when a key is not an origin or a value not an address. */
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
  /** The did:zu directory it reads. */
  readonly directory: string;
  readonly port: number;
  readonly hostname: string;
  /** Where to keep what it read; none, it reads everything again after a restart. */
  readonly file: string | undefined;
  /** How long between two readings of the directory. */
  readonly everyMs: number;
  /** How long after a site was asked it is asked again. */
  readonly recheckMs: number;
  /** After a site did not answer, how long until it is asked again; doubled each time, up to recheckMs. */
  readonly retryMs: number;
  /** How long a city whose site stops answering stays listed. */
  readonly keepMs: number;
  /** How long one request may take. */
  readonly timeoutMs: number;
  /** Sites to ask at another address than their own, by origin: on the preview, the city's own machine cannot reach its public address. */
  readonly via: Record<string, string>;
}

export const Config = fields<Config>({
  directory: address("http://127.0.0.1:4101"),
  port: field.integer(0, 65535, 4103),
  hostname: field.string("127.0.0.1"),
  file: field.optional(field.string()),
  everyMs: field.integer(10, 86_400_000, 60_000),
  recheckMs: field.integer(0, 604_800_000, 3_600_000),
  retryMs: field.integer(0, 604_800_000, 60_000),
  keepMs: field.integer(0, 2_592_000_000, 259_200_000),
  timeoutMs: field.integer(100, 120_000, 8_000),
  via: viaField,
});

export async function apply(ctx: Context, config: Config): Promise<void> {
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
  const round = async (): Promise<void> => {
    try {
      const read = await index.readDirectory();
      if (read > 0) log.debug("read %d operations from the directory, up to %d", read, index.position);
    } catch (err) {
      log.warn("the directory could not be read: %s", err instanceof Error ? err.message : String(err));
    }
    await index.checkSites();
    if (!stopped) keep();
  };
  const next = (): void => {
    if (stopped) return;
    timer = setTimeout(() => void round().finally(next), config.everyMs);
  };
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
