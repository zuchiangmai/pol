// The device's variables (zumind 0121, 0128): keys and addresses the person
// imports, such as GITHUB_TOKEN. They stay on this device. A secret is never
// read back: a plugin writes `{{GITHUB_TOKEN}}` in a request header and the
// kernel puts the value in on the way out, only to a host the variable allows
// and only for a plugin it was granted to.
//
// import, set, allow, grant and delete are for the settings plugin
// "services" (0128). Any plugin reaches them only by naming `env` in its
// `inject`; there is one circle of plugins (0131). Kept in memory for now;
// where and how the values are kept encrypted is open (0121).

import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    env: VariableStore;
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

/**
 * Reads the text of a .env file the way dotenv does for single-line values:
 * `KEY=value`, an optional `export `, `#` comments and blank lines, values in
 * single, double or back quotes (`\n` in double quotes is a newline), and a
 * comment after an unquoted value when a space comes before the `#`.
 */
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
  /** For tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export class VariableStore extends Service {
  static readonly about = { title: "变量", summary: "本人导入的密钥和地址，只留在本机", version: VERSION };

  private readonly vars = new Map<string, { value: string; secret: boolean; hosts: Set<string>; plugins: Set<string> }>();
  private readonly send: typeof fetch;

  constructor(ctx: Context, config: VariableStoreConfig = {}) {
    super(ctx, "env");
    this.send = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** Imports the text of a .env file. Every variable comes in as a secret that may go nowhere until allowed. */
  import(text: string): string[] {
    const names: string[] = [];
    for (const [name, value] of parseDotenv(text)) {
      if (!NAME.test(name)) continue;
      this.set(name, value);
      names.push(name);
    }
    return names;
  }

  /** Adds or replaces a variable. A replaced one keeps its hosts and plugins unless new ones are given. */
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

  /** Sets the hosts a variable may be sent to. */
  allow(name: string, hosts: string[]): void {
    this.get(name).hosts = new Set(hosts);
  }

  /** Lets a plugin, by name, use a variable; done when the plugin is installed. */
  grant(plugin: string, names: string[]): void {
    for (const name of names) this.get(name).plugins.add(plugin);
  }

  delete(name: string): void {
    this.vars.delete(name);
  }

  list(): Variable[] {
    return [...this.vars].map(([name, v]) => ({ name, secret: v.secret, hosts: [...v.hosts], plugins: [...v.plugins] }));
  }

  /** The value of a variable that is not a secret. */
  read(name: string): string | undefined {
    const v = this.vars.get(name);
    return v && !v.secret ? v.value : undefined;
  }

  /**
   * Sends a request for the calling plugin, putting the value of each
   * `{{NAME}}` in the headers. Fails, before anything is sent, when a variable
   * is missing, is not granted to the caller, or may not go to this host.
   */
  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    // `this.ctx` is the caller's context, so the fiber is the calling plugin's.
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
