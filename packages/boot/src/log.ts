// The row that prints the tree's log. Cordis keeps log messages in a buffer
// and prints nothing by itself; this plugin prints what was buffered before it
// started, then every new message at or above the configured level.

import { type Context, type Exporter, Logger, type Message } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { field, fields } from "./config.ts";

export const name = "log";
export const about = { title: "日志", summary: "打印这棵树的日志", version: pkg.version };

export interface Config {
  /** 0 errors, 1 warnings, 2 information, 3 debugging. */
  readonly level: number;
}

export const Config = fields<Config>({ level: field.integer(0, 3, 2) });

const WRITE = {
  error: console.error,
  warn: console.warn,
  info: console.log,
  debug: console.log,
} as const satisfies Record<Message["type"], (line: string) => void>;

export function apply(ctx: Context, config: Config): void {
  const exporter: Exporter = {
    colors: false,
    levels: { default: config.level },
    export: (message) => WRITE[message.type](`[${message.name}] ${Logger.format(exporter, message)}`),
  };
  for (const message of ctx.logger.buffer) {
    if (message.level <= config.level) exporter.export(message);
  }
  ctx.logger.exporter(exporter);
}
