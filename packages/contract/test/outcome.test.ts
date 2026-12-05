import { describe, expect, test } from "vitest";
import { actionErrorOf } from "../src/outcome.ts";
import { refusal } from "../src/refusal.ts";

const worded = (word: string, message = "raw host text"): Error & { readonly word: string } => Object.assign(new Error(message), { word });

describe("actionErrorOf", () => {
  test("a sign-in or permission refusal is forbidden and not worth trying again", () => {
    for (const word of ["auth", "deny", "closed", "unregistered"]) {
      const error = actionErrorOf(worded(word));
      expect(error.code).toBe("forbidden");
      expect(error.retryable).toBe(false);
    }
    expect(actionErrorOf(worded("auth")).messageKey).toBe("Sign in first.");
  });

  test("a word the software does not know is read as a refusal, as the protocol says", () => {
    expect(actionErrorOf(worded("mystery"))).toEqual({
      code: "forbidden",
      retryable: false,
      messageKey: "The city doesn’t accept this entry.",
    });
  });

  test("no network or a busy host can be tried again", () => {
    expect(actionErrorOf(worded("offline"))).toEqual({ code: "offline", retryable: true, messageKey: "You’re offline." });
    expect(actionErrorOf(worded("busy"))).toMatchObject({ code: "unavailable", retryable: true });
    expect(actionErrorOf(worded("stale"))).toMatchObject({ code: "conflict", retryable: true });
  });

  test("full from a city service is its usage limit; full from the host that keeps records is the person's storage", () => {
    expect(actionErrorOf(Object.assign(worded("full"), { service: "ai", call: "chat" })).messageKey).toBe(
      "This service has reached its usage limit. Try again later.",
    );
    expect(actionErrorOf(worded("full")).messageKey).toBe("You’ve used up your storage in this city.");
  });

  test("a refusal carries its source sentence and values, never the filled-in text", () => {
    const error = actionErrorOf(refusal("没有报名。直接加的人已满 {n} 个", { n: 200 }));
    expect(error).toEqual({ code: "conflict", retryable: false, messageKey: "没有报名。直接加的人已满 {n} 个", messageValues: { n: 200 } });
  });

  test("raw text from an unknown error never becomes the message key", () => {
    for (const err of [new Error("SQLITE_BUSY: database is locked"), "boom", null, undefined, { message: "x" }]) {
      const error = actionErrorOf(err);
      expect(error.messageKey).toBe("Something went wrong here.");
      expect(error.code).toBe("unavailable");
    }
    expect(actionErrorOf(worded("deny", "SQLITE says no")).messageKey).toBe("The city doesn’t accept this entry.");
  });
});
