/** Options for output field projection and array truncation. */
export interface ShapingOptions {
  readonly fields?: readonly string[];
  readonly maxItems?: number;
}

interface TruncatedArrayInfo {
  readonly shown: number;
  readonly total: number;
}

/** Metadata describing applied output projection and truncation. */
export interface ShapingMeta {
  readonly fields?: readonly string[];
  readonly maxItems?: number;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function truncateValue(value: unknown, maxItems: number, prefix: string, truncatedArrays: Record<string, TruncatedArrayInfo>): unknown {
  if (Array.isArray(value)) {
    if (value.length > maxItems) {
      truncatedArrays[prefix === "" ? "$" : prefix] = { shown: maxItems, total: value.length };
      return value.slice(0, maxItems);
    }
    return value;
  }
  if (!isPlainObject(value)) return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = prefix === "" ? key : `${prefix}.${key}`;
    const nextVal = truncateValue(entry, maxItems, nextPath, truncatedArrays);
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
  if (fields === undefined && maxItems === undefined) {
    return { data };
  }

  let current = data;
  const truncatedArrays: Record<string, TruncatedArrayInfo> = {};
  if (maxItems !== undefined) {
    current = truncateValue(current, maxItems, "", truncatedArrays);
  }
  if (fields !== undefined) {
    current = applyFields(current, fields);
  }
  const hasTruncation = Object.keys(truncatedArrays).length > 0;
  const meta: ShapingMeta = {
    ...(fields !== undefined ? { fields } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(hasTruncation ? { truncated: true, truncatedArrays } : {}),
  };
  return { data: current, meta };
}
