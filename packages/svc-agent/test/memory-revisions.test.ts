import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, test } from "vitest";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import { isSyntheticToolImageMessage, OMITTED_TOOL_IMAGE_CONTENT, SYNTHETIC_TOOL_IMAGE_CONTENT } from "../src/pi-models.ts";
import { AgentStore } from "../src/store.ts";

const closers: Array<() => void> = [];

afterEach(async () => {
  for (const close of closers.reverse()) await close();
  closers.length = 0;
});

const request = { city: "city_zuzalu", asker: "did:example:owner", bot: "editor", ask: "hello", slot: "main", think: false, now: 1 };

async function openStore(path = ":memory:") {
  const store = await AgentStore.open(path);
  closers.push(() => store.close());
  return store;
}

describe("PolSessionMetaDoc turn envelopes", () => {
  test("seals per-turn suffixes and keeps Turn 1 and Turn 2 wire bytes 100% identical across memory mutations", async () => {
    const store = await openStore();
    const jobId = store.createJob(request).job.id;
    let memorySuffix = "\n\n<memory>\n- Prefers TypeScript\n</memory>";
    let computeCalls = 0;
    const computeSuffix = () => {
      computeCalls += 1;
      return memorySuffix;
    };

    const sys = { role: "system", content: "You are a helpful assistant." };
    const u0 = { role: "user", content: "Summarize my notes." };
    const turn1Messages = [sys, u0];

    const turn1Wire = await store.applyTurnEnvelopes(jobId, turn1Messages, computeSuffix);
    expect(computeCalls).toBe(1);
    expect(turn1Wire[1]?.content).toBe(`${u0.content}${memorySuffix}`);
    expect(u0.content).toBe("Summarize my notes.");

    memorySuffix = "\n\n<memory>\n- Prefers TypeScript\n- Updated mid-turn memory\n</memory>";
    const turn1Step2Messages = [
      sys,
      u0,
      { role: "assistant", content: "Checking notes.", tool_call_id: undefined },
      { role: "tool", content: '{"ok":true}', tool_call_id: "call_1" },
    ];
    const turn1Step2Wire = await store.applyTurnEnvelopes(jobId, turn1Step2Messages, computeSuffix);
    expect(computeCalls).toBe(1);
    expect(Buffer.from(JSON.stringify(turn1Step2Wire.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Wire)))).toBe(true);

    memorySuffix = "\n\n<memory>\n- Completely rewritten MEMORY.md for Turn 2\n</memory>";
    const a1 = { role: "assistant", content: "Here is your summary." };
    const u2 = { role: "user", content: "Now draft the outline." };
    const turn2Messages = [sys, u0, a1, u2];
    const turn2Wire = await store.applyTurnEnvelopes(jobId, turn2Messages, computeSuffix);
    expect(computeCalls).toBe(2);
    expect(Buffer.from(JSON.stringify(turn2Wire.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Wire)))).toBe(true);
    expect(turn2Wire[3]?.content).toBe(`${u2.content}${memorySuffix}`);

    memorySuffix = "\n\n<memory>\n- Completely different Turn 3 memory\n</memory>";
    const a3 = { role: "assistant", content: "Outline ready." };
    const u4 = { role: "user", content: "Polish the intro." };
    const turn3Messages = [sys, u0, a1, u2, a3, u4];
    const turn3Wire = await store.applyTurnEnvelopes(jobId, turn3Messages, computeSuffix);
    expect(computeCalls).toBe(3);
    expect(Buffer.from(JSON.stringify(turn3Wire.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Wire)))).toBe(true);
    expect(Buffer.from(JSON.stringify(turn3Wire.slice(0, 4))).equals(Buffer.from(JSON.stringify(turn2Wire)))).toBe(true);
    expect(turn3Wire[5]?.content).toBe(`${u4.content}${memorySuffix}`);

    memorySuffix = "";
    const a5 = { role: "assistant", content: "Polished." };
    const u6 = { role: "user", content: "Thanks!" };
    const turn4Messages = [sys, u0, a1, u2, a3, u4, a5, u6];
    const turn4Wire = await store.applyTurnEnvelopes(jobId, turn4Messages, computeSuffix);
    expect(computeCalls).toBe(4);
    expect(turn4Wire[7]).toBe(u6);
    expect(turn4Wire[7]?.content).toBe("Thanks!");
    expect(await store.getTurnEnvelope(jobId, 7)).toBe("");

    memorySuffix = "\n\n<memory>should never replace sealed empty suffix</memory>";
    const turn4Replay = await store.applyTurnEnvelopes(jobId, turn4Messages, computeSuffix);
    expect(computeCalls).toBe(4);
    expect(turn4Replay[7]).toBe(u6);
    expect(Buffer.from(JSON.stringify(turn4Replay)).equals(Buffer.from(JSON.stringify(turn4Wire)))).toBe(true);
  });

  test("handles messages without user turns and isolates per-job deletion", async () => {
    const store = await openStore();
    const job = store.createJob(request).job.id;
    let called = false;
    const noUsers = [{ role: "system", content: "only system" }];
    expect(
      await store.applyTurnEnvelopes(job, noUsers, () => {
        called = true;
        return "suffix";
      }),
    ).toEqual(noUsers);
    expect(called).toBe(false);

    const other = store.createJob(request).job.id;
    await store.sealTurnEnvelope(job, 1, () => " suffix-a");
    await store.sealTurnEnvelope(other, 1, () => " suffix-b");
    expect(await store.clearTurnEnvelopes(job)).toBe(1);
    expect(await store.getTurnEnvelope(job, 1)).toBeUndefined();
    expect(await store.getTurnEnvelope(other, 1)).toBe(" suffix-b");
  });

  test("reopening a host retains both cities’ sealed envelopes in PolSessionMetaDoc", async () => {
    const root = mkdtempSync(join(tmpdir(), "memory-revisions-"));
    closers.push(() => rmSync(root, { recursive: true, force: true }));
    const dbPath = join(root, "agent.sqlite");
    const agentStore = await openStore(dbPath);
    const { job } = agentStore.createJob(request);
    const { job: other } = agentStore.createJob({ ...request, city: "other", ask: "keep" });
    await agentStore.sealTurnEnvelope(job.id, 1, () => " sealed");
    await agentStore.sealTurnEnvelope(other.id, 1, () => " kept");
    expect(await agentStore.getTurnEnvelope(job.id, 1)).toBe(" sealed");
    const convId = (await agentStore.homeConversation(job.id)) as ConversationId;
    const metaBefore = await agentStore.runtime.harness.snapshot(PolSessionMetaDoc, convId, BACKGROUND_CONTEXT);
    expect(metaBefore?.envelopes).toEqual({ "1": " sealed" });
    await agentStore.close();
    const reopened = await openStore(dbPath);
    expect(await reopened.getTurnEnvelope(job.id, 1)).toBe(" sealed");
    expect(await reopened.sealTurnEnvelope(other.id, 1, () => " changed")).toBe(" kept");
  });

  test("skips synthetic tool-image user messages when locating lastUserIndex and replaying envelopes", async () => {
    const store = await openStore();
    const job = store.createJob(request).job.id;
    let computeCalls = 0;

    expect(isSyntheticToolImageMessage({ role: "user", content: SYNTHETIC_TOOL_IMAGE_CONTENT })).toBe(true);
    expect(isSyntheticToolImageMessage({ role: "user", content: OMITTED_TOOL_IMAGE_CONTENT })).toBe(true);
    expect(isSyntheticToolImageMessage({ role: "assistant", content: SYNTHETIC_TOOL_IMAGE_CONTENT })).toBe(false);
    expect(isSyntheticToolImageMessage({ role: "user", content: "Real user turn" })).toBe(false);

    const step1 = [
      { role: "system", content: "sys" },
      { role: "user", content: "Inspect shot.png" },
    ];
    const wired1 = await store.applyTurnEnvelopes(job, step1, () => {
      computeCalls += 1;
      return "\n<durable_memory>v1</durable_memory>";
    });
    expect(computeCalls).toBe(1);
    expect(wired1[1]?.content).toBe("Inspect shot.png\n<durable_memory>v1</durable_memory>");

    const step2 = [
      ...step1,
      { role: "assistant", content: "reading" },
      { role: "tool", content: "[image:image/png]" },
      { role: "user", content: SYNTHETIC_TOOL_IMAGE_CONTENT },
    ];
    const wired2 = await store.applyTurnEnvelopes(job, step2, () => {
      computeCalls += 1;
      return "\n<durable_memory>v2</durable_memory>";
    });
    expect(computeCalls).toBe(1);
    expect(wired2[1]?.content).toBe(wired1[1]?.content);
    expect(wired2[4]?.content).toBe(SYNTHETIC_TOOL_IMAGE_CONTENT);
    expect(await store.getTurnEnvelope(job, 4)).toBeUndefined();

    const step3 = [
      ...step1,
      { role: "assistant", content: "reading" },
      { role: "tool", content: "[image:image/png]" },
      { role: "user", content: OMITTED_TOOL_IMAGE_CONTENT },
    ];
    const wired3 = await store.applyTurnEnvelopes(job, step3, () => {
      computeCalls += 1;
      return "\n<durable_memory>v3</durable_memory>";
    });
    expect(computeCalls).toBe(1);
    expect(wired3[1]?.content).toBe(wired1[1]?.content);
    expect(wired3[4]?.content).toBe(OMITTED_TOOL_IMAGE_CONTENT);
  });
});
