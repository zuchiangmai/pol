#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

Reflect.set(globalThis, Symbol.for("pol.cli.bin"), true);
const here = dirname(fileURLToPath(import.meta.url));
const built = join(here, "..", "dist", "pol.mjs");
const target = existsSync(built) ? built : join(here, "..", "src", "main.ts");
await import(pathToFileURL(target).href);
