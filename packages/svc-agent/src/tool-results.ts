import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asArray, asObject } from "@pol/svc-kit";

const TOOL_PREVIEW_BYTES = 16 * 1024;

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

export function boundCliToolOutput(opts: {
  readonly toolName: string;
  readonly text: string;
  readonly cwd?: string;
}): { readonly text: string; readonly spilledPath?: string } | undefined {
  if (Buffer.byteLength(opts.text, "utf8") <= TOOL_PREVIEW_BYTES) return undefined;
  let spilledPath: string | undefined;
  if (opts.cwd) {
    const tmpDir = join(opts.cwd, ".pol-tmp");
    mkdirSync(tmpDir, { recursive: true });
    spilledPath = join(tmpDir, `tool-${opts.toolName}-${randomUUID().slice(0, 8)}.log`);
    writeFileSync(spilledPath, opts.text, "utf8");
  }
  const slice = Buffer.from(opts.text, "utf8").subarray(0, TOOL_PREVIEW_BYTES).toString("utf8");
  const suffix = spilledPath
    ? `\n...[truncated; full output saved to ${spilledPath}]`
    : "\n...[truncated; narrow the query or read smaller ranges]";
  return {
    text: `${slice}${suffix}`,
    ...(spilledPath ? { spilledPath } : {}),
  };
}
