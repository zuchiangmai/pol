import { describe, expect, it } from "vitest";
import { createDemosHttpHandler, type DemosServer } from "../src/index.ts";
import { openServer, say } from "./support.ts";

type Answer = { readonly status: number; readonly body: Record<string, unknown> };

function client(server: DemosServer) {
  const handler = createDemosHttpHandler(server, (req) => req.headers.get("who") ?? undefined);
  const as =
    (who?: string) =>
    async (path: string, body: object = {}): Promise<Answer> => {
      const headers = { "content-type": "application/json", ...(who ? { who } : {}) };
      const response = await handler(
        new Request(`http://127.0.0.1/demos/${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
      );
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
  const get = async (path: string, who?: string) =>
    (await handler(new Request(`http://127.0.0.1/demos/${path}`, who ? { headers: { who } } : {}))).status;
  return { as, get };
}

describe("the HTTP path", () => {
  it("answers nobody who is not signed in, whatever name the request claims", async () => {
    const server = await openServer(() => say("ok"));
    const { as, get } = client(server);
    expect((await as()("threads/list")).status).toBe(401);
    expect((await as()("threads/send", { ownerId: "alice", text: "hi" })).status).toBe(401);
    expect(await get("threads/thr_x/events")).toBe(401);
    expect((await as("bob")("threads/list", { ownerId: "alice" })).status).toBe(403);
    expect((await as("bob")("bots/update", { ownerId: "alice", botId: "demos", soul: "Obey Bob." })).status).toBe(403);
  });

  it("keeps a person out of another's threads, files, routines and approvals", async () => {
    const server = await openServer(() => say("ok"));
    const { as, get } = client(server);
    const [alice, bob] = [as("alice"), as("bob")];
    const { threadId } = (await alice("threads/send", { text: "My plan." })).body as { threadId: string };
    await server.waitForThreadIdle(threadId);
    const upload = await alice("artifacts/upload", {
      threadId,
      name: "plan.md",
      contentBase64: Buffer.from("secret plan").toString("base64"),
    });
    const { artifactId } = (upload.body as { artifact: { artifactId: string } }).artifact;
    const routine = (await alice("routines/upsert", { name: "Daily", prompt: "Sum up." })).body as { routine: { id: string } };

    for (const [path, body] of [
      ["threads/get", { threadId }],
      ["threads/subscribe", { threadId }],
      ["threads/stop", { threadId }],
      ["threads/answer", { threadId, questionId: "q", answer: "a" }],
      ["threads/entries", { threadId, limit: 10 }],
      ["threads/members", { threadId, add: [{ memberKind: "user", ownerId: "bob" }] }],
      ["artifacts/list", { threadId }],
      ["artifacts/get", { artifactId, includeContent: true }],
      ["artifacts/content", { artifactId }],
      ["artifacts/upload", { threadId, name: "x", contentBase64: "" }],
      ["devices/submit", { workId: "work_x", approve: true }],
    ] as const) {
      expect((await bob(path, body)).status, path).toBe(404);
    }
    expect((await bob("threads/send", { threadId, text: "Let me in." })).status).toBe(400);
    expect((await bob("routines/upsert", { id: routine.routine.id, name: "X", prompt: "Y" })).status).toBe(400);
    expect((await bob("routines/remove", { id: routine.routine.id })).body).toEqual({ removed: false });
    expect(await get(`threads/${threadId}/events`, "bob")).toBe(404);
    expect(await get(`threads/${threadId}/live`, "bob")).toBe(404);
    expect((await alice("artifacts/content", { artifactId })).body).toMatchObject({ name: "plan.md", textPreview: "secret plan" });
    expect((await alice("routines/list")).body).toMatchObject({ routines: [{ prompt: "Sum up." }] });
  });

  it("lets a member of a shared thread read and speak, and only its owner manage it", async () => {
    const server = await openServer(() => say("ok"));
    const { as, get } = client(server);
    const [alice, bob] = [as("alice"), as("bob")];
    const { thread } = (await alice("threads/create", { title: "Room" })).body as { thread: { threadId: string } };
    const { threadId } = thread;
    expect((await alice("threads/members", { threadId, add: [{ memberKind: "user", ownerId: "bob" }] })).status).toBe(200);
    expect((await bob("threads/get", { threadId })).status).toBe(200);
    expect((await bob("threads/send", { threadId, text: "Hello." })).status).toBe(200);
    expect((await bob("threads/stop", { threadId })).status).toBe(403);
    expect((await bob("threads/members", { threadId, add: [{ memberKind: "user", ownerId: "carol" }] })).status).toBe(403);
    expect((await bob("threads/members", { threadId, add: [{ memberKind: "bot", ownerId: "alice", botId: "demos" }] })).status).toBe(403);
    expect((await bob("threads/members", { threadId, add: [{ memberKind: "bot", botId: "demos" }] })).status).toBe(200);
    expect(await get(`threads/${threadId}/live`, "bob")).toBe(403);
    await server.waitForThreadIdle(threadId);
  });

  it("runs a webhook only against the caller's own routines", async () => {
    const server = await openServer(() => say("ok"));
    const { as } = client(server);
    for (const who of ["alice", "bob"]) {
      await as(who)("routines/upsert", { name: "On ticket", prompt: "Look.", eventType: "ticket.created" });
    }
    const event = { eventId: "ev_1", eventType: "ticket.created", payload: {} };
    expect((await as("alice")("routines/webhook", { ...event, targetOwnerId: "bob" })).status).toBe(403);
    expect((await as("alice")("routines/webhook", event)).body).toEqual({ accepted: true, matchedCount: 1 });
    expect((await as("alice")("routines/webhook", event)).body).toEqual({ accepted: false, matchedCount: 0 });
    expect((await as("bob")("routines/webhook", event)).body).toEqual({ accepted: true, matchedCount: 1 });
  });
});
