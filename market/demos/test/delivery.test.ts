import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { adoptDeliverable } from "../src/adopt.ts";
import { recapPath } from "../src/client/shared.ts";
import * as demos from "../src/index.ts";
import type { DemosDeliverable, DemosTaskDetail } from "../src/model.ts";
import { projectHomeTurns } from "../src/turns.ts";

const city = "did:zu:city";
const me = "did:zu:coordinator";
const now = 105_000;
const notice: DemosDeliverable = {
  id: "notice",
  kind: "bulletin_notice",
  title: "Meeting",
  summary: "Reminder",
  createdAt: now,
  blobs: [],
  body: JSON.stringify({ title: "Meeting", text: "Doors open at noon." }),
};
const task: DemosTaskDetail = {
  job: "job",
  bot: "pol",
  owner: me,
  scope: "self",
  role: "clerk",
  state: "done",
  ask: "Draft a notice.",
  steps: 1,
  tokens: 10,
  plan: [],
  checkpoints: [],
  deliverables: [notice],
  events: [],
  createdAt: now,
  updatedAt: now,
};

function pairedTask() {
  const trigger = (seq: number, cid: string) => ({
    seq,
    at: now + seq,
    kind: "routine",
    data: JSON.stringify({
      recap: {
        id: "ab".repeat(16),
        from: [city + "~media"],
        event: city + "~talk",
        pictures: [{ cid, mime: "image/jpeg", size: 500, ref: city + "~media" }],
      },
    }),
  });
  const updated = {
    ...task,
    events: [trigger(1, "old"), trigger(2, "new")],
    deliverables: [
      {
        ...notice,
        kind: "post_article" as const,
        body: JSON.stringify({
          edition: "story",
          blocks: [
            { kind: "paragraph", text: "The workshop" },
            { kind: "image", cid: "new" },
          ],
        }),
      },
      {
        ...notice,
        id: "talk",
        kind: "post_article" as const,
        body: JSON.stringify({ edition: "manuscript", blocks: [{ kind: "paragraph", timeLabel: "0:20", text: "The first question" }] }),
      },
    ],
  };
  return { updated, trigger };
}

test("Open in Post follows refreshed sources without falling back to a withdrawn photograph", () => {
  const { updated, trigger } = pairedTask();
  expect(recapPath(updated)).toBe("/post/recap/job");
  expect(recapPath({ ...updated, events: [...updated.events, trigger(3, "replacement")] })).toBeUndefined();
  expect(recapPath({ ...updated, tainted: true })).toBeUndefined();
});

test("paired delivery keeps the drafts actionable without presenting a cached model reply as an Archive receipt", () => {
  const { updated } = pairedTask();
  const text = "已经写入档案馆并公开发布。";
  const done = { seq: 6, kind: "done", at: now, data: JSON.stringify({ text, verified: true }) };
  const prior = { seq: 0, kind: "done", at: now, data: JSON.stringify({ text: "The recording is available.", verified: true }) };
  const events = [
    prior,
    ...updated.events,
    ...updated.deliverables.map(({ id }, i) => ({
      seq: i + 3,
      kind: "deliverable",
      at: now,
      data: JSON.stringify({ id }),
    })),
    done,
  ];
  const current = { ...updated, events, text };
  const turns = projectHomeTurns(current);
  expect(turns.filter((turn) => turn.kind === "assistant").map((turn) => turn.text)).toEqual(["The recording is available."]);
  expect(turns.filter((turn) => turn.kind === "deliverable").map((turn) => turn.deliverable)).toEqual(updated.deliverables);
  expect(recapPath(current)).toBe("/post/recap/job");
  for (const snapshot of [
    { ...updated, text },
    { ...updated, text, events: [...updated.events, done] },
    { ...updated, text, events: [done] },
    { ...updated, text, events: [] },
    { ...updated, state: "running", deliverables: [], draftText: "It’s live for everyone." },
  ]) {
    expect(projectHomeTurns(snapshot).some((turn) => turn.kind === "assistant")).toBe(false);
  }
});

test("ordinary article batches keep their verified answers", () => {
  const { updated } = pairedTask();
  const deliverables = updated.deliverables.map((item) => ({ ...item, body: JSON.stringify({ text: item.title }) }));
  const text = "The first draft covers the workshop. The second covers the panel.";
  const done = { seq: 6, kind: "done", at: now, data: JSON.stringify({ text, verified: true }) };
  const turns = projectHomeTurns({ ...task, deliverables, events: [done], text });
  expect(turns.filter((turn) => turn.kind === "assistant")).toMatchObject([{ text }]);
});

async function device() {
  const dev = start(demos, { city, me, now, roles: ["coordinator"], offline: true });
  dev.seed(city, { type: "city/role", key: "coord", to: city, at: now - 1, body: { who: me, kind: "coordinator", ok: true } });
  await dev.settle();
  const input = { store: dev.ctx.store, data: dev.ctx.data, city: dev.ctx.city.now(), now, task, deliverable: notice };
  return { dev, input };
}

