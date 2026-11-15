// Loads the shared test vectors in /vectors, which other implementations of Zu can use as well.
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../../../vectors/", import.meta.url);

export function vector<T = any>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, dir), "utf8")) as T;
}

export function vectorDir(name: string): string[] {
  return readdirSync(new URL(name, dir)).filter((f) => f.endsWith(".json"));
}
