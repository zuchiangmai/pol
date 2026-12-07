import type { Source } from "@pol/app-kit";
import type { LogCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.log": LogModel;
  }
}

export interface LogRecord {
  readonly id: string;
  readonly type: string;
  readonly key: string;
  readonly by: string;
  readonly to: string | undefined;
  readonly at: number;
  readonly prev: readonly string[];
  readonly removal: boolean;
  readonly pending: boolean;
  readonly refused: string | undefined;
}

export interface LogStats {
  readonly authors: number;
  readonly mine: number;
  readonly pending: number;
  readonly refused: number;
}

export interface LogSigner {
  readonly title: string;
  readonly name?: string;
}

export interface LogBook {
  readonly records: readonly LogRecord[];
  readonly byId: ReadonlyMap<string, LogRecord>;
  readonly stats: LogStats;
  readonly signers: Readonly<Record<string, LogSigner>>;
}

export interface LogFailure {
  readonly id: string;
  readonly type: string;
  readonly why: string;
}

export interface LogCheck {
  readonly passed: number;
  readonly failed: readonly LogFailure[];
  readonly unchecked: number;
}

export interface LogRefusal {
  readonly index: number;
  readonly id: string;
  readonly why: string;
}

export interface LogImport {
  readonly kept: number;
  readonly held: number;
  readonly refused: readonly LogRefusal[];
}

export type LogExportKind = "all" | "mine";

export interface LogModel {
  readonly sources: { readonly book: Source<LogBook> };
  readonly commands: LogCommands;
  json(id: string): Promise<unknown>;
  check(): Promise<LogCheck>;
  exportText(kind: LogExportKind): Promise<string>;
  importText(text: string): Promise<LogImport>;
  give(): Promise<void>;
  take(): Promise<void>;
}
