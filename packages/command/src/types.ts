import type { CommandDescriptorMap, CommandToolJsonSchema } from "@pol/contract/outcome";

export type AppGroup = "system" | "market";

/** Summary metadata for one command-exposing app in the catalog. */
export interface AppCatalogMeta {
  readonly app: string;
  readonly group: AppGroup;
  readonly title: string;
  readonly summary: string;
}

/** Command descriptor map and tool JSON schemas for one app. */
export interface AppSchemaEntry extends AppCatalogMeta {
  readonly installed?: { readonly id: string; readonly version: string; readonly listing?: string };
  readonly commands: CommandDescriptorMap;
  readonly settings?: readonly string[];
  readonly tools: readonly CommandToolJsonSchema[];
}

export interface CommandCatalog {
  readonly catalog: readonly AppCatalogMeta[];
  loadAppSchema(app: string): Promise<AppSchemaEntry | undefined>;
  loadAllAppSchemas(): Promise<readonly AppSchemaEntry[]>;
  findAppMeta(app: string): AppCatalogMeta | undefined;
}
