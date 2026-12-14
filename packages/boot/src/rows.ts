import { validateSpecConfig } from "@cordisjs/spec";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

/** Separator forbidden inside row IDs. */
export const ROW_ID_SEP = ":";

/** Whether `name` identifies the built-in group component. */
export function isGroupName(name: unknown): boolean {
  return name === "group" || name === "@cordisjs/group";
}

function isGroupRow(row: { readonly group?: unknown; readonly name?: unknown }): boolean {
  return row.group === true || isGroupName(row.name);
}

/** One row of a tree, in the shape the Cordis spec host takes. A group's config is its rows. */
export interface Row {
  readonly id: string;
  /** A package name; "group" for a group row. */
  readonly name: string;
  readonly config?: Json;
  readonly disabled?: boolean;
  readonly group?: boolean;
  readonly inject?: readonly string[];
  /** Per-service settings for this row, read by the services it calls; grants live here (zumind 0132). */
  readonly intercept?: { readonly [service: string]: Json };
  readonly isolate?: { readonly [service: string]: true | string };
}

/** Validation issue reported for a malformed row option. */
export interface RowIssue {
  readonly message: string;
  readonly path: readonly PropertyKey[];
}

/** Validates one row (and its nested group rows when `deep` is true). */
export function validateRow(options: unknown, deep = false): RowIssue[] {
  return validateRowWithIds(options, deep, new Set<string>());
}

function validateRowWithIds(options: unknown, deep: boolean, seenIds: Set<string>): RowIssue[] {
  if (!isObject(options)) return [{ message: "entry must be an object", path: [] }];
  const issues: RowIssue[] = validateSpecConfig(options).map((issue) => ({
    message: issue.message,
    path: (issue.path ?? []).map((seg) => (typeof seg === "object" && seg !== null && "key" in seg ? seg.key : seg)),
  }));
  if (typeof options.id === "string" && options.id !== "") {
    if (options.id.includes(ROW_ID_SEP)) {
      issues.push({ message: `id must not contain "${ROW_ID_SEP}"`, path: ["id"] });
    }
    if (seenIds.has(options.id)) {
      issues.push({ message: `duplicate id ${options.id}`, path: ["id"] });
    } else {
      seenIds.add(options.id);
    }
  }
  if (options.group !== undefined && options.group !== null && typeof options.group !== "boolean") {
    issues.push({ message: "group must be a boolean", path: ["group"] });
  }
  if (isGroupRow(options)) {
    if (!Array.isArray(options.config)) {
      issues.push({ message: "config must be an array", path: ["config"] });
    } else if (deep) {
      for (let index = 0; index < options.config.length; index += 1) {
        const child: unknown = options.config[index];
        for (const sub of validateRowWithIds(child, true, seenIds)) {
          issues.push({ message: sub.message, path: ["config", index, ...sub.path] });
        }
        if (isObject(child) && (child.id === undefined || child.id === null)) {
          issues.push({ message: "id is required", path: ["config", index, "id"] });
        }
      }
    }
  }
  return issues;
}

/** One change to the rows. A layer is a list of these, applied in order. */
export type Patch =
  | { readonly op: "insert"; readonly row: Row; readonly parent?: string }
  | { readonly op: "config"; readonly id: string; readonly config: Json }
  | { readonly op: "disabled"; readonly id: string; readonly disabled: boolean }
  | { readonly op: "inject"; readonly id: string; readonly inject: readonly string[] }
  | { readonly op: "intercept"; readonly id: string; readonly intercept: { readonly [service: string]: Json } };

/** A bundle, a city's patch, a person's patch: patches with the name they are reported under. */
export interface Layer {
  readonly source: string;
  readonly patches: readonly Patch[];
}

