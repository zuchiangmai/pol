// pol --profile <name> [--patch <layer.json>]... [--dump]
//
// Starts the tree a profile describes, with each --patch file as a layer on
// top (a city's patch, a deployment's ports). --dump prints the composed rows
// and the layers they came from, with the same function that loads them.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { BootError, boot, ConfigError, compose, dump, type Layer, parseLayer } from "@pol/boot";
import { isProfileName, profiles } from "./profiles.ts";

const USAGE = `usage: pol --profile <${Object.keys(profiles).join("|")}> [--patch <layer.json>]... [--dump]`;

function readLayer(path: string): Layer {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ConfigError(`${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parseLayer(value, path);
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { profile: { type: "string" }, patch: { type: "string", multiple: true }, dump: { type: "boolean" } },
    strict: true,
  });
  if (values.profile === undefined || !isProfileName(values.profile)) {
    console.error(USAGE);
    return 2;
  }
  const profile = profiles[values.profile];
  if (profile.kind === "device") {
    console.error("pol: the device profile starts in the device page (apps/web), not here");
    return 2;
  }
  const overlays = (values.patch ?? []).map(readLayer);
  if (values.dump) {
    console.log(dump(compose([...profile.layers, ...overlays])));
    return 0;
  }
  // Asked to stop at any point, even while it starts: the tree is disposed (the host closes its catalog cleanly,
  // so the next start compares nothing), once, and the process ends. A second signal changes nothing.
  let stopping = false;
  let app: Awaited<ReturnType<typeof boot>> | undefined;
  const close = (started: NonNullable<typeof app>): void => {
    started.dispose().then(
      () => process.exit(0),
      (err: unknown) => {
        console.error(`pol: stopping failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      },
    );
  };
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    if (app) close(app);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  app = await boot(profile, overlays);
  if (stopping) close(app);
  return -1;
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (err: unknown) => {
    if (err instanceof BootError || err instanceof ConfigError) {
      console.error(`pol: ${err.message}`);
      process.exit(1);
    }
    throw err;
  },
);
