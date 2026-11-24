// The development did:zu directory as a row, for the dev profile and the
// preview. With `file`, it keeps every operation it takes in that file (one
// JSON line each) and takes them back when it starts, so a restart loses no
// identity. Never the real directory (https://plc.zuzalu.ink).

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { listen } from "@pol/boot/http";
import type { AuditEntry } from "@pol/zu";
import type { Context } from "cordis";
import { MemoryDirectory } from "./index.ts";

export const name = "devdir";

export interface Config {
  readonly port: number;
  readonly hostname: string;
  /** Where to keep the operations; none, they live only in memory. */
  readonly file: string | undefined;
}

export const Config = fields<Config>({
  port: field.integer(0, 65535, 4101),
  hostname: field.string("127.0.0.1"),
  file: field.optional(field.string()),
});

export async function apply(ctx: Context, config: Config): Promise<void> {
  const file = config.file === undefined ? undefined : resolve(config.file);
  const directory = new MemoryDirectory(Date.now, file ? (entry) => appendFileSync(file, `${JSON.stringify(entry)}\n`) : undefined);
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    for (const line of lines) {
      const problem = directory.replay(JSON.parse(line) as AuditEntry);
      if (problem) ctx.logger("devdir").warn("kept operation not taken back: %s", problem);
    }
    ctx.logger("devdir").info("%d operations taken back from %s", lines.length, file);
  }
  const server = await listen(directory.handler, config.port, config.hostname);
  ctx.effect(
    () => () => {
      server.closeAllConnections();
      server.close();
    },
    "devdir server",
  );
  ctx.logger("devdir").info("did:zu directory for development on http://%s:%d", config.hostname, config.port);
}
