import { describe, expect, it } from "vitest";
import { nodesFor } from "../src/client/lib/ai/channel.ts";
import { PHALA } from "../src/client/lib/ai/trust.ts";

const NOW = Date.UTC(2026, 11, 3);
const served = (sessions: unknown[]) => async () => new Response(JSON.stringify({ api_version: "aci/1", sessions }));
const session = (verifier: string, minutesLeft: number, id: string) => ({
  session_id: id,
  verifier_id: verifier,
  endpoint: `https://${id}.example`,
  expires_at: (NOW + minutesLeft * 60_000) / 1000,
});

describe("why a model has no verified node", () => {
  it("says the list was empty", async () => {
    const r = await nodesFor(
      "phala/m",
      served([]),
      () => NOW,
      () => {},
    );
    expect(r.pinned).toEqual([]);
    expect(r.why).toBe("phala/m: 0 session(s) listed; none to verify");
  });

  it("names sessions run by other verifiers and those about to expire", async () => {
    const r = await nodesFor(
      "phala/m",
      served([
        session("private-ai-verifier/tinfoil/v1", 60, "a"),
        session("private-ai-verifier/near-ai-gateway/v1", 60, "b"),
        session(PHALA.upstreamVerifier, 0.2, "c"),
      ]),
      () => NOW,
      () => {},
    );
    expect(r.pinned).toEqual([]);
    expect(r.why).toBe(
      `phala/m: 3 session(s) listed; 2 by other verifiers (private-ai-verifier/tinfoil/v1, private-ai-verifier/near-ai-gateway/v1), not ${PHALA.upstreamVerifier}; 1 expiring within 30 s; none to verify`,
    );
  });

  it("uses sessions in their last minutes when no other is listed, since Phala lists a node's next session only when the last ends", async () => {
    const asked: string[] = [];
    const fetchImpl = async (url: string) => {
      asked.push(url);
      if (url.includes("/sessions?"))
        return new Response(
          JSON.stringify({ sessions: [session(PHALA.upstreamVerifier, 3, "d"), session(PHALA.upstreamVerifier, 0.2, "e")] }),
        );
      throw new Error("offline");
    };
    await expect(
      nodesFor(
        "phala/m",
        fetchImpl,
        () => NOW,
        () => {},
      ),
    ).rejects.toThrow(/offline/);
    expect(asked.filter((u) => /\/sessions\/[de]$/.test(u))).toEqual([`${PHALA.root}/v1/aci/sessions/d`]);
  });

  it("a node whose record can't be fetched is left out, and the others are still tried", async () => {
    const fetchImpl = async (url: string) => {
      if (url.includes("/sessions?"))
        return new Response(
          JSON.stringify({ sessions: [session(PHALA.upstreamVerifier, 60, "f"), session(PHALA.upstreamVerifier, 60, "g")] }),
        );
      if (url.endsWith("/sessions/f")) return new Response("", { status: 404 });
      return new Response(JSON.stringify({ session_id: "g", verifier_id: PHALA.upstreamVerifier, expires_at: (NOW + 3_600_000) / 1000 }));
    };
    const r = await nodesFor(
      "phala/m",
      fetchImpl,
      () => NOW,
      () => {},
    );
    expect(r.why).toContain("0/2 verified");
    expect(r.why).toMatch(/f\.example failed up-0 \(session record: HTTP 404/);
    expect(r.why).toMatch(/; g failed up-0/);
  });

  it("lists the models in the order they are tried, the uncensored one first", () => {
    expect(PHALA.models).toEqual(["phala/deepseek-v4.1-flash-1017-uncensored", "deepseek/deepseek-v4.1-flash-1017"]);
  });
});