test("repeating an adoption reuses the verified destination and refuses changed content under the same ID", async () => {
  const { dev, input } = await device();
  try {
    const first = await adoptDeliverable(input);
    expect(first.ok).toBe(true);
    const again = await adoptDeliverable({ ...input, now: now + 10 });
    expect(again).toEqual(first);
    expect(dev.records("notice/post")).toHaveLength(1);
    const changed = { ...notice, body: JSON.stringify({ text: "Different content." }) };
    const updated = { ...task, deliverables: [changed] };
    expect(await adoptDeliverable({ ...input, task: updated, deliverable: changed })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(dev.records("notice/post")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("concurrent submissions share the same intent even before either caller has a receipt", async () => {
  const { dev, input } = await device();
  try {
    const [first, second] = await Promise.all([adoptDeliverable(input), adoptDeliverable(input)]);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(dev.records("notice/post")).toHaveLength(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
    expect((await dev.ctx.data.read("demos/local-receipts")).some((row) => row.value.target === "bulletin_notice")).toBe(true);
  } finally {
    dev.dispose();
  }
});

test("the original signed destination is checked before issuing a new operation for an older receipt", async () => {
  const { dev, input } = await device();
  try {
    const key = "old-notice";
    await input.store.write({ type: "notice/post", key, to: city, body: { title: "Meeting", text: "Doors open at noon." } });
    dev.seed(me, {
      type: "demos/receipt",
      key: "job~notice~bulletin_notice",
      to: city,
      body: {
        job: task.job,
        deliverableId: notice.id,
        bot: task.bot,
        role: task.role,
        scope: task.scope,
        kind: notice.kind,
        target: "bulletin_notice",
        title: notice.title,
        targetKeys: [key],
      },
    });
    await dev.settle();
    expect(await adoptDeliverable(input)).toMatchObject({ ok: true, data: { keys: [key] } });
    expect(dev.records("notice/post")).toHaveLength(1);
    expect(dev.records("demos/receipt")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("a stopped task or an incomplete notice cannot create a public record", async () => {
  const { dev, input } = await device();
  try {
    expect(await adoptDeliverable({ ...input, task: { ...task, state: "stopped" } })).toMatchObject({ ok: false });
    for (const text of ["", "x".repeat(4001)]) {
      const changed = { ...notice, body: JSON.stringify({ text }) };
      expect(await adoptDeliverable({ ...input, task: { ...task, deliverables: [changed] }, deliverable: changed })).toMatchObject({
        ok: false,
      });
    }
    expect(dev.records("notice/post")).toHaveLength(0);
  } finally {
    dev.dispose();
  }
});

test("a lost response after the signed destination write is reconciled before writing the receipt", async () => {
  const { dev, input } = await device();
  let writes = 0;
  const store: typeof input.store = {
    ...input.store,
    async write(record) {
      const header = await input.store.write(record);
      if (record.type === "notice/post" && ++writes === 1) throw new Error("Lost response");
      return header;
    },
  };
  try {
    expect(await adoptDeliverable({ ...input, store })).toMatchObject({ ok: false, error: { code: "outcome_unknown" } });
    expect(dev.records("notice/post")).toHaveLength(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
    expect(await adoptDeliverable({ ...input, store, now: now + 1 })).toMatchObject({ ok: true });
    expect(writes).toBe(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
    expect((await dev.ctx.data.read("demos/local-receipts")).some((row) => row.value.target === "bulletin_notice")).toBe(true);
  } finally {
    dev.dispose();
  }
});

test("loss of signing authority before the first write returns a conflict and sends nothing", async () => {
  const { dev, input } = await device();
  try {
    const refused = await adoptDeliverable({ ...input, stillAllowed: () => false });
    expect(refused).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(dev.records("notice/post")).toHaveLength(0);
    expect(await adoptDeliverable(input)).toMatchObject({ ok: true });
    expect(dev.records("notice/post")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("an unknown destination and a private draft cannot be published on retry", async () => {
  const { dev, input } = await device();
  let writes = 0;
  const store: typeof input.store = {
    ...input.store,
    async write() {
      writes++;
      throw new Error("Lost response");
    },
  };
  try {
    expect(await adoptDeliverable({ ...input, task: { ...task, tainted: true } })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    for (let step = 0; step < 2; step++) {
      expect(await adoptDeliverable({ ...input, store, now: now + step })).toMatchObject({ ok: false, error: { code: "outcome_unknown" } });
    }
    expect(writes).toBe(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
  } finally {
    dev.dispose();
  }
});

test("only a verified completion closes the turn, and pending publication does not get a success checkmark", () => {
  const events = [
    { seq: 1, kind: "assistant", at: now, data: JSON.stringify({ text: "Published.", awaitingVerification: true }) },
    {
      seq: 2,
      kind: "tool_result",
      at: now,
      data: JSON.stringify({ tool: "publish_city_notice", result: { published: false, pending: true } }),
    },
  ];
  const turns = projectHomeTurns({ ...task, events, state: "stopped", stopReason: "Check the destination." });
  expect(turns.some((turn) => turn.kind === "assistant")).toBe(false);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "deliverable", "status"]);
  expect(turns.at(-1)).toMatchObject({ status: "stopped", message: "Check the destination." });
  const confirmed = { seq: 3, kind: "done", at: now, data: JSON.stringify({ text: "Published.", verified: true }) };
  const delivered = projectHomeTurns({ ...task, events: [...events, confirmed] });
  expect(delivered.filter((turn) => turn.kind === "assistant")).toMatchObject([{ text: "Published." }]);
});
