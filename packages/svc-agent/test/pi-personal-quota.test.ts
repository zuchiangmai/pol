import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTool, Harness, UsageDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { installPolDurableSuite, PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { createPolPiModels, POL_PI_PROVIDER_ID } from "../src/pi-models.ts";
import { previewResponseModel } from "../src/preview-codex.ts";

async function session(options: {
  personal?: boolean;
  model?: string;
  cap?: number;
  deny?: boolean;
  full?: boolean;
  personalFull?: boolean;
}) {
  const quota = memoryQuota(() => 10_000);
  onTestFinished(() => quota.ledger.close());
  const { meter } = quota.register({ service: "agent", id: "tokens", label: "Tokens", unit: "tokens", window: "day", perPerson: 100 });
  const { meter: personal } = quota.register({ ...meter.spec, id: "personal" });
  if (options.personalFull) personal.add("owner", 80, 0);
  const charges = vi.spyOn(personal, "add");
  const ledger = quota.ledger.aiBudget({ city: "city", roles: () => [], aliases: () => new Map() }, quota.now, () => []);
  if (options.full) meter.add("owner", 100);
  const check = vi.spyOn(ledger, "check");
  const registry = createRegistry();
  const usage: number[] = [];
  let executed = 0;
  const tool = defineTool({
    name: "inspect_preview",
    description: "Inspect the current preview.",
    parameters: { type: "object" },
    async execute() {
      executed++;
      return { output: [{ type: "text", text: "Complete" }] };
    },
  });
  installPolDurableSuite({
    registry,
    enableCodemode: false,
    enableToolSearch: false,
    quota: {
      meter,
      ledger,
      ...(options.personal !== undefined
        ? { personalMeter: (id, meta) => (options.personal && meta?.jobId === String(id) ? personal : undefined) }
        : {}),
      onAssistantResponse(message) {
        usage.push(message.usage.totalTokens);
      },
    },
    governance: { requiresApproval: () => (options.deny ? { block: "Owner permission required" } : false) },
    extraExtensions: [defineExtension({ name: "pol.inspect", tools: [tool] })],
  });
  let result = "";
  let step = 0;
  const models = createPolPiModels({
    async invoke(req) {
      const model = options.model ?? previewResponseModel;
      if (++step === 1)
        return {
          model,
          tokens: 20,
          text: "",
          cut: false,
          calls: [{ id: "first", type: "function", function: { name: "inspect_preview", arguments: "{}" } }],
        };
      result = req.messages.findLast((msg) => msg.role === "tool")?.content ?? "";
      return { model, tokens: 10, text: "Done", cut: false };
    },
  });
  const storage = await openNodeSqliteStorage(":memory:", { prefix: "pi_" });
  const harness = await Harness.open(storage, { registry, models }, BACKGROUND_CONTEXT);
  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    await conv.commit(async (tx) => {
      const meta = await tx.doc(PolSessionMetaDoc, conv.id);
      meta.jobId = String(conv.id);
      meta.payer = "owner";
      meta.maxTokensPerJob = options.cap ?? 0;
    }, BACKGROUND_CONTEXT);
    const sub = await conv.submit({ type: "input", content: "Check the preview." }, BACKGROUND_CONTEXT);
    expect((await sub.wait(BACKGROUND_CONTEXT)).status).toBe("done");
    const totals = await harness.snapshot(UsageDoc, conv.id, BACKGROUND_CONTEXT);
    expect(totals?.models[`${POL_PI_PROVIDER_ID}/main`]?.totalTokens).toBe(30);
    expect(usage).toEqual([20, 10]);
    return {
      executed,
      result,
      personalTokens: personal.used("owner"),
      charges: charges.mock.calls,
      publicTokens: meter.used("owner"),
      checks: check.mock.calls.length,
    };
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
}

test("a private preview preserves job usage when the public meter is exhausted", async () => {
  expect(await session({ personal: true, full: true })).toMatchObject({ executed: 1, publicTokens: 100, personalTokens: 30, checks: 0 });
  expect(await session({ personal: true })).toMatchObject({
    executed: 1,
    publicTokens: 0,
    personalTokens: 30,
    charges: [
      ["owner", 20, 0],
      ["owner", 10, 0],
    ],
    checks: 0,
  });
});

test("private tools still enforce the job cap and owner permission", async () => {
  expect(await session({ personal: true, personalFull: true })).toMatchObject({ executed: 0, publicTokens: 0, personalTokens: 110 });
  expect(await session({ personal: true, cap: 20 })).toMatchObject({ executed: 0, result: expect.stringContaining("Token limit reached") });
  expect(await session({ personal: true, deny: true })).toMatchObject({ executed: 0, result: expect.stringContaining("Owner permission") });
});

test("only a matching personal conversation and preview response avoid public charges", async () => {
  expect(await session({})).toMatchObject({ executed: 1, personalTokens: 0, publicTokens: 30, checks: 1 });
  expect(await session({ personal: false, full: true })).toMatchObject({ executed: 0, personalTokens: 0, publicTokens: 130 });
  expect(await session({ personal: true, model: "shared" })).toMatchObject({ personalTokens: 0, publicTokens: 30 });
  expect(await session({ personal: true, model: "" })).toMatchObject({ personalTokens: 0, publicTokens: 30 });
});
