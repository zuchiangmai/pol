import { type Context, type Exporter, Logger, type Message } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { field, fields, type LiveFields, readLive, type Volatile } from "./config.ts";

export const name = "log";
export const about = { title: "Log", summary: "Prints the log of this tree", version: pkg.version };

export interface Config {
  readonly level: Volatile<number>;
}

export const Config = fields<Config>({ level: field.volatile(field.integer(0, 3, 2)) });

const WRITE = {
  error: (line: string) => console.error(line),
  warn: (line: string) => console.warn(line),
  info: (line: string) => console.log(line),
  debug: (line: string) => console.log(line),
} as const satisfies Record<Message["type"], (line: string) => void>;

export function apply(ctx: Context, config: LiveFields<Config>): void {
  const exporter: Exporter = {
    colors: false,
    levels: { default: readLive(config.level) },
    export: (message) => WRITE[message.type](`[${message.name}] ${Logger.format(exporter, message)}`),
  };
  for (const message of ctx.logger.buffer) {
    if (message.level <= readLive(config.level)) exporter.export(message);
  }
  ctx.logger.exporter(exporter);
  ctx.on("loader/volatile-update", () => {
    exporter.levels = { default: readLive(config.level) };
  });
}
