import { start } from "@pol/app-kit/testing";
import { decode, fromHex, type Header, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as demosApp from "../src/index.ts";
import { canScopeToolApproval, type DemosModel, SIGNING_REQUEST } from "../src/model.ts";
import { seedContent } from "./legacy-bot.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { adaptAgentView } from "./test-entries.ts";

const ALICE = "did:zu:alice";
const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 11, 10, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const request = (type: string) =>
  JSON.stringify({ kind: SIGNING_REQUEST, type, key: "opening", city: CITY, body: { title: "Open house", at: 1 } });

async function openWith(input: string) {
  const approvals: ValueMap[] = [];
  let peer: PeerBusServices | undefined;
  const device = start(demosApp, {
    me: ALICE,
    city: CITY,
    roles: ["coordinator"],
    residents: [ALICE],
    now: NOW,
    commandBus: createPeerCommandBus(() => peer!),
    services: {
      agent: adaptAgentView(async (call, args) => {
        const job = { job: "job_sign", bot: "content", owner: ALICE, role: "editor" };
        if (call === "state") return { key: "ok", provider: "DeepSeek" };
        if (call === "list") return { jobs: [] };
        if (call === "start") return { ...job, state: "queued" };
        if (call === "get") {
          const events = [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Publish it"}' }];
          if (approvals.length > 0) return { ...job, state: "done", steps: 1, tokens: 1, text: "Published.", events };
          const pending = { callId: "dw_1", tool: "records_publish", input };
          return { ...job, state: "waiting_approval", steps: 1, tokens: 1, pending, events };
        }
        if (call === "approve") {
          approvals.push(args);
          return { job: "job_sign", state: "queued" };
        }
        return {};
      }),
    },
  });
  peer = device.ctx;
  const role = { who: ALICE, kind: "coordinator", ok: true };
  device.seed(CITY, { type: "city/role", key: `coord-${ALICE}`, to: CITY, at: NOW - 20_000, body: role });
  await seedContent(device);
  await device.settle();
  await settle();
  const model = device.model<DemosModel>("demos");
  expect(await model.commands.dispatch.run({ ask: "Publish it", bot: "content" })).toMatchObject({ ok: true });
  await settle();
  expect(model.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_1");
  return { device, model, approvals };
}

test("approving a publish request signs the record as the person who approves", async () => {
  const { device, model, approvals } = await openWith(request("notice/post"));
  expect(await model.commands.answer.run({ allow: true })).toMatchObject({ ok: true });
  expect(approvals).toHaveLength(1);
  const { headerHex, bodyHex } = JSON.parse(String(approvals[0]?.input)) as { headerHex: string; bodyHex: string };
  const header = decode(fromHex(headerHex)) as unknown as Header;
  const body = decode(fromHex(bodyHex)) as ValueMap;
  expect(header).toMatchObject({ by: ALICE, to: CITY, type: "notice/post", key: "opening" });
  expect(body).toMatchObject({ title: "Open house" });
  expect(device.records("notice/post")).toHaveLength(1);
});

test("declining a publish request signs nothing", async () => {
  const { device, model, approvals } = await openWith(request("notice/post"));
  expect(await model.commands.answer.run({ allow: false })).toMatchObject({ ok: true });
  expect(approvals).toMatchObject([{ allow: false }]);
  expect(approvals[0]?.input).toBeUndefined();
  expect(device.records("notice/post")).toHaveLength(0);
});

test("a record this page cannot sign is reported, and nothing is sent", async () => {
  const { model, approvals } = await openWith(request("site/work"));
  await model.commands.answer.run({ allow: true }).catch(() => undefined);
  await settle();
  expect(approvals).toHaveLength(0);
  const { active, error } = model.sources.state.getSnapshot();
  expect(error).toContain("Nothing was published");
  expect(active?.pending?.callId).toBe("dw_1");
});

test("a publish request cannot be allowed for good", () => {
  expect(canScopeToolApproval("records_publish", request("notice/post"))).toBe(false);
  expect(canScopeToolApproval("records_publish", JSON.stringify({ kind: "other" }))).toBe(true);
});
