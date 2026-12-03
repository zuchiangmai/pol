import { describe, expect, it } from "vitest";
import { refusal } from "../src/client/lib/ai/call.ts";

const body = (type: string, message: string, code: string | null = null) =>
  JSON.stringify({ error: { message, type, code, param: null }, e2ee_mac: "00" });

describe("the gateway's refusals, as Phala answers them", () => {
  it("names an unknown and a deactivated key alike, since the gateway answers both with the same 401", () => {
    expect(refusal(401, body("authentication_error", "Invalid API key provided")).code).toBe("auth");
  });

  it("tells a spent key budget or balance from a rate limit", () => {
    expect(refusal(402, body("insufficient_quota", "API key quota exceeded. Please add credits or increase the key limit.")).code).toBe(
      "quota",
    );
    expect(
      refusal(429, body("rate_limit_error", "Token rate limit exceeded. Please retry after the reset time.", "rate_limit_exceeded")).code,
    ).toBe("rate");
  });

  it("keeps a lost session and any other status apart", () => {
    expect(refusal(412, "").code).toBe("session");
    expect(refusal(400, body("invalid_request_error", "session_not_accepted")).code).toBe("session");
    const other = refusal(500, "boom");
    expect([other.code, other.message]).toEqual(["http", "HTTP 500: boom"]);
  });
});
