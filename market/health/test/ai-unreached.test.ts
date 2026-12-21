import { describe, expect, it } from "vitest";
import { ethCall, Unreachable } from "../src/client/lib/ai/chain.ts";
import { stageError } from "../src/client/lib/ai/channel.ts";

const RPCS = ["https://rpc-a.example", "https://rpc-b.example"];

describe("a service that can't be reached is a network failure, not a failed check", () => {
  it("an RPC that is down or answers with an HTTP error is unreachable", async () => {
    await expect(
      ethCall(RPCS, "0x00", "owner()", "", async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).rejects.toBeInstanceOf(Unreachable);
    await expect(ethCall(RPCS, "0x00", "owner()", "", async () => new Response("", { status: 503 }))).rejects.toBeInstanceOf(Unreachable);
  });

  it("an RPC that answers nonsense is a failure", async () => {
    const e = await ethCall(RPCS, "0x00", "owner()", "", async () => new Response(JSON.stringify({ result: 7 }))).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(Unreachable);
  });

  it("Intel's certificate service out of reach is reported as the network", () => {
    const base = [
      { id: "id-1", status: "fail" as const, detail: "quote did not verify: Failed to fetch TCB info: 503" },
      { id: "id-2", status: "pass" as const },
    ];
    expect(stageError("gateway", base, "x").code).toBe("network");
  });

  it("Ethereum RPC out of reach is reported as the network", () => {
    const held = [
      { id: "id-5a", status: "pass" as const },
      { id: "id-5d", status: "skip" as const, detail: "Ethereum RPC unreachable" },
    ];
    expect(stageError("custody", held, "x").code).toBe("network");
  });

  it("the browser failing to reach Intel at all, or Intel timing out, is the network", () => {
    for (const detail of [
      "quote did not verify: Failed to fetch",
      "quote did not verify: Collateral fetch timed out: https://pccs.example/x",
    ])
      expect(stageError("gateway", [{ id: "id-1", status: "fail", detail }], "x").code).toBe("network");
  });

  it("Intel answering that it does not know the platform is a verification failure", () => {
    const base = [{ id: "id-1", status: "fail" as const, detail: "quote did not verify: Failed to fetch TCB info: 404" }];
    expect(stageError("gateway", base, "x").code).toBe("gateway");
  });

  it("a check that really failed stays a verification failure", () => {
    const base = [
      { id: "id-1", status: "fail" as const, detail: "quote report_data does not bind the report" },
      { id: "id-2", status: "pass" as const },
    ];
    expect(stageError("gateway", base, "x").code).toBe("gateway");
    const held = [
      { id: "id-5d", status: "skip" as const },
      { id: "id-5b", status: "fail" as const, detail: "root" },
    ];
    expect(stageError("custody", held, "x").code).toBe("custody");
  });
});
