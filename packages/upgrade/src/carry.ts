// What V0.2 kept for the city outside its records, carried into the host's
// own stores (host.ts, before the passes): the city's provider API keys
// (V0.2's cities/<id>.json) and its Social Layer login (V0.2's
// sola/<id>.cred.json). Each is carried only where the host holds none for
// the city yet, so a coordinator's later change in V0.3 stands and a second
// run changes nothing. Neither the keys nor the token are logged, put in a
// record or returned: the report says only, per service, which way it went.

import { existsSync, readFileSync, statSync } from "node:fs";
import type { CredentialStore, Credentials, KeyStore } from "@pol/host";

/** V0.2's name for each provider, and the name the host's key store keeps its key under (the service that reads it). */
export const OLD_KEY_NAMES: Readonly<Record<string, string>> = {
  deepseek: "ai",
  soniox: "stt",
  // No V0.3 service reads these yet; kept under the provider's own name for one that will.
  openrouter: "openrouter",
  justoneapi: "justoneapi",
};

/** What became of one carried thing: carried (the host holds V0.2's now), kept (the host held another), none (V0.2 had none). */
export type Carried = "carried" | "kept" | "none";

/** A key as svc-kit's keyOf takes one: no spaces inside, at most 500 characters. */
const KEY = /^\S{1,500}$/;

function readJson(path: string, what: string): unknown {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`upgrade: no ${what} at ${path}`);
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed;
  } catch {
    throw new Error(`upgrade: the ${what} at ${path} is not JSON`);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * V0.2's keys for the city, by the name the host keeps each under. A name V0.2 left out or empty is not there;
 * a value that is not a key fails here, as the row loads, naming the provider and never the value.
 */
export function readOldKeys(path: string): { keys: Map<string, string>; unknown: string[] } {
  const v = readJson(path, "V0.2 city key file");
  if (!isObject(v)) throw new Error(`upgrade: the V0.2 city key file at ${path} is not a JSON object`);
  const keys = new Map<string, string>();
  for (const [old, service] of Object.entries(OLD_KEY_NAMES)) {
    const raw = v[old];
    if (raw === undefined || raw === null || raw === "") continue;
    const key = typeof raw === "string" ? raw.trim() : undefined;
    if (key === undefined || !KEY.test(key)) throw new Error(`upgrade: the ${old} entry of the V0.2 city key file is not a key`);
    keys.set(service, key);
  }
  return { keys, unknown: Object.keys(v).filter((k) => !Object.hasOwn(OLD_KEY_NAMES, k)) };
}

/** Carries each key the host does not hold yet; answers, for every name the host keeps a V0.2 key under, what became of it. */
export function carryKeys(store: KeyStore, old: ReadonlyMap<string, string>): { words: Record<string, Carried>; written: string[] } {
  const words: Record<string, Carried> = {};
  const written: string[] = [];
  for (const service of Object.values(OLD_KEY_NAMES)) {
    const was = old.get(service);
    const now = store.read(service);
    if (now !== undefined) words[service] = now === was ? "carried" : "kept";
    else if (was === undefined) words[service] = "none";
    else {
      store.write(service, was);
      written.push(service);
      words[service] = "carried";
    }
  }
  return { words, written };
}

/** Milliseconds from V0.2's `at`, which is in seconds or in milliseconds; 0 when it is not a time. */
function msOf(at: unknown): number {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return 0;
  return Math.round(at < 1e12 ? at * 1000 : at);
}

/**
 * V0.2's Social Layer login for the city, as the host's sola row keeps one (packages/host sola.ts Credentials).
 * The account's name is V0.2's name, else its nickname. V0.2's `by` (who signed in) and `host` (its Social Layer
 * address) have no place there. A file without a token or an account id fails here, as the row loads.
 */
export function readOldSola(path: string): Credentials {
  const v = readJson(path, "V0.2 Social Layer login");
  const account = isObject(v) ? v.account : undefined;
  if (!isObject(v) || typeof v.token !== "string" || v.token.trim() === "" || !isObject(account) || typeof account.id !== "string")
    throw new Error(`upgrade: the V0.2 Social Layer login at ${path} has no token and account id`);
  const str = (x: unknown): string => (typeof x === "string" ? x : "");
  return {
    token: v.token.trim(),
    account: { id: account.id, name: str(account.name) || str(account.nickname) },
    at: msOf(v.at),
    broken: false,
  };
}

/** Carries V0.2's login when the host holds none for the city. */
export function carrySola(store: CredentialStore, old: Credentials): Carried {
  const now = store.read();
  if (now !== undefined) return now.token === old.token ? "carried" : "kept";
  store.write(old);
  return "carried";
}
