// The Cordis loader as pol runs it: rows live in memory (layers are composed
// by rows.ts, never written back), and a row names its code by package name,
// which the host resolves the way Node does (zumind 0131, as dsh does).

import { Group, Loader } from "@cordisjs/loader";
import { ConfigError } from "./rows.ts";

/** A bare package specifier, with an optional subpath: no file paths, URLs or node: builtins. */
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w.-]+)*$/;

export class PolLoader extends Loader {
  override async import(name: string): Promise<unknown> {
    if (name === "group") return Group;
    if (!PACKAGE_NAME.test(name)) throw new ConfigError(`a row names a package, not ${JSON.stringify(name)}`);
    return await import(name);
  }
}
