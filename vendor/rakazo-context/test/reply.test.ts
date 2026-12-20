import { expect, test } from "vitest";
import { clampUserProgressMessage, isProgressMessageTruncated, messagesModeReplyGuidance, midTaskMessagePrompt, runReplyMode } from "../src/reply.ts";

test("only waiting people with the message tool get short texts", () => {
  for (const trigger of ["user", "follow_up", "messaging", "reaction", "routine", "webhook", "bot_message", "tickets", "created", "helper", "helper_result"]) {
    expect(runReplyMode(trigger, "messages")).toBe(["user","follow_up","messaging","helper_result"].includes(trigger) ? "messages" : "chat");
    expect(runReplyMode(trigger, "chat")).toBe("chat");
    expect(runReplyMode(trigger,"messages", new Set(["message_user"]))).toBe("chat");
  }
  expect(messagesModeReplyGuidance()).toContain("save_page");
  expect(messagesModeReplyGuidance(false)).not.toContain("save_page");
  expect(messagesModeReplyGuidance(false)).toContain("separate messages");
  expect(midTaskMessagePrompt("Change Tuesday", true)).toContain("continue the task");
});
test("only interim text is capped without splitting UTF-16 pairs", () => {
  expect(clampUserProgressMessage("  ")).toBe("");
  for (const n of [499,500,501]) {
    const raw = "x".repeat(n);
    expect(isProgressMessageTruncated(raw)).toBe(n > 500);
    expect(clampUserProgressMessage(raw)).toBe(n > 500 ? raw.slice(0,499) + "…" : raw);
  }
  expect(clampUserProgressMessage("x".repeat(498)+"🙂!")).toBe("x".repeat(498)+"…");
});