export interface Composition {
  /** The rows of the root, groups holding theirs. Fresh objects: the loader may change them. */
  readonly rows: Row[];
  /** For each row id, the layers that inserted it and then changed it, in order. */
  readonly sources: ReadonlyMap<string, readonly string[]>;
  /** Patches that named a row no layer had inserted. Reported, not fatal (dsh app-boot). */
  readonly warnings: readonly string[];
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Slot = { row: Mutable<Row> };

/** Stacks the layers on an empty list of rows. Throws ConfigError on anything the loader would reject. */
export function compose(layers: readonly Layer[]): Composition {
  const root: Mutable<Row>[] = [];
  const index = new Map<string, Slot>();
  const sources = new Map<string, string[]>();
  const warnings: string[] = [];

  for (const layer of layers) {
    for (const patch of layer.patches) {
      const where = `${layer.source}: ${patch.op}`;
      if (patch.op === "insert") {
        refuseExpressions(patch.row, where);
        sources.set(patch.row.id, [layer.source]);
        insert(patch.row, patch.parent);
        continue;
      }
      const slot = index.get(patch.id);
      if (!slot) {
        warnings.push(`${where} names no row ${patch.id}`);
        continue;
      }
      switch (patch.op) {
        case "config":
          refuseExpressions(patch.config, where);
          if (isGroupRow(slot.row)) throw new ConfigError(`${where}: ${patch.id} is a group; insert or change its rows instead`);
          slot.row.config = structuredClone(patch.config);
          break;
        case "disabled":
          slot.row.disabled = patch.disabled;
          break;
        case "inject":
          if (isGroupRow(slot.row)) throw new ConfigError(`${where}: ${patch.id} is a group; insert or change its rows instead`);
          slot.row.inject = [...patch.inject];
          break;
        case "intercept":
          refuseExpressions(patch.intercept, where);
          slot.row.intercept = structuredClone(patch.intercept);
          break;
        default:
          return unreachable(patch);
      }
      sources.get(patch.id)?.push(layer.source);
    }
  }

  for (const row of root) {
    const issues = validateRow(row, true);
    if (issues.length > 0) {
      const lines = issues.map((issue) => `${row.id}.${issue.path.map(String).join(".")}: ${issue.message}`);
      throw new ConfigError(`invalid rows:\n${lines.join("\n")}`);
    }
  }
  return { rows: root, sources, warnings };

  function insert(row: Row, parent: string | undefined): void {
    if (index.has(row.id)) throw new ConfigError(`row ${row.id} is inserted twice; change it with a config or disabled patch`);
    let siblings = root;
    if (parent !== undefined) {
      const group = index.get(parent)?.row;
      if (!group || !isGroupRow(group) || !Array.isArray(group.config)) {
        throw new ConfigError(`row ${row.id} goes into ${parent}, which is not a group`);
      }
      siblings = group.config as Mutable<Row>[];
    }
    const copy: Mutable<Row> = structuredClone(row) as Mutable<Row>;
    siblings.push(copy);
    remember(copy);
  }

  function remember(row: Mutable<Row>): void {
    index.set(row.id, { row });
    if (!isGroupRow(row) || !Array.isArray(row.config)) return;
    for (const child of row.config as Mutable<Row>[]) {
      if (!isObject(child)) throw new ConfigError(`invalid row in ${row.id}: entry must be an object`);
      if (index.has(child.id)) throw new ConfigError(`row ${child.id} is inserted twice`);
      sources.set(child.id, [...(sources.get(row.id) ?? [])]);
      remember(child);
    }
  }
}

/** Prints the composed rows with the layers each came from. */
export function dump(composition: Composition): string {
  const lines: string[] = [];
  const walk = (rows: readonly Row[], depth: number): void => {
    for (const row of rows) {
      const pad = "  ".repeat(depth);
      const from = composition.sources.get(row.id)?.join(" → ") ?? "?";
      const flags = row.disabled ? " (disabled)" : "";
      lines.push(`${pad}${row.id}  ${row.name}${flags}  ← ${from}`);
      if (isGroupRow(row) && Array.isArray(row.config)) {
        walk(row.config as Row[], depth + 1);
      } else if (row.config !== undefined) {
        lines.push(`${pad}  config ${JSON.stringify(row.config)}`);
      }
      if (row.inject !== undefined) lines.push(`${pad}  inject ${JSON.stringify(row.inject)}`);
      if (row.intercept !== undefined) lines.push(`${pad}  intercept ${JSON.stringify(row.intercept)}`);
    }
  };
  walk(composition.rows, 0);
  for (const warning of composition.warnings) lines.push(`warning: ${warning}`);
  return lines.join("\n");
}

/** Reads a layer from parsed JSON (a city's patch, a `--patch` file). Throws ConfigError on a wrong shape. */
export function parseLayer(value: unknown, where: string): Layer {
  if (!isObject(value) || typeof value.source !== "string" || !Array.isArray(value.patches)) {
    throw new ConfigError(`${where}: a layer is { "source": string, "patches": [...] }`);
  }
  const patches = value.patches.map((patch: unknown, i): Patch => {
    const at = `${where}: patches[${i}]`;
    if (!isObject(patch)) throw new ConfigError(`${at} is not an object`);
    switch (patch.op) {
      case "insert":
        if (!isObject(patch.row) || typeof patch.row.id !== "string" || typeof patch.row.name !== "string") {
          throw new ConfigError(`${at}: insert needs a row with an id and a name`);
        }
        if (patch.parent !== undefined && typeof patch.parent !== "string") throw new ConfigError(`${at}: parent is a row id`);
        return patch as Patch;
      case "config":
        if (typeof patch.id !== "string" || !("config" in patch)) throw new ConfigError(`${at}: config needs an id and a config`);
        return patch as Patch;
      case "disabled":
        if (typeof patch.id !== "string" || typeof patch.disabled !== "boolean")
          throw new ConfigError(`${at}: disabled needs an id and true or false`);
        return patch as Patch;
      case "inject":
        if (typeof patch.id !== "string" || !Array.isArray(patch.inject) || !patch.inject.every((item) => typeof item === "string")) {
          throw new ConfigError(`${at}: inject needs an id and an array of service names`);
        }
        return patch as Patch;
      case "intercept":
        if (typeof patch.id !== "string" || !isObject(patch.intercept)) throw new ConfigError(`${at}: intercept needs an id and an object`);
        return patch as Patch;
      default:
        throw new ConfigError(`${at}: op is insert, config, disabled, inject or intercept`);
    }
  });
  return { source: value.source, patches };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Rejects Cordis expression or raw-value wrappers in user-supplied configuration data. */
export function refuseExpressions(value: unknown, where: string, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) refuseExpressions(item, where, seen);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === "__jsExpr" || key === "__rawValue") {
      throw new ConfigError(`${where}: config holds data, not expressions (${key})`);
    }
    refuseExpressions(item, where, seen);
  }
}

function unreachable(value: never): never {
  throw new ConfigError(`unknown patch ${JSON.stringify(value)}`);
}
