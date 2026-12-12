import { decode, encode, equalBytes, isValueMap, utf8 } from "@pol/zu";
import { type Context, Service } from "cordis";
import { IndexedKeyringKv } from "./opfs-aux.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    env: VariableStore;
  }
  interface Events {
    "env/changed"(): void;
  }
}

/** A variable as anyone may see it: never its value. */
export interface Variable {
  name: string;
  /** A secret cannot be read back; an address or a model name need not be one. */
  secret: boolean;
  /** The hosts a secret may be sent to. */
  hosts: string[];
  /** The plugins that may use it. */
  plugins: string[];
}

export class EnvError extends Error {
  override name = "EnvError";
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;

export function parseDotenv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1] as string;
    let value = (m[2] as string).trim();
    const q = value[0];
    if ((q === '"' || q === "'" || q === "`") && value.lastIndexOf(q) > 0) {
      value = value.slice(1, value.lastIndexOf(q));
      if (q === '"') value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
    } else {
      const hash = value.search(/\s#/);
      if (hash >= 0) value = value.slice(0, hash).trimEnd();
    }
    out.set(key, value);
  }
  return out;
}

export interface VariableStoreConfig {
  fetch?: typeof fetch;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseSettings(plain: Uint8Array) {
  const data = decode(plain);
  const invalid = new EnvError("Invalid service settings.");
  if (!isValueMap(data) || !Array.isArray(data.variables) || !Array.isArray(data.choices)) throw invalid;
  const variables = data.variables.map((row) => {
    if (!isValueMap(row)) throw invalid;
    const { name, value, secret, hosts, plugins } = row;
    if (
      typeof name !== "string" ||
      !NAME.test(name) ||
      typeof value !== "string" ||
      typeof secret !== "boolean" ||
      !strings(hosts) ||
      !strings(plugins)
    )
      throw invalid;
    return { name, value, secret, hosts, plugins };
  });
  const choices = data.choices.map((row) => {
    if (!isValueMap(row) || typeof row.name !== "string" || typeof row.chosen !== "string") throw invalid;
    return { name: row.name, chosen: row.chosen };
  });
  return { variables, choices };
}

export class VariableStore extends Service {
  static readonly about = { title: "Secrets", summary: "Device-local API keys and endpoints imported by the user", version: VERSION };

  private readonly vars = new Map<string, { value: string; secret: boolean; hosts: Set<string>; plugins: Set<string> }>();
  private readonly send: typeof fetch;
  private readonly home: Context;
  private fallback: IndexedKeyringKv | undefined;
  private readonly state: { revision: number; saved: Uint8Array | undefined; pending: Promise<void> } = {
    revision: 0,
    saved: undefined,
    pending: Promise.resolve(),
  };

  constructor(ctx: Context, config: VariableStoreConfig = {}) {
    super(ctx, "env");
    this.send = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.home = ctx;
    ctx.effect(() => () => this.fallback?.close(), "env.keyring");
    const reset = () => {
      this.state.revision++;
      this.replace();
    };
    ctx.on("keys/loaded", reset);
    ctx.on("keys/unloaded", reset);
  }

  private snapshot() {
    const variables = [...this.vars].map(([name, v]) => ({
      name,
      value: v.value,
      secret: v.secret,
      hosts: [...v.hosts],
      plugins: [...v.plugins],
    }));
    const choices =
      this.home
        .get("services", false)
        ?.list()
        .flatMap(({ name, chosen }) => (chosen === undefined ? [] : [{ name, chosen }])) ?? [];
    return { variables, choices };
  }

  private replace(settings?: ReturnType<typeof parseSettings>, saved?: Uint8Array) {
    this.vars.clear();
    for (const { name, value, secret, hosts, plugins } of settings?.variables ?? []) {
      this.vars.set(name, { value, secret, hosts: new Set(hosts), plugins: new Set(plugins) });
    }
    const services = this.home.get("services", false);
    const choices = new Map(settings?.choices.map(({ name, chosen }) => [name, chosen]));
    for (const row of services?.list() ?? []) {
      if (row.chosen !== choices.get(row.name)) services?.choose(row.name, choices.get(row.name));
      choices.delete(row.name);
    }
    for (const [name, chosen] of choices) services?.choose(name, chosen);
    this.state.saved = saved;
    this.home.emit("env/changed");
  }

