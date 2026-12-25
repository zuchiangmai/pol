import { start } from "@pol/app-kit/testing";
import { decode, fromHex, type Header } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { adaptAgentView } from "./test-entries.ts";

const CITY = "did:zu:testcity2222222222222222";
const ME = "did:zu:alice2222222222222222222";

test("approving a pol_record_sign card signs the record via ctx.store.write and sends headerHex + blocks to agent.approve", async () => {
  const pendingPayload = {
    kind: "pol_record_sign",
    ownerDid: ME,
    agentDid: "did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH",
    city: CITY,
    type: "notice/post",
    key: "notice-hello",
    body: { text: "Community dinner starts at 18:30." },
  };

  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      agent: adaptAgentView(async (method, args) => {
        if (method === "state") return { key: "ok" };
        if (method === "list") return { jobs: [] };
        if (method === "bots-status") return { bots: [] };
        if (method === "pass-list") return { passes: [] };
        if (method === "bot-home") return { owner: ME, bot: String(args.bot ?? "demos"), job: "job_sign_1" };
        if (method === "get" && args.job === "job_sign_1") {
          return {
            job: "job_sign_1",
            owner: ME,
            bot: "demos",
            role: "general",
            state: "waiting_approval",
            ask: "Publish dinner notice",
            steps: 1,
            tokens: 42,
            createdAt: 1000,
            updatedAt: 2000,
            events: [{ seq: 1, at: 1000, kind: "user", data: JSON.stringify({ text: "Publish dinner notice" }) }],
            pending: {
              callId: "dw_sign_1",
              tool: "pol/records_publish",
              input: JSON.stringify(pendingPayload),
            },
          };
        }
        if (method === "approve") return { job: "job_sign_1", state: "done" };
        return {};
      }),
    },
  });

  try {
    device.seed(CITY, { type: "city/role", key: "coord", to: CITY, at: 1, body: { who: ME, kind: "coordinator", ok: true } });
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const state = () => model.sources.state.getSnapshot();
    const commands = model.commands;
    await commands.configure.run({ refresh: true });

    expect((await commands.open.run({ job: "job_sign_1" })).ok).toBe(true);
    await vi.waitFor(() => expect(state().active?.pending?.callId).toBe("dw_sign_1"));

    const res = await commands.answer.run({
      job: "job_sign_1",
      callId: "dw_sign_1",
      allow: true,
      choice: "",
    });
    expect(res.ok).toBe(true);

    const approveCalls = device.calls.filter((c) => c.call === "approve");
    expect(approveCalls.length).toBe(1);
    const sentInput = String((approveCalls[0]?.input as { input?: string } | undefined)?.input ?? "");
    expect(sentInput.startsWith("{")).toBe(true);

    const parsedEnvelope = JSON.parse(sentInput) as {
      headerHex?: string;
      blocks?: Record<string, { text?: string }>;
    };
    expect(typeof parsedEnvelope.headerHex).toBe("string");
    const decodedHeader = decode(fromHex(parsedEnvelope.headerHex ?? "")) as Header;
    expect(decodedHeader.by).toBe(ME);
    expect(decodedHeader.type).toBe("notice/post");
    expect(decodedHeader.key).toBe("notice-hello");
    const bodyCidStr = decodedHeader.body?.toString() ?? "";
    expect(parsedEnvelope.blocks?.[bodyCidStr]).toEqual({ text: "Community dinner starts at 18:30." });
  } finally {
    device.dispose();
  }
});
