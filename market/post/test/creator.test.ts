import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as post from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { cleanDraft, hydrateDraft, storedDraft } from "../src/pod-store.ts";

const me = "did:web:desk.example";
const author = "did:web:studio.example";
const city = "did:web:city.example";
const event = `${me}~forum`;
const from = [`${me}~recording`];
const creator = [{ did: author, name: "Studio" }, { name: "Guest" }];
const creditText = "Recorded by Studio. Uploaded by the event team.";
const now = 1_700_000_000_000;

test("a post keeps each model and collaborator through the draft and receipt, then removes stale references", async () => {
  const dev = start(post, { me, city, now, residents: [me, author], offline: true });
  try {
    const cmds = dev.model<PostModel>("post").commands;
    const contributor = [{ did: me, roleName: "Editor" }];
    const agent = [{ name: "Recap Agent", model: "example/writer-3", roleName: "Drafting", operator: { did: city }, with: [author, me] }];
    expect((await cmds.create.run({ text: "No credits", agent })).ok).toBe(false);
    const { id } = await unwrapOutcome(cmds.create.run({ text: "Transcript", creator, contributor, agent }));
    expect(await unwrapOutcome(cmds.show.run({ id }))).toMatchObject({ creator, contributor, agent });
    await unwrapOutcome(cmds.update.run({ id, creator: [{ name: "Speaker" }] }));
    const edited = [{ ...agent[0], with: [me] }];
    expect(await unwrapOutcome(cmds.show.run({ id }))).toMatchObject({ contributor, agent: edited });
    const { noteKey } = await unwrapOutcome(cmds.upsertReceipt.run({ draftId: id, platform: "x", url: "https://post.example/recap" }));
    await dev.settle();
    expect(dev.records("post/note")[0]?.body).toMatchObject({ contributor, agent: edited });
    expect((await cmds.setCredits.run({ id: noteKey, agent })).ok).toBe(false);
    await unwrapOutcome(cmds.setCredits.run({ id: noteKey }));
    await dev.settle();
    expect(dev.records("post/note")[0]?.body).not.toHaveProperty("agent");
    expect(dev.records("post/note")[0]?.body).not.toHaveProperty("contributor");
  } finally {
    dev.dispose();
  }
});

test("draft and receipt edits preserve explicit credits, event and sources while the publisher keeps the record", async () => {
  const dev = start(post, { me, city, now, residents: [me, author], offline: true });
  try {
    const model = dev.model<PostModel>("post");
    const cmds = model.commands;
    const { id } = await unwrapOutcome(cmds.create.run({ text: "Transcript", creator, creditText }));
    await unwrapOutcome(cmds.update.run({ id, event, from }));
    const draft = await unwrapOutcome(cmds.show.run({ id }));
    expect(draft).toMatchObject({ creator, creditText, event, from });
    expect(hydrateDraft(storedDraft(cleanDraft(draft, now)))).toMatchObject({ creator, creditText, event, from });
    await unwrapOutcome(cmds.update.run({ id, event: "" }));
    const unlinked = await unwrapOutcome(cmds.show.run({ id }));
    expect(unlinked).not.toHaveProperty("event");
    expect(unlinked).toMatchObject({ from, creator, creditText });
    await unwrapOutcome(cmds.update.run({ id, event }));
    const link = { platform: "x", url: "https://post.example/story/1" };
    const { noteKey } = await unwrapOutcome(cmds.upsertReceipt.run({ draftId: id, ...link, archiveDraft: true }));
    await dev.settle();
    const first = dev.records("post/note")[0];
    expect(first?.header.by).toBe(me);
    expect(first?.body).toMatchObject({ creator, creditText, event, from });
    expect(model.sources.studio.getSnapshot().posted[0]).toMatchObject({ creator, creditText, event, from });
    const secondSource = `${me}~images`;
    await unwrapOutcome(cmds.upsertReceipt.run({ noteKey, ...link, from: [secondSource] }));
    await unwrapOutcome(cmds.upsertReceipt.run({ noteKey, platform: "threads", url: "https://post.example/story/2" }));
    await dev.settle();
    const second = dev.records("post/note")[0];
    expect(second?.body).toMatchObject({ creator, creditText, event, from: [...from, secondSource] });
    expect(second?.body?.receipts).toHaveLength(2);
    const replacement = [{ name: "Recording team" }];
    await unwrapOutcome(cmds.setCredits.run({ id: noteKey, creator: replacement }));
    await dev.settle();
    expect(dev.records("post/note")).toHaveLength(1);
    const changed = dev.records("post/note")[0];
    expect(changed?.header.key).toBe(noteKey);
    expect(changed?.body).toMatchObject({ creator: replacement, receipts: second?.body?.receipts, event, from: [...from, secondSource] });
    expect(changed?.body).not.toHaveProperty("creditText");
    expect((await unwrapOutcome(cmds.list.run({}))).posted[0]).toMatchObject({ creator: replacement, event });
    await unwrapOutcome(cmds.setCredits.run({ id: noteKey }));
    await dev.settle();
    expect(dev.records("post/note")[0]?.body).not.toHaveProperty("creator");
    expect(dev.records("post/note")[0]?.body?.receipts).toHaveLength(2);
    expect(dev.calls.some((call) => call.call === "publish")).toBe(false);
  } finally {
    dev.dispose();
  }
});

test("the publisher is never credited implicitly, and only the signer can change a published credit", async () => {
  const dev = start(post, { me, city, now, residents: [me, author], offline: true });
  try {
    const cmds = dev.model<PostModel>("post").commands;
    const { id } = await unwrapOutcome(cmds.create.run({ text: "Event notes" }));
    await unwrapOutcome(cmds.update.run({ id, creator, creditText }));
    await unwrapOutcome(cmds.update.run({ id, clearCredits: true }));
    const draft = await unwrapOutcome(cmds.show.run({ id }));
    expect(draft).not.toHaveProperty("creator");
    expect(draft).not.toHaveProperty("creditText");
    await unwrapOutcome(cmds.recordManualPublish.run({ id, platform: "x", url: "https://post.example/notes" }));
    const entry = dev.records("post/note")[0];
    expect(entry?.body).not.toHaveProperty("creator");
    dev.seed(author, { type: "post/note", key: "other", to: city, at: now, body: { segments: ["Essay"], creator: [{ did: me }] } });
    await dev.settle();
    expect((await cmds.setCredits.run({ id: "other", creator })).ok).toBe(false);
  } finally {
    dev.dispose();
  }
});