  syncFromDisk(): Promise<void> {
    return this.transact();
  }

  update<T>(change: () => T): Promise<T> {
    return this.transact(change);
  }

  private transact(): Promise<void>;
  private transact<T>(change: () => T): Promise<T>;
  private transact<T>(change?: () => T): Promise<T | undefined> {
    const revision = this.state.revision;
    const current = () => {
      if (revision !== this.state.revision) throw new EnvError("Account changed. Try again.");
    };
    const work = this.state.pending.then(async () => {
      current();
      const keys = this.home.get("keys", false);
      const did = keys?.did();
      let kv = did && keys?.keyring();
      if (did && !kv && typeof indexedDB !== "undefined") kv = this.fallback ??= new IndexedKeyringKv();
      const services = this.home.get("services", false);
      if (!did || !keys || !kv) {
        const result = change?.();
        if (change) this.home.emit("env/changed");
        await services?.settled();
        return result;
      }
      const name = `services:${did}`;
      let saved: Uint8Array | undefined;
      try {
        saved = await kv.get(name);
        current();
        if (saved && (!this.state.saved || !equalBytes(saved, this.state.saved))) {
          const plain = await keys.openOwn(saved, utf8(name));
          current();
          if (!plain) throw new EnvError("Invalid service settings.");
          this.replace(parseSettings(plain), saved);
        } else if (!saved && this.state.saved) this.replace();
      } catch {
        current();
        this.replace();
        await services?.settled();
        throw new EnvError("Couldn’t open service settings.");
      }
      if (!change) {
        await services?.settled();
        return;
      }
      const before = this.snapshot();
      let result: T;
      try {
        result = change();
        const next = this.snapshot();
        const bytes = next.choices.length || next.variables.length ? await keys.sealOwn(encode(next), utf8(name)) : undefined;
        current();
        if (bytes) await kv.put(name, bytes);
        else await kv.delete(name);
        current();
        this.state.saved = bytes;
      } catch (error) {
        if (revision === this.state.revision) {
          this.replace(before, saved);
          await services?.settled();
        }
        throw error;
      }
      this.home.emit("env/changed");
      await services?.settled();
      return result;
    });
    this.state.pending = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  import(text: string): string[] {
    const names: string[] = [];
    for (const [name, value] of parseDotenv(text)) {
      if (!NAME.test(name)) continue;
      this.set(name, value);
      names.push(name);
    }
    return names;
  }

  set(name: string, value: string, options: { secret?: boolean; hosts?: string[] } = {}): void {
    if (!NAME.test(name)) throw new EnvError(`not a variable name: ${name}`);
    const was = this.vars.get(name);
    this.vars.set(name, {
      value,
      secret: options.secret ?? was?.secret ?? true,
      hosts: options.hosts ? new Set(options.hosts) : (was?.hosts ?? new Set()),
      plugins: was?.plugins ?? new Set(),
    });
  }

  allow(name: string, hosts: string[]): void {
    this.get(name).hosts = new Set(hosts);
  }

  grant(plugin: string, names: string[]): void {
    for (const name of names) this.get(name).plugins.add(plugin);
  }

  delete(name: string): void {
    this.vars.delete(name);
  }

  list(): Variable[] {
    return [...this.vars].map(([name, v]) => ({ name, secret: v.secret, hosts: [...v.hosts], plugins: [...v.plugins] }));
  }

  read(name: string): string | undefined {
    const v = this.vars.get(name);
    return v && !v.secret ? v.value : undefined;
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const caller = this.ctx.fiber.name;
    const host = new URL(url).hostname;
    const headers = new Headers(init.headers);
    for (const [key, value] of [...headers]) {
      const filled = value.replace(PLACEHOLDER, (_, name: string) => {
        const v = this.vars.get(name);
        if (!v) throw new EnvError(`missing variable ${name}`);
        if (!v.plugins.has(caller)) throw new EnvError(`${caller} may not use ${name}`);
        if (v.secret && !v.hosts.has(host)) throw new EnvError(`${name} may not be sent to ${host}`);
        return v.value;
      });
      headers.set(key, filled);
    }
    return this.send(url, { ...init, headers });
  }

  private get(name: string) {
    const v = this.vars.get(name);
    if (!v) throw new EnvError(`missing variable ${name}`);
    return v;
  }
}
