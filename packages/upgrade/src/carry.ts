import { existsSync, readFileSync, statSync } from "node:fs";
import type { CredentialStore, Credentials, KeyStore } from "@pol/host";

const OLD_KEY_NAMES: Readonly<Record<string, string>> = {
  deepseek: "ai",
  soniox: "stt",
  openrouter: "openrouter",
  justoneapi: "justoneapi",
};

export type Carried = "carried" | "kept" | "none";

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

function msOf(at: unknown): number {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return 0;
  return Math.round(at < 1e12 ? at * 1000 : at);
}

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

export function carrySola(store: CredentialStore, old: Credentials): Carried {
  const now = store.read();
  if (now !== undefined) return now.token === old.token ? "carried" : "kept";
  store.write(old);
  return "carried";
}
