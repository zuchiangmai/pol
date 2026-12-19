import { describe, expect, it } from "vitest";
import {
  ContextCacheTracker,
  DEFAULT_MODEL_MAX_TOKENS,
  effectiveContextWindow,
  effectiveOutputReserve,
  estimateTextTokens,
  expireToolResultNotice,
  LOCAL_PROMPT_CACHE_ENV,
  LOCAL_PROVIDER_ID,
  lowTextTokens,
  operatorMaxTokens,
  promptCacheDeclaredOff,
  providerContextPrefix,
  READ_TOOL_RESULT,
  REASONING_MODEL_MAX_TOKENS,
  readToolResult,
  reducedContextWindow,
  resolveCompletionMaxTokens,
  shortenToolResultPage,
  sliceWellFormed,
  TOOL_RESULT_BAD_OFFSET,
  TOOL_RESULT_UNAVAILABLE,
  ToolResultRecovery,
  textBoundary,
} from "../src/index.ts";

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

describe("ToolResultRecovery UTF-16 paging, bounds, redaction, and expiry", () => {
  it("pages through multi-kilobyte surrogate-pair text safely in 4 KB UTF-8 chunks", () => {
    expect(READ_TOOL_RESULT).toBe("read_tool_result");
    expect(readToolResult.name).toBe("read_tool_result");

    const recovery = new ToolResultRecovery(["my-secret-value"]);
    const chunk = "prefix-🧪🚀-";
    const original = `${chunk.repeat(600)} secret=my-secret-value`;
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
    expect(reconstructed).toBe(`${chunk.repeat(600)} secret=[redacted]`);

    const emojiStart = reconstructed.indexOf("🧪");
    expect(textBoundary(reconstructed, emojiStart + 1)).toBe(emojiStart);
    expect(sliceWellFormed("a🧪b", 2)).toBe("a");
    expect(JSON.parse(recovery.read({ id, offset: emojiStart + 1 })).error).toBe(
      TOOL_RESULT_BAD_OFFSET,
    );
    expect(JSON.parse(recovery.read({ id, offset: reconstructed.length })).error).toBe(
      TOOL_RESULT_BAD_OFFSET,
    );
    expect(JSON.parse(recovery.read({ id: "missing" })).error).toBe(TOOL_RESULT_UNAVAILABLE);

    const page0 = recovery.read({ id, offset: 0 });
    const shrunk = shortenToolResultPage(page0, 256);
    expect(shrunk).toBeDefined();
    expect(Buffer.byteLength(shrunk!, "utf8")).toBeLessThanOrEqual(256);
    const shrunkParsed = JSON.parse(shrunk!) as { text: string; nextOffset: number };
    expect(shrunkParsed.nextOffset).toBe(shrunkParsed.text.length);
  });

  it("enforces 1 MB per-result and 4 MB per-attempt UTF-8 limits and expires notices", () => {
    const recovery = new ToolResultRecovery();
    const overSingle = "🧪".repeat(250_001);
    recovery.offer("too-big", overSingle);
    expect(recovery.notice("too-big", overSingle)).toBeUndefined();

    const exactOneMb = "🧪".repeat(250_000);
    for (const callId of ["r1", "r2", "r3", "r4", "r5"]) {
      recovery.offer(callId, exactOneMb);
      recovery.notice(callId, exactOneMb);
    }
    const activeNotice = recovery.notice("r1");
    expect(activeNotice).toBeDefined();
    expect(recovery.notice("r4")).toBeDefined();
    expect(recovery.notice("r5")).toBeUndefined();

    const expired = expireToolResultNotice(`${activeNotice}\npreview`);
    expect(expired).toContain("now unavailable");
    expect(expired).toContain("\npreview");
    expect(expired).not.toContain("read_tool_result");
    expect(expireToolResultNotice("normal output")).toBe("normal output");
  });
});

