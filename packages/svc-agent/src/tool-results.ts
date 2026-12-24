import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asArray, asObject } from "@pol/svc-kit";
import { redactSecrets, sanitizeSensitiveText } from "rakazo-context/errors";

const TOOL_PREVIEW_BYTES = 16 * 1024;
const MIN_TOOL_PREVIEW_BYTES = 128;
const CONTROL_KEY_RE = /(?:id|cursor|token|url|path|name|status|type|query)$/i;
const ENCODED_DATA_RE = /^(?:data:[^;,]+;base64,)?[A-Za-z0-9+/_-]{129,}={0,2}$/;
const SHORT_LEAF_CHARS = 128;
const KEPT_LEAF_BYTES = 64;
const ENCODED_OMITTED_MARKER = "[encoded data omitted]";
const TEXT_OMITTED_MARKER = "[omitted]";
const CREDENTIAL_STRING_FIELD = /("([\w.-]+)"\s*:\s*)"(?:[^"\\]|\\.)*"/g;
const CREDENTIAL_FIELD_NAME = /api[._-]?key|token|password|passwd|secret|authorization|credential/i;
const PAGINATION_TOKEN_NAME = /^(?:next[._-]?)?page[._-]?token$/i;

export function redactRuntimeSecrets(text: string, secrets: readonly string[]): string {
  const expanded = secrets.flatMap((secret) => (secret ? [secret, JSON.stringify(secret).slice(1, -1)] : []));
  return redactSecrets(text, expanded);
}

export function redactKeptToolText(text: string, secrets: readonly string[]): string {
  return sanitizeSensitiveText(redactRuntimeSecrets(text, secrets)).replace(
    CREDENTIAL_STRING_FIELD,
    (field, prefix: string, name: string) =>
      CREDENTIAL_FIELD_NAME.test(name) && !PAGINATION_TOKEN_NAME.test(name) ? `${prefix}"[redacted]"` : field,
  );
}

export interface ToolOutputShortenInfo {
  readonly toolName: string;
  readonly fullText: string;
  readonly shortenedText: string;
}

interface BoundCliToolOutputOptions {
  readonly toolName: string;
  readonly text: string;
  readonly cwd?: string;
  readonly maxBytes?: number;
  readonly onShorten?: (info: ToolOutputShortenInfo) => string | undefined;
}

interface BoundCliToolOutputResult {
  readonly text: string;
  readonly spilledPath?: string;
}

interface StringLeaf {
  readonly parent: Record<string, unknown> | unknown[];
  readonly key: string | number;
  readonly depth: number;
  readonly original: string;
  readonly originalBytes: number;
}

interface ArrayNode {
  readonly array: unknown[];
  readonly depth: number;
}

function utf8CodePointBytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const charBytes = utf8CodePointBytes(codePoint);
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return text.slice(0, index);
}

function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let index = text.length;
  while (index > 0) {
    let nextIndex = index - 1;
    const code = text.charCodeAt(nextIndex);
    let codePoint = code;
    if (code >= 0xdc00 && code <= 0xdfff && nextIndex > 0) {
      const high = text.charCodeAt(nextIndex - 1);
      if (high >= 0xd800 && high <= 0xdbff) {
        nextIndex -= 1;
        codePoint = text.codePointAt(nextIndex) ?? code;
      }
    }
    const charBytes = utf8CodePointBytes(codePoint);
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    index = nextIndex;
  }
  return text.slice(index);
}

function shortenPlainTextByBytes(text: string, maxBytes: number, marker: string): string {
  const markerBlock = `\n${marker}\n`;
  const markerBytes = Buffer.byteLength(markerBlock, "utf8");
  if (maxBytes <= markerBytes) {
    return sliceUtf8Head(marker, maxBytes);
  }
  const contentBudget = maxBytes - markerBytes;
  const headBudget = Math.ceil(contentBudget / 2);
  const tailBudget = Math.floor(contentBudget / 2);
  return `${sliceUtf8Head(text, headBudget)}${markerBlock}${sliceUtf8Tail(text, tailBudget)}`;
}

function cutMiddleByBytes(text: string, keepBytes: number, marker: string): string | undefined {
  const markerBlock = `\n${marker}\n`;
  const markerBytes = Buffer.byteLength(markerBlock, "utf8");
  if (Buffer.byteLength(text, "utf8") <= keepBytes + markerBytes) return undefined;
  const head = sliceUtf8Head(text, Math.ceil(keepBytes / 2));
  const tail = sliceUtf8Tail(text, Math.floor(keepBytes / 2));
  return `${head}${markerBlock}${tail}`;
}

function evenKeepBytes(sizes: readonly number[], neededBytes: number, markerCostBytes: number): number {
  let total = 0;
  for (let count = 1; count <= sizes.length; count++) {
    const size = sizes[count - 1];
    if (size === undefined) break;
    total += size;
    const keep = Math.floor((total - neededBytes) / count) - markerCostBytes;
    const next = sizes[count];
    if (next === undefined || keep >= next - markerCostBytes) {
      return Math.max(KEPT_LEAF_BYTES, Math.min(keep, sizes[0] ?? KEPT_LEAF_BYTES));
    }
  }
  return KEPT_LEAF_BYTES;
}

