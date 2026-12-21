import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ChannelError, firstModel, nodesFor, stageError } from "../src/client/lib/ai/channel.ts";
import type { Step } from "../src/client/lib/ai/protocol.ts";
import { type Check, PHALA } from "../src/client/lib/ai/trust.ts";

const NOW = Date.UTC(2026, 11, 3);

const arbStage = fc.constantFrom("gateway" as const, "custody" as const);
const arbCollateral = fc.constantFrom("TCB info", "QE identity", "PCK CRL", "root CA CRL");
const arbOutage = fc.oneof(
  fc.constantFrom(
    "quote did not verify: Failed to fetch",
    "quote did not verify: fetch failed",
    "quote did not verify: NetworkError when attempting to fetch resource.",
    "quote did not verify: Load failed",
    "quote did not verify: Network request failed",
  ),
  arbCollateral.map((what) => `quote did not verify: Collateral fetch timed out: https://pccs.example/${what.replace(/ /g, "-")}`),
  fc
    .tuple(arbCollateral, fc.integer({ min: 500, max: 599 }))
    .map(([what, status]) => `quote did not verify: Failed to fetch ${what}: ${status}`),
);
const arbRefusal = fc
  .tuple(arbCollateral, fc.integer({ min: 400, max: 499 }))
  .map(([what, status]) => `quote did not verify: Failed to fetch ${what}: ${status}`);
const arbVerdict = fc.constantFrom(
  "quote report_data does not bind the report",
  "quote did not verify: TCB status OutOfDate",
  "keyset digest differs",
  "root",
);

const arbPass: fc.Arbitrary<Check> = fc.record({
  id: fc.constantFrom("id-1", "id-2", "id-3", "id-4", "id-5a", "id-5d"),
  status: fc.constant("pass" as const),
});
const arbUnreached: fc.Arbitrary<Check> = fc.oneof(
  arbOutage.map((detail) => ({ id: "id-1", status: "fail" as const, detail })),
  fc.record({
    id: fc.constantFrom("id-5d", "id-2", "id-5a"),
    status: fc.constant("skip" as const),
    detail: fc.constantFrom("Ethereum RPC unreachable: rpc-a.example: HTTP 503", "unavailable"),
  }),
  fc.record({ id: fc.constantFrom("id-5d", "id-3"), status: fc.constant("skip" as const) }),
);
const arbFailed: fc.Arbitrary<Check> = fc.oneof(
  arbVerdict.map((detail) => ({ id: "id-1", status: "fail" as const, detail })),
  arbRefusal.map((detail) => ({ id: "id-1", status: "fail" as const, detail })),
  fc.record({
    id: fc.constantFrom("id-2", "id-3", "id-4", "id-5a", "id-5b", "id-5d"),
    status: fc.constant("fail" as const),
    detail: fc.oneof(arbVerdict, arbOutage),
  }),
  fc.record({ id: fc.constantFrom("id-2", "id-5e"), status: fc.constant("fail" as const) }),
);

const mixed = (...parts: fc.Arbitrary<Check[]>[]): fc.Arbitrary<Check[]> =>
  fc.tuple(...parts).chain((lists) => fc.shuffledSubarray(lists.flat(), { minLength: lists.flat().length }));