describe("estimateTextTokens and runtime-limits token budgeting", () => {
  it("estimates text tokens conservatively across prose, identifiers, and non-Latin text", () => {
    expect(lowTextTokens("hello world")).toBe(2);
    expect(estimateTextTokens("hello world")).toBeGreaterThan(0);
    expect(estimateTextTokens("camelCaseId123")).toBeGreaterThan(estimateTextTokens("plainwords"));
    expect(estimateTextTokens("中文测试🧪")).toBeGreaterThan(4);
  });

  it("computes context window caps, output reserves, and reasoning completion limits", () => {
    expect(REASONING_MODEL_MAX_TOKENS).toBe(32_768);
    expect(DEFAULT_MODEL_MAX_TOKENS).toBe(4_096);
    expect(effectiveContextWindow(128_000)).toBe(128_000);
    expect(effectiveContextWindow(128_000, 64_000)).toBe(64_000);
    expect(effectiveOutputReserve(128_000, 32_768)).toBe(32_000);
    expect(effectiveOutputReserve(8_000, 4_096)).toBe(2_000);
    expect(resolveCompletionMaxTokens(undefined, undefined, undefined, false)).toBe(4_096);
    expect(resolveCompletionMaxTokens(undefined, undefined, undefined, true)).toBe(32_768);
    expect(resolveCompletionMaxTokens(16_384, undefined, undefined, true, 32_000)).toBe(8_000);
    expect(reducedContextWindow(2_048, 262_144)).toBe(1_740);
    expect(reducedContextWindow(2_048, 1_740)).toBeUndefined();
    expect(operatorMaxTokens({ provider: "openai", maxTokens: 8_192 })).toBeUndefined();
    expect(promptCacheDeclaredOff(LOCAL_PROVIDER_ID, { [LOCAL_PROMPT_CACHE_ENV]: "off" })).toBe(true);
    expect(promptCacheDeclaredOff("openai", { [LOCAL_PROMPT_CACHE_ENV]: "off" })).toBe(false);
  });
});

describe("ContextCacheTracker O(N) prefix prediction and reuse observation", () => {
  it("predicts warm hits for matching & extended prefixes and observes cacheReadTokens", () => {
    let clock = 1_000;
    const tracker = new ContextCacheTracker(() => clock, 4);
    const capabilities = {
      scope: "connection" as const,
      retentionMs: 60_000,
      minimumTokens: 1_024,
      retentionMode: "short" as const,
    };

    const baseMessages = Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `turn-${i}`,
    }));
    const req1 = tracker.stamp({
      accountScope: "acct-1",
      connectionId: "conn-1",
      modelId: "claude-sonnet",
      prefix: providerContextPrefix("sys", [], baseMessages),
      prefixTokens: 2_000,
      capabilities,
    });

    expect(tracker.predict(req1)).toBe("likely-cold");
    expect(tracker.record(req1, 0)).toEqual({ observedReuse: false });
    expect(tracker.predict(req1)).toBe("likely-warm");

    clock += 10_000;
    const extendedReq = tracker.stamp({
      ...req1,
      prefix: providerContextPrefix("sys", [], [
        ...baseMessages,
        { role: "user", content: "follow-up 1" },
        { role: "assistant", content: "reply 1" },
      ]),
      prefixTokens: 2_400,
    });
    expect(tracker.predict(extendedReq)).toBe("likely-warm");
    expect(tracker.record(extendedReq, 1_900)).toEqual({ observedReuse: true });
    expect(tracker.record(extendedReq, null)).toEqual({ observedReuse: null });

    expect(tracker.predict({ ...extendedReq, prefixTokens: 512 })).toBe("likely-cold");
    expect(
      tracker.predict({ ...extendedReq, capabilities: { ...capabilities, retentionMode: "none" } }),
    ).toBe("likely-cold");
    expect(tracker.predict({ ...extendedReq, capabilities: { scope: "connection" } })).toBe(
      "unknown",
    );

    clock += 60_000;
    expect(tracker.predict(extendedReq)).toBe("likely-cold");
  });
});
