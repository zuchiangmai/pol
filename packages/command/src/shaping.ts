export interface ShapingOptions {
  readonly fields?: readonly string[];
  readonly maxItems?: number;
  readonly cursor?: number;
}

interface TruncatedArrayInfo {
  readonly shown: number;
  readonly total: number;
}

export interface ShapingMeta {
  readonly fields?: readonly string[];
  readonly maxItems?: number;
  readonly cursor?: number;
  readonly nextCursor?: string;
  readonly truncated?: boolean;
  readonly truncatedArrays?: Readonly<Record<string, TruncatedArrayInfo>>;
}

interface ShapedResult {
  readonly data: unknown;
  readonly meta?: ShapingMeta;
}

/** Returns true when `value` contains disallowed ASCII control characters. */
export function containsControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x08) || (code >= 0x0b && code <= 0x1f) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Parses and validates a comma-separated `--fields` projection flag. */
export function parseFieldsFlag(raw: string): readonly string[] {
  if (containsControlChar(raw)) {
    throw new Error("--fields contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new Error("--fields requires at least one field name");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim();
    if (part === "") {
      throw new Error("--fields contains an empty field name");
    }
    const segments = part.split(".");
    for (const seg of segments) {
      if (seg === "" || /\s/.test(seg)) {
        throw new Error(`--fields contains invalid field path "${part}"`);
      }
    }
    if (!seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  return out;
}

/** Parses and validates a positive integer `--max-items` flag. */
export function parseMaxItemsFlag(raw: string): number {
  if (containsControlChar(raw)) {
    throw new Error("--max-items contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error("--max-items expects a positive integer");
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error("--max-items expects a positive integer");
  }
  return parsed;
}

/** Parses and validates a non-negative integer `--cursor` offset flag. */
export function parseCursorFlag(raw: string): number {
  if (containsControlChar(raw)) {
    throw new Error("--cursor contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error("--cursor expects a non-negative integer");
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("--cursor expects a non-negative integer");
  }
  return parsed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function sliceValue(
  value: unknown,
  offset: number,
  maxItems: number | undefined,
  prefix: string,
  truncatedArrays: Record<string, TruncatedArrayInfo>,
  state: { hasMore: boolean },
): unknown {
  if (Array.isArray(value)) {
    const total = value.length;
    const end = maxItems !== undefined ? offset + maxItems : undefined;
    if (offset > 0 || (maxItems !== undefined && total > maxItems)) {
      const sliced = value.slice(offset, end);
      if (maxItems !== undefined && offset + maxItems < total) {
        state.hasMore = true;
      }
      if (sliced.length < total) {
        truncatedArrays[prefix === "" ? "$" : prefix] = { shown: sliced.length, total };
        return sliced;
      }
      return value;
    }
    return value;
  }
  if (!isPlainObject(value)) return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = prefix === "" ? key : `${prefix}.${key}`;
    const nextVal = sliceValue(entry, offset, maxItems, nextPath, truncatedArrays, state);
    if (nextVal !== entry) changed = true;
    out[key] = nextVal;
  }
  return changed ? out : value;
}

function hasPath(obj: Record<string, unknown>, parts: readonly string[]): boolean {
  let cur: unknown = obj;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (Array.isArray(cur)) {
      const rest = parts.slice(i);
      return cur.some((item) => isPlainObject(item) && hasPath(item, rest));
    }
    if (!isPlainObject(cur) || !Object.hasOwn(cur, part)) return false;
    cur = cur[part];
  }
  return true;
}

type Path = readonly string[];

function project(value: unknown, paths: readonly Path[]): unknown {
  if (paths.some((path) => path.length === 0)) return value;
  if (Array.isArray(value)) return value.map((item) => project(item, paths));
  if (!isPlainObject(value)) return value;
  const grouped = new Map<string, Path[]>();
  for (const [key, ...rest] of paths) {
    if (key === undefined || !Object.hasOwn(value, key)) continue;
    const children = grouped.get(key) ?? [];
    children.push(rest);
    grouped.set(key, children);
  }
  return Object.fromEntries(Array.from(grouped, ([key, children]) => [key, project(value[key], children)]));
}

const pagingFields = new Set(["count", "total", "cursor", "nextCursor", "prevCursor", "hasMore", "limit", "offset", "snapshot"]);

function applyFields(data: unknown, fields: readonly string[]): unknown {
  const paths = fields.map((path) => path.split("."));
  if (!isPlainObject(data)) return project(data, paths);

  const selected = paths.filter(([key]) => key !== undefined && Object.hasOwn(data, key));
  const short = paths.filter(([key]) => key !== undefined && !Object.hasOwn(data, key));
  let rowsSelected = selected.some(([key, sub]) => key !== undefined && sub !== undefined && Array.isArray(data[key]));
  for (const [key, items] of Object.entries(data)) {
    if (!Array.isArray(items) || short.length === 0) continue;
    if (items.length === 0 || items.some((item) => isPlainObject(item) && short.some((path) => hasPath(item, path)))) {
      for (const path of short) selected.push([key, ...path]);
      rowsSelected = true;
    }
  }
  if (rowsSelected && short.length === paths.length) {
    const projected = project(data, selected);
    return isPlainObject(projected) ? { ...data, ...projected } : projected;
  }
  if (rowsSelected && selected.every(([key]) => key !== undefined && Array.isArray(data[key]))) {
    for (const [key, value] of Object.entries(data)) {
      if (pagingFields.has(key) && (value === null || typeof value !== "object")) selected.push([key]);
    }
  }
  return project(data, selected);
}

/** Truncates nested arrays and projects requested field paths on output data. */
export function shapeOutputData(data: unknown, opts: ShapingOptions): ShapedResult {
  const fields = opts.fields && opts.fields.length > 0 ? opts.fields : undefined;
  const maxItems = opts.maxItems;
  const cursor = opts.cursor;
  if (fields === undefined && maxItems === undefined && cursor === undefined) {
    return { data };
  }

  let current = data;
  const truncatedArrays: Record<string, TruncatedArrayInfo> = {};
  const state = { hasMore: false };
  const offset = cursor ?? 0;
  if (maxItems !== undefined || cursor !== undefined) {
    current = sliceValue(current, offset, maxItems, "", truncatedArrays, state);
  }
  if (fields !== undefined) {
    current = applyFields(current, fields);
  }
  const hasTruncation = Object.keys(truncatedArrays).length > 0;
  const nextCursor = state.hasMore && maxItems !== undefined ? String(offset + maxItems) : undefined;
  const meta: ShapingMeta = {
    ...(fields !== undefined ? { fields } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(hasTruncation ? { truncated: true, truncatedArrays } : {}),
  };
  return { data: current, meta };
}