describe("why a gateway stage did not pass, over generated checks", () => {
  it("is the network when every shortfall is a check that could not run or Intel's service out of reach (fix 76abc2cb3)", () => {
    fc.assert(
      fc.property(
        arbStage,
        mixed(fc.array(arbPass, { maxLength: 4 }), fc.array(arbUnreached, { minLength: 1, maxLength: 4 })),
        fc.string(),
        (stage, checks, line) => {
          const e = stageError(stage, checks, line);
          expect(e.code).toBe("network");
          expect(e.checks).toEqual(checks);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("stays the stage's own failure as soon as one check really failed, whatever else could not be reached (fix 9fdca9bd1)", () => {
    fc.assert(
      fc.property(
        arbStage,
        mixed(
          fc.array(arbPass, { maxLength: 3 }),
          fc.array(arbUnreached, { maxLength: 3 }),
          fc.array(arbFailed, { minLength: 1, maxLength: 3 }),
        ),
        fc.string(),
        (stage, checks, line) => {
          const e = stageError(stage, checks, line);
          expect(e.code).toBe(stage);
          expect(e.message).toBe(line);
          expect(e.checks).toEqual(checks);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("takes any 4xx answer of Intel's certificate service as a failed check and any 5xx as the network (fix 9fdca9bd1)", () => {
    fc.assert(
      fc.property(
        arbStage,
        arbCollateral,
        fc.integer({ min: 400, max: 599 }),
        fc.array(arbPass, { maxLength: 3 }),
        (stage, what, status, passed) => {
          const detail = `quote did not verify: Failed to fetch ${what}: ${status}`;
          const e = stageError(stage, [{ id: "id-1", status: "fail", detail }, ...passed], "x");
          expect(e.code).toBe(status >= 500 ? "network" : stage);
        },
      ),
      { numRuns: 200 },
    );
  });
});

type Outcome = "pinned" | "refused" | "unreached";

describe("choosing the model, over generated outcomes per model", () => {
  const pinned = [{ id: "n", endpoint: "https://n.example", expiresAt: NOW + 3_600_000, checks: [] }];
  const arbOutcomes = fc.array(fc.constantFrom<Outcome>("pinned", "refused", "unreached"), { minLength: 1, maxLength: 6 });

  it("takes the first model with a verified node, passing over models that fail or can't be reached, and asks no model after it (fix c92b9c536)", async () => {
    await fc.assert(
      fc.asyncProperty(arbOutcomes, async (outcomes) => {
        const models = outcomes.map((_, i) => `model-${i}`);
        const asked: string[] = [];
        const steps: Step[] = [];
        const nodes = async (model: string) => {
          asked.push(model);
          const outcome = outcomes[models.indexOf(model)];
          if (outcome === "unreached") throw new ChannelError("network", "offline");
          if (outcome === "pinned") return { pinned, refused: [], why: "" };
          return { pinned: [], refused: [{ id: "up-1", status: "fail" as const, detail: model }], why: `${model}: 0/1 verified` };
        };
        const got = await firstModel(models, nodes, (s) => steps.push(s)).catch((e: unknown) => e);
        const first = outcomes.indexOf("pinned");
        if (first >= 0) {
          expect(got).toEqual({ model: models[first], pinned });
          expect(asked).toEqual(models.slice(0, first + 1));
          expect(steps.at(-1)?.status).toBe("pass");
          return;
        }
        expect(got).toBeInstanceOf(ChannelError);
        const e = got as ChannelError;
        expect(e.code).toBe(outcomes.every((o) => o === "unreached") ? "network" : "upstream");
        expect(e.checks.map((c) => c.detail)).toEqual(models.filter((_, i) => outcomes[i] === "refused"));
        expect(asked).toEqual(models);
        expect(steps.at(-1)?.status).toBe("fail");
      }),
      { numRuns: 200 },
    );
  });
});

describe("the model nodes of one model, over generated fetch outcomes", () => {
  const arbFetched = fc.constantFrom("record" as const, "throws" as const, 404, 500, 503);

  it("leaves out each node whose session record can't be fetched and still tries the others, failing only when none is reached (fix ce4d18fea)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(arbFetched, { minLength: 1, maxLength: 5 }), async (fetched) => {
        const ids = fetched.map((_, i) => `node${i}`);
        const sessions = ids.map((id) => ({
          session_id: id,
          verifier_id: PHALA.upstreamVerifier,
          endpoint: `https://${id}.example`,
          expires_at: (NOW + 3_600_000) / 1000,
        }));
        const fetchImpl = async (url: string) => {
          if (url.includes("/sessions?")) return new Response(JSON.stringify({ api_version: "aci/1", sessions }));
          const id = url.slice(url.lastIndexOf("/") + 1);
          const outcome = fetched[ids.indexOf(id)];
          if (outcome === "throws") throw new TypeError("fetch failed");
          if (typeof outcome === "number") return new Response("", { status: outcome });
          return new Response(
            JSON.stringify({ session_id: id, verifier_id: PHALA.upstreamVerifier, expires_at: (NOW + 3_600_000) / 1000 }),
          );
        };
        const told: (string | undefined)[] = [];
        const got = await nodesFor(
          "phala/m",
          fetchImpl,
          () => NOW,
          (_, node) => told.push(node),
        ).catch((e: unknown) => e);
        const tried = fetched.slice(0, 3);
        if (tried.every((o) => o !== "record")) {
          expect(got).toBeInstanceOf(ChannelError);
          expect((got as ChannelError).code).toBe("network");
          return;
        }
        expect(got).not.toBeInstanceOf(Error);
        const { pinned, why } = got as Awaited<ReturnType<typeof nodesFor>>;
        expect(pinned).toEqual([]);
        expect(why).toContain(`0/${tried.length} verified`);
        expect([...told].sort()).toEqual(ids.slice(0, tried.length));
        tried.forEach((outcome, i) => {
          const where = outcome === "record" ? `node${i}` : `node${i}.example`;
          expect(why).toContain(`${where} failed up-0${outcome === "record" ? "" : " (session record: "}`);
        });
      }),
      { numRuns: 100 },
    );
  });
});
