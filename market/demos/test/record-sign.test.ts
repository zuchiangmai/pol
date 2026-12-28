import { start } from "@pol/app-kit/testing";
import { decode, fromHex, type Header, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as demosApp from "../src/index.ts";
import { canScopeToolApproval, type DemosModel, SIGNING_REQUEST } from "../src/model.ts";
import { seedContent } from "./legacy-bot.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage } from "./test-entries.ts";

const ALICE = "did:zu:alice";
const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 11, 10, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const request = (type: string) =>
  JSON.stringify({ kind: SIGNING_REQUEST, type, key: "opening", city: CITY, body: { title: "Open house", at: 1 } });

async function openWith(input: string) {
  const submissions: ValueMap[] = [];
  let peer: PeerBusServices | undefined;
  const device = start(demosApp, {
    me: ALICE,
    city: CITY,
    roles: ["coordinator"],
    residents: [ALICE],
    now: NOW,
    commandBus: createPeerCommandBus(() => peer!),
    services: {
      demos: async (call, args) => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "threads-send") return { threadId: "job_sign", state: "running" };
        if (call === "threads-get") {
          const submitted = submissions.at(-1);
          const status =
            submitted?.outcome === "approved"
              ? "submitted"
              : submitted?.outcome === "declined"
                ? "declined"
                : submitted?.outcome === "sign_failed"
                  ? "sign_failed"
                  : "pending";
          const messages = [
            makeWireMessage({
              threadId: "job_sign",
              seq: 1,
              role: "user",
              at: NOW,
              blocks: [{ kind: "text", text: "Publish it" }],
            }),
            makeWireMessage({
              threadId: "job_sign",
              seq: 2,
              eventSeq: submitted ? 3 : 2,
              role: "bot",
              at: NOW + 1,
              blocks: [
                {
                  kind: "device_work",
                  workId: "dw_1",
                  connector: "device",
                  action: "records_publish",
                  summary: "Publish notice",
                  payloadJson: input,
                  status,
                  ...(typeof submitted?.errorReason === "string" ? { errorReason: submitted.errorReason } : {}),
                },
              ],
            }),
            ...(submitted?.outcome === "approved"
              ? [
                  makeWireMessage({
                    threadId: "job_sign",
                    seq: 3,
                    eventSeq: 4,
                    role: "bot",
                    at: NOW + 2,
                    blocks: [{ kind: "text", text: "Published." }],
                  }),
                ]
              : []),
          ];
          return {
            thread: {
              threadId: "job_sign",
              botId: "content",
              ownerDid: ALICE,
              title: "Publish it",
              state: submitted ? "idle" : "waiting_input",
              tokens: 1,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 2,
            },
            messages,
            cursor: submitted ? 4 : 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "devices-submit") {
          submissions.push(args);
          const outcome = String(args.outcome ?? "declined");
          return {
            item: {
              workId: String(args.workId ?? "dw_1"),
              threadId: "job_sign",
              botId: "content",
              connector: "device",
              action: "records_publish",
              summary: "Publish notice",
              payloadJson: input,
              status: outcome === "approved" ? "submitted" : outcome,
              ...(typeof args.errorReason === "string" ? { errorReason: args.errorReason } : {}),
              createdAt: NOW,
              updatedAt: NOW + 1,
            },
          };
        }
        return {};
      },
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
  return { device, model, submissions };
}

test("approving a publish request signs the record as the person who approves", async () => {
  const { device, model, submissions } = await openWith(request("notice/post"));
  expect(await model.commands.answer.run({ allow: true })).toMatchObject({ ok: true });
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({ workId: "dw_1", outcome: "approved" });
  const { headerHex, bodyHex } = JSON.parse(String(submissions[0]?.signedPayloadJson)) as { headerHex: string; bodyHex: string };
  const header = decode(fromHex(headerHex)) as unknown as Header;
  const body = decode(fromHex(bodyHex)) as ValueMap;
  expect(header).toMatchObject({ by: ALICE, to: CITY, type: "notice/post", key: "opening" });
  expect(body).toMatchObject({ title: "Open house" });
  expect(device.records("notice/post")).toHaveLength(1);
});

test("declining a publish request signs nothing", async () => {
  const { device, model, submissions } = await openWith(request("notice/post"));
  expect(await model.commands.answer.run({ allow: false })).toMatchObject({ ok: true });
  expect(submissions).toMatchObject([{ workId: "dw_1", outcome: "declined" }]);
  expect(submissions[0]?.signedPayloadJson).toBeUndefined();
  expect(device.records("notice/post")).toHaveLength(0);
});

test("a record this page cannot sign reports sign_failed via devices-submit without sending a signed payload", async () => {
  const { model, submissions } = await openWith(request("site/work"));
  const outcome = await model.commands.answer.run({ allow: true });
  await settle();
  expect(outcome.ok).toBe(false);
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({
    workId: "dw_1",
    outcome: "sign_failed",
    errorReason: expect.stringContaining("Nothing was published"),
  });
  expect(submissions[0]?.signedPayloadJson).toBeUndefined();
  const { active } = model.sources.state.getSnapshot();
  expect(active?.pending).toBeUndefined();
});

test("a publish request cannot be allowed for good", () => {
  expect(canScopeToolApproval("records_publish", request("notice/post"))).toBe(false);
  expect(canScopeToolApproval("records_publish", JSON.stringify({ kind: "other" }))).toBe(true);
});
