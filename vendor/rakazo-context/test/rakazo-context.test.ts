import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MODEL_MAX_TOKENS,
  effectiveContextWindow,
  effectiveOutputReserve,
  operatorMaxTokens,
  READ_TOOL_RESULT,
  REASONING_MODEL_MAX_TOKENS,
  readToolResult,
  resolveCompletionMaxTokens,
  TOOL_RESULT_UNAVAILABLE,
  ToolResultRecovery,
} from "../src/index.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

describe("ToolResultRecovery UTF-16 paging, bounds, and redaction", () => {
  it("pages through multi-kilobyte surrogate-pair text safely in 4 KB UTF-8 chunks and redacts secrets", () => {
    expect(READ_TOOL_RESULT).toBe("read_tool_result");
    expect(readToolResult.name).toBe("read_tool_result");
    expect(readToolResult.description).not.toContain("Rakazo");

    const recovery = new ToolResultRecovery(["my-secret-value"]);
    const chunk = "prefix-🧪🚀-";
    const original = `${chunk.repeat(600)} secret=my-secret-value Bearer tok_abc123 {"apiKey":"k1","nextPageToken":"p2"}`;
    recovery.offer("call-emoji", original);
    const notice = recovery.notice("call-emoji", original);
    expect(notice).toBeDefined();
    const id = /id "([^"]+)"/.exec(notice ?? "")?.[1];
    expect(id).toBeDefined();

    let offset: number | undefined = 0;
    let reconstructed = "";
    let pageCount = 0;
    while (offset !== undefined) {
      const raw = recovery.read({ id, offset });
      expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(4_096);
      const parsed = JSON.parse(raw) as {
        untrusted: boolean;
        text: string;
        offset: number;
        nextOffset?: number;
      };
      expect(parsed.untrusted).toBe(true);
      expect(parsed.offset).toBe(offset);
      expect(isWellFormedUtf16(parsed.text)).toBe(true);
      reconstructed += parsed.text;
      offset = parsed.nextOffset;
      pageCount += 1;
      expect(pageCount).toBeLessThan(20);
    }

    expect(pageCount).toBeGreaterThan(2);
    expect(reconstructed).toBe(
      `${chunk.repeat(600)} secret=[redacted] Bearer [redacted] {"apiKey":"[redacted]","nextPageToken":"p2"}`,
    );

    const emojiStart = reconstructed.indexOf("🧪");
    expect(JSON.parse(recovery.read({ id, offset: emojiStart + 1 })).error).toContain("Invalid offset");
    expect(JSON.parse(recovery.read({ id, offset: reconstructed.length })).error).toContain("Invalid offset");
    expect(JSON.parse(recovery.read({ id: "missing" })).error).toBe(TOOL_RESULT_UNAVAILABLE);
  });

  it("enforces 1 MB per-result and 4 MB per-attempt UTF-8 limits", () => {
    const recovery = new ToolResultRecovery();
    const overSingle = "🧪".repeat(250_001);
    recovery.offer("too-big", overSingle);
    expect(recovery.notice("too-big", overSingle)).toBeUndefined();

    const exactOneMb = "🧪".repeat(250_000);
    for (const callId of ["r1", "r2", "r3", "r4", "r5"]) {
      recovery.offer(callId, exactOneMb);
      recovery.notice(callId, exactOneMb);
    }
    expect(recovery.notice("r1")).toBeDefined();
    expect(recovery.notice("r4")).toBeDefined();
    expect(recovery.notice("r5")).toBeUndefined();
  });
});

describe("runtime-limits token budgeting", () => {
  it("computes context window caps, output reserves, operator overrides, and reasoning completion limits", () => {
    expect(REASONING_MODEL_MAX_TOKENS).toBe(32_768);
    expect(DEFAULT_MODEL_MAX_TOKENS).toBe(4_096);
    expect(effectiveContextWindow(128_000)).toBe(128_000);
    expect(effectiveContextWindow(128_000, 64_000)).toBe(64_000);
    expect(effectiveOutputReserve(128_000, 32_768)).toBe(32_000);
    expect(effectiveOutputReserve(8_000, 4_096)).toBe(2_000);
    expect(resolveCompletionMaxTokens(undefined, undefined, undefined, false)).toBe(4_096);
    expect(resolveCompletionMaxTokens(undefined, undefined, undefined, true)).toBe(32_768);
    expect(resolveCompletionMaxTokens(16_384, undefined, undefined, true, 32_000)).toBe(8_000);
    expect(resolveCompletionMaxTokens(undefined, 6_000, 5_000, false)).toBe(5_000);
    expect(resolveCompletionMaxTokens(undefined, undefined, undefined, false, undefined, 12_000)).toBe(12_000);
    expect(operatorMaxTokens({ provider: "openai", maxTokens: 8_192 })).toBeUndefined();
    expect(operatorMaxTokens({ provider: "local", maxTokens: 8_192 })).toBeUndefined();
    vi.stubEnv("RAKAZO_LOCAL_MAX_TOKENS", "1");
    expect(operatorMaxTokens({ provider: "local", maxTokens: 8_192 })).toBe(8_192);
  });
});
