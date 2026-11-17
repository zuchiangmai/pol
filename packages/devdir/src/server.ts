// The development did:zu directory as a row, for the dev profile only.

import { field, fields } from "@pol/boot/config";
import { listen } from "@pol/host";
import type { Context } from "cordis";
import { MemoryDirectory } from "./index.ts";

export const name = "devdir";

export interface Config {
  readonly port: number;
  readonly hostname: string;
}

export const Config = fields<Config>({
  port: field.integer(0, 65535, 4101),
  hostname: field.string("127.0.0.1"),
});

export async function apply(ctx: Context, config: Config): Promise<void> {
  const server = await listen(new MemoryDirectory().handler, config.port, config.hostname);
  ctx.effect(
    () => () => {
      server.closeAllConnections();
      server.close();
    },
    "devdir server",
  );
  ctx.logger("devdir").info("did:zu directory for development on http://%s:%d", config.hostname, config.port);
}