function tryParseJsonContainer(text: string): Record<string, unknown> | unknown[] | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object") {
      return parsed as Record<string, unknown> | unknown[];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function collectNodes(
  root: Record<string, unknown>,
  includeShortStrings: boolean,
): {
  readonly leaves: StringLeaf[];
  readonly arrays: ArrayNode[];
} {
  const leaves: StringLeaf[] = [];
  const arrays: ArrayNode[] = [];
  const visit = (value: unknown, depth: number) => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      if (value.length > 0) arrays.push({ array: value, depth });
      for (let i = 0; i < value.length; i++) {
        const child = value[i];
        if (typeof child === "string") {
          if (includeShortStrings || child.length > SHORT_LEAF_CHARS) {
            leaves.push({
              parent: value,
              key: i,
              depth: depth + 1,
              original: child,
              originalBytes: Buffer.byteLength(child, "utf8"),
            });
          }
        } else if (child !== null && typeof child === "object") {
          visit(child, depth + 1);
        }
      }
      return;
    }
    const obj = value as Record<string, unknown>;
    for (const [key, child] of Object.entries(obj)) {
      if (depth === 0 && (key === "contextTruncated" || key === "spilledPath")) continue;
      if (typeof child === "string") {
        if (!CONTROL_KEY_RE.test(key) && (includeShortStrings || child.length > SHORT_LEAF_CHARS)) {
          leaves.push({
            parent: obj,
            key,
            depth: depth + 1,
            original: child,
            originalBytes: Buffer.byteLength(child, "utf8"),
          });
        }
      } else if (child !== null && typeof child === "object") {
        visit(child, depth + 1);
      }
    }
  };
  visit(root, 0);
  return { leaves, arrays };
}

function makeOmittedArrayElement(sample: unknown, omittedCount: number): unknown {
  if (sample !== null && typeof sample === "object" && !Array.isArray(sample)) {
    return { contextTruncated: true, omittedItems: omittedCount };
  }
  return `...[${omittedCount} items omitted]`;
}

function applyArrayCap(entries: readonly { readonly array: unknown[]; readonly original: readonly unknown[] }[], cap: number): void {
  for (const entry of entries) {
    entry.array.length = 0;
    if (entry.original.length <= cap) {
      entry.array.push(...entry.original);
    } else {
      entry.array.push(...entry.original.slice(0, cap), makeOmittedArrayElement(entry.original[0], entry.original.length - cap));
    }
  }
}

