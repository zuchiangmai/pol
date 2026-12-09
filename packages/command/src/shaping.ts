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

function extractPath(obj: Record<string, unknown>, parts: readonly string[]): { readonly found: boolean; readonly value?: unknown } {
  let cur: unknown = obj;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (Array.isArray(cur)) {
      const rest = parts.slice(i);
      const mapped = cur.map((item) => (isPlainObject(item) ? projectObject(item, [rest.join(".")]) : item));
      return { found: true, value: mapped };
    }
    if (!isPlainObject(cur) || !Object.hasOwn(cur, part)) return { found: false };
    cur = cur[part];
  }
  return { found: true, value: cur };
}

function assignNested(target: Record<string, unknown>, parts: readonly string[], value: unknown): void {
  let cur = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i] ?? "";
    const existing = cur[part];
    if (isPlainObject(existing)) {
      cur = existing;
    } else {
      const next: Record<string, unknown> = {};
      cur[part] = next;
      cur = next;
    }
  }
  const leaf = parts[parts.length - 1];
  if (leaf !== undefined) {
    cur[leaf] = value;
  }
}

function projectObject(obj: Record<string, unknown>, fieldPaths: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const path of fieldPaths) {
    const parts = path.split(".");
    const extracted = extractPath(obj, parts);
    if (extracted.found) {
      assignNested(out, parts, extracted.value);
    }
  }
  return out;
}

function objectMatchesAnyField(obj: Record<string, unknown>, parsedPaths: readonly (readonly string[])[]): boolean {
  return parsedPaths.some((parts) => hasPath(obj, parts));
}

function applyFields(data: unknown, fields: readonly string[]): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => (isPlainObject(item) ? projectObject(item, fields) : item));
  }
  if (!isPlainObject(data)) return data;

  const parsedPaths = fields.map((path) => path.split("."));
  const matchedArrayKeys = new Set<string>();
  let hasEmptyArray = false;
  let hasUnmatchedObjectArray = false;

  for (const [key, val] of Object.entries(data)) {
    if (!Array.isArray(val)) continue;
    if (val.length === 0) {
      hasEmptyArray = true;
      continue;
    }
    const objItems = val.filter(isPlainObject);
    if (objItems.length === 0) continue;
    if (objItems.some((item) => objectMatchesAnyField(item, parsedPaths))) {
      matchedArrayKeys.add(key);
    } else {
      hasUnmatchedObjectArray = true;
    }
  }

  const matchedTopKeys = new Set<string>();
  for (const parts of parsedPaths) {
    const rootKey = parts[0];
    if (rootKey !== undefined && Object.hasOwn(data, rootKey) && hasPath(data, parts)) {
      matchedTopKeys.add(rootKey);
    }
  }

  if (matchedArrayKeys.size > 0) {
    const explicitTopNonArray = new Set<string>();
    let explicitTopArray = false;
    for (const key of matchedTopKeys) {
      if (matchedArrayKeys.has(key)) explicitTopArray = true;
      else explicitTopNonArray.add(key);
    }
    if (explicitTopNonArray.size === 0 && !explicitTopArray) {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(data)) {
        if (matchedArrayKeys.has(key) && Array.isArray(val)) {
          out[key] = val.map((item) => (isPlainObject(item) ? projectObject(item, fields) : item));
        } else {
          out[key] = val;
        }
      }
      return out;
    }
    const topProjected = projectObject(data, fields);
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(data)) {
      if (matchedArrayKeys.has(key) && Array.isArray(val)) {
        out[key] = val.map((item) => (isPlainObject(item) ? projectObject(item, fields) : item));
      } else if (Object.hasOwn(topProjected, key)) {
        out[key] = topProjected[key];
      }
    }
    return out;
  }

  if (matchedTopKeys.size === 0 && hasEmptyArray && !hasUnmatchedObjectArray) {
    return data;
  }

  return projectObject(data, fields);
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
