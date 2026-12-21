import { describe, expect, it } from "vitest";
import { ChannelError, firstModel, nodesFor, servedModel } from "../src/client/lib/ai/channel.ts";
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

  it("falls back to a session in its last minutes when every longer-lived node fails verification, and prefers a longer-lived one that passes", async () => {
    const records = async (url: string) => {
      if (url.includes("/sessions?"))
        return new Response(
          JSON.stringify({
            sessions: [
              session(PHALA.upstreamVerifier, 50, "b"),
              session(PHALA.upstreamVerifier, 3, "a"),
              session(PHALA.upstreamVerifier, 40, "c"),
            ],
          }),
        );
      const id = url.slice(url.lastIndexOf("/") + 1);
      return new Response(JSON.stringify(session(PHALA.upstreamVerifier, id === "a" ? 3 : id === "b" ? 50 : 40, id)));
    };
    const passing = (ok: string[]) => async (_r: unknown, id: string) => [
      { id: "up-4", status: ok.includes(id) ? ("pass" as const) : ("fail" as const), detail: "compose-hash" },
    ];
    const only = await nodesFor(
      "phala/m",
      records,
      () => NOW,
      () => {},
      passing(["a"]),
    );
    expect(only.pinned.map((p) => p.id)).toEqual(["a"]);
    expect(only.why).toContain("1 expiring within 5 min, used only if no other passes");
    const both = await nodesFor(
      "phala/m",
      records,
      () => NOW,
      () => {},
      passing(["a", "c"]),
    );
    expect(both.pinned.map((p) => p.id)).toEqual(["c"]);
    expect(both.why).toContain("1/2 verified");
    const many = async (url: string) => {
      const ids = ["l1", "l2", "l3", "l4", "e"];
      const mins = (id: string) => (id === "e" ? 3 : 50);
      if (url.includes("/sessions?"))
        return new Response(JSON.stringify({ sessions: ids.map((id) => session(PHALA.upstreamVerifier, mins(id), id)) }));
      const id = url.slice(url.lastIndexOf("/") + 1);
      return new Response(JSON.stringify(session(PHALA.upstreamVerifier, mins(id), id)));
    };
    const tried: string[] = [];
    const last = await nodesFor(
      "phala/m",
      many,
      () => NOW,
      () => {},
      async (r, id) => {
        tried.push(id);
        return passing(["e"])(r, id);
      },
    );
    expect(last.pinned.map((p) => p.id)).toEqual(["e"]);
    expect(tried).toEqual(["l1", "l2", "l3", "e"]);
    expect(last.why).toContain("1/4 verified");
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
    expect(PHALA.models).toEqual(["phala/deepseek-flash-uncensored-latest", "deepseek/deepseek-flash-latest"]);
  });

  it("pins each latest alias to the versioned model whose node sessions are listed and verified", () => {
    expect(PHALA.models.map(servedModel)).toEqual(["phala/deepseek-v4.1-flash-1214-uncensored", "deepseek/deepseek-v4.1-flash-1214"]);
    expect(servedModel("deepseek/deepseek-v4.1-flash-1214")).toBe("deepseek/deepseek-v4.1-flash-1214");
    expect(servedModel("constructor")).toBe("constructor");
  });
});

describe("choosing the model", () => {
  const pinned = [{ id: "n", endpoint: "https://n.example", expiresAt: NOW + 3_600_000, checks: [] }];
  it("lists, verifies and names the versioned model behind each latest alias", async () => {
    const asked: string[] = [];
    const got = await firstModel(
      PHALA.models,
      async (m) => {
        asked.push(m);
        return { pinned, refused: [], why: "" };
      },
      () => {},
    );
    expect(asked).toEqual(["phala/deepseek-v4.1-flash-1214-uncensored"]);
    expect(got.model).toBe("phala/deepseek-v4.1-flash-1214-uncensored");
  });

  it("passes over a model whose nodes can't be reached and takes the next", async () => {
    const got = await firstModel(
      ["a", "b"],
      async (m) => {
        if (m === "a") throw new ChannelError("network", "HTTP 404 from /v1/aci/sessions/x");
        return { pinned, refused: [], why: "" };
      },
      () => {},
    );
    expect(got.model).toBe("b");
  });

  it("says the network when no model could be reached, and verification when one was reached and failed", async () => {
    const down = async () => {
      throw new ChannelError("network", "offline");
    };
    await expect(firstModel(["a", "b"], down, () => {})).rejects.toMatchObject({ code: "network" });
    await expect(
      firstModel(
        ["a", "b"],
        async (m) => (m === "a" ? down() : { pinned: [], refused: [{ id: "up-1", status: "fail" as const }], why: "b: 0/1 verified" }),
        () => {},
      ),
    ).rejects.toMatchObject({ code: "upstream" });
  });
});