function shortenJsonOutput(text: string, maxBytes: number, spilledPath?: string): string | undefined {
  const parsed = tryParseJsonContainer(text);
  if (!parsed) return undefined;

  const root: Record<string, unknown> = Array.isArray(parsed)
    ? { items: parsed, contextTruncated: true, ...(spilledPath ? { spilledPath } : {}) }
    : { ...parsed, contextTruncated: true, ...(spilledPath ? { spilledPath } : {}) };

  let serialized = JSON.stringify(root);
  let currentBytes = Buffer.byteLength(serialized, "utf8");
  if (currentBytes <= maxBytes) return serialized;

  const { leaves, arrays } = collectNodes(root, false);

  const writeLeaf = (leaf: StringLeaf, nextValue: string) => {
    const target = leaf.parent as Record<string | number, unknown>;
    const current = target[leaf.key];
    if (typeof current !== "string" || current === nextValue) return;
    currentBytes += Buffer.byteLength(JSON.stringify(nextValue), "utf8") - Buffer.byteLength(JSON.stringify(current), "utf8");
    target[leaf.key] = nextValue;
  };

  const encodedSet = new Set(leaves.filter((leaf) => ENCODED_DATA_RE.test(leaf.original)));
  const encodedSorted = [...encodedSet].sort((a, b) => b.originalBytes - a.originalBytes);
  for (const leaf of encodedSorted) {
    if (currentBytes <= maxBytes) break;
    writeLeaf(leaf, ENCODED_OMITTED_MARKER);
  }

  if (currentBytes > maxBytes) {
    const readable = leaves.filter((leaf) => !encodedSet.has(leaf));
    const depths = [...new Set(readable.map((leaf) => leaf.depth))].sort((a, b) => b - a);
    const markerBlockBytes = Buffer.byteLength(`\n${TEXT_OMITTED_MARKER}\n`, "utf8");
    for (const depth of depths) {
      if (currentBytes <= maxBytes) break;
      const tier = readable.filter((leaf) => leaf.depth === depth).sort((a, b) => b.originalBytes - a.originalBytes);
      let previousKeep: number | undefined;
      for (let attempt = 0; attempt < 8 && currentBytes > maxBytes; attempt++) {
        const savedBytes = tier.reduce((total, leaf) => {
          const cur = (leaf.parent as Record<string | number, unknown>)[leaf.key];
          return total + leaf.originalBytes - (typeof cur === "string" ? Buffer.byteLength(cur, "utf8") : 0);
        }, 0);
        const keepBytes = evenKeepBytes(
          tier.map((leaf) => leaf.originalBytes),
          savedBytes + (currentBytes - maxBytes),
          markerBlockBytes,
        );
        if (keepBytes === previousKeep) break;
        previousKeep = keepBytes;
        for (const leaf of tier) {
          writeLeaf(leaf, cutMiddleByBytes(leaf.original, keepBytes, TEXT_OMITTED_MARKER) ?? leaf.original);
        }
      }
    }
  }

  let arraysTrimmed = false;
  if (currentBytes > maxBytes && arrays.length > 0) {
    const arrayDepths = [...new Set(arrays.map((node) => node.depth))].sort((a, b) => b - a);
    for (const depth of arrayDepths) {
      serialized = JSON.stringify(root);
      currentBytes = Buffer.byteLength(serialized, "utf8");
      if (currentBytes <= maxBytes) break;
      const tier = arrays
        .filter((node) => node.depth === depth && node.array.length > 0)
        .map((node) => ({ array: node.array, original: [...node.array] }));
      if (tier.length === 0) continue;
      const maxLen = tier.reduce((best, entry) => Math.max(best, entry.original.length), 0);
      arraysTrimmed = true;
      applyArrayCap(tier, 0);
      serialized = JSON.stringify(root);
      currentBytes = Buffer.byteLength(serialized, "utf8");
      if (currentBytes > maxBytes) continue;
      let low = 0;
      let high = maxLen - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        applyArrayCap(tier, mid);
        const midBytes = Buffer.byteLength(JSON.stringify(root), "utf8");
        if (midBytes <= maxBytes) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      applyArrayCap(tier, low);
      serialized = JSON.stringify(root);
      currentBytes = Buffer.byteLength(serialized, "utf8");
      if (currentBytes <= maxBytes) break;
    }
  }

  if (currentBytes > maxBytes) {
    const remainingLeaves = (arraysTrimmed ? collectNodes(root, true).leaves : leaves).sort(
      (a, b) => b.depth - a.depth || b.originalBytes - a.originalBytes,
    );
    serialized = JSON.stringify(root);
    currentBytes = Buffer.byteLength(serialized, "utf8");
    for (const leaf of remainingLeaves) {
      if (currentBytes <= maxBytes) break;
      if (leaf.originalBytes <= TEXT_OMITTED_MARKER.length) continue;
      writeLeaf(leaf, TEXT_OMITTED_MARKER);
    }
  }

  serialized = JSON.stringify(root);
  if (Buffer.byteLength(serialized, "utf8") <= maxBytes) {
    return serialized;
  }
  return undefined;
}

export function searchIndex(value: unknown): unknown {
  const result = asObject(value);
  const records = asArray(result?.records);
  if (!records) return value;
  const metadata = (row: unknown) => {
    const record = asObject(row);
    if (!record) return row;
    const { body, ...fields } = record;
    const info = asObject(body);
    const title = typeof info?.title === "string" ? info.title : undefined;
    const kind = typeof info?.kind === "string" ? info.kind : undefined;
    return { ...fields, title, kind };
  };
  const output = { ...result, records: records.map((row) => (asObject(row)?.type === "arc/item" ? metadata(row) : row)) };
  if (Buffer.byteLength(JSON.stringify(output)) <= TOOL_PREVIEW_BYTES) return output;
  const page = { ...result, records: records.map(metadata) };
  if (Buffer.byteLength(JSON.stringify(page)) <= TOOL_PREVIEW_BYTES) return page;
  return { truncated: true, hint: "Repeat this search with the same cursor and a smaller limit or narrower filters." };
}

export function boundCliToolOutput(opts: BoundCliToolOutputOptions): BoundCliToolOutputResult | undefined {
  const maxBytes =
    opts.maxBytes !== undefined && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
      ? Math.max(MIN_TOOL_PREVIEW_BYTES, Math.trunc(opts.maxBytes))
      : TOOL_PREVIEW_BYTES;
  if (Buffer.byteLength(opts.text, "utf8") <= maxBytes) return undefined;
  let spilledPath: string | undefined;
  if (opts.cwd) {
    const tmpDir = join(opts.cwd, ".pol-tmp");
    mkdirSync(tmpDir, { recursive: true });
    spilledPath = join(tmpDir, `tool-${opts.toolName}-${randomUUID().slice(0, 8)}.log`);
    writeFileSync(spilledPath, opts.text, "utf8");
  }
  const plainMarker = spilledPath
    ? `...[truncated; full output saved to ${spilledPath}]`
    : "...[truncated; narrow the query or read smaller ranges]";
  const shortenedText = shortenJsonOutput(opts.text, maxBytes, spilledPath) ?? shortenPlainTextByBytes(opts.text, maxBytes, plainMarker);
  const notice = opts.onShorten?.({
    toolName: opts.toolName,
    fullText: opts.text,
    shortenedText,
  });
  const cleanNotice = notice?.trimEnd();
  const text = cleanNotice ? `${cleanNotice}\n${shortenedText}` : shortenedText;
  return {
    text,
    ...(spilledPath ? { spilledPath } : {}),
  };
}
