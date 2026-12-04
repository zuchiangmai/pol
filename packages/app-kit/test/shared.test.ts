import { afterEach, describe, expect, test, vi } from "vitest";
import { backTo, cleanLine, EVENT_SPAN_MS, eventDraftTag, hostsEvent, LIVE_GRACE_MS, refused, reviewDecisionOf } from "../src/index.ts";

describe("what the event apps share", () => {
  test("a draft's tag for an event is the one post and podcast have always written", () => {
    expect(eventDraftTag("")).toBe("ztntfp9zloz");
    expect(eventDraftTag("did:zu:gus~e1")).toBe("u7pvuq1shz38i");
    expect(eventDraftTag("ev:did:zu:ada~读书会-2026")).toBe("1ndo06e1my0hsm");
    expect(eventDraftTag("did:zu:gus~e1")).toBe(eventDraftTag("did:zu:gus~e1"));
    expect(eventDraftTag("did:zu:gus~e2")).not.toBe(eventDraftTag("did:zu:gus~e1"));
  });

  test.each([
    ["host", true],
    ["steward", true],
    ["crew", false],
    ["attendee", false],
    ["curator", false],
    ["space-admin", false],
    ["visitor", false],
    ["", false],
  ])("%s runs the event: %s", (role, runs) => {
    expect(hostsEvent(role)).toBe(runs);
  });

  test("an event with no end runs three hours; a live one stays live twelve hours past its end", () => {
    expect(EVENT_SPAN_MS).toBe(3 * 3_600_000);
    expect(LIVE_GRACE_MS).toBe(12 * 3_600_000);
  });
});

describe("what a refused action says", () => {
  test("a refusal is not retried and names the field only when one is at fault", () => {
    expect(refused("forbidden", "仅协调者和策展人可访问")).toEqual({
      ok: false,
      error: { code: "forbidden", retryable: false, messageKey: "仅协调者和策展人可访问" },
    });
    expect(refused("invalid", "Give a reason for declining.", "reason")).toEqual({
      ok: false,
      error: { code: "invalid", retryable: false, messageKey: "Give a reason for declining.", field: "reason" },
    });
  });

  test("a line loses its control characters and line separators, and is trimmed", () => {
    expect(cleanLine("  和\u0000市集\u2028撞了\n ")).toBe("和市集撞了");
  });
});

describe("what a review decision takes", () => {
  test("approving takes no reason", () => {
    expect(reviewDecisionOf({ decision: "approve" }, 10)).toEqual({ ok: true, data: { ok: true } });
    expect(reviewDecisionOf({ decision: "approve", reason: "好" }, 10)).toEqual(refused("invalid", "Approving takes no reason.", "reason"));
  });

  test("declining needs a cleaned reason no longer than the limit", () => {
    expect(reviewDecisionOf({ decision: "decline", reason: " 维修\u0007中 " }, 10)).toEqual({
      ok: true,
      data: { ok: false, why: "维修中" },
    });
    expect(reviewDecisionOf({ decision: "decline", reason: "\u0000 " }, 10)).toEqual(
      refused("invalid", "Give a reason for declining.", "reason"),
    );
    expect(reviewDecisionOf({ decision: "decline" }, 10)).toEqual(refused("invalid", "Give a reason for declining.", "reason"));
    expect(reviewDecisionOf({ decision: "decline", reason: "x".repeat(10) }, 10)).toEqual({
      ok: true,
      data: { ok: false, why: "x".repeat(10) },
    });
    expect(reviewDecisionOf({ decision: "decline", reason: "x".repeat(11) }, 10)).toEqual(
      refused("invalid", "The reason is too long.", "reason"),
    );
  });

  test.each<unknown>([undefined, "", "maybe", 1])("a decision of %s is asked for again", (decision) => {
    expect(reviewDecisionOf({ decision }, 10)).toEqual(refused("invalid", "Choose approve or decline.", "decision"));
  });
});

describe("where a page goes back to", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("the safe route it was opened from, or the app's own fallback", () => {
    vi.stubGlobal("location", { search: "?from=%2Fevents%2Fdid%3Azu%3Agus~e1" });
    expect(backTo("/post")).toBe("/events/did:zu:gus~e1");
    vi.stubGlobal("location", { search: "?from=https%3A%2F%2Fevil.example" });
    expect(backTo("/post")).toBe("/post");
    vi.stubGlobal("location", { search: "" });
    expect(backTo("/podcast")).toBe("/podcast");
  });
});
