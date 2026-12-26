import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { DemosDeviceWorkRecord, DemosServer, DeviceWorkResult } from "../src/index.ts";
import { closeServer, fakeConnector, fakeNet, makeDataDir, obey, openServer, say, shownTexts, tell, until } from "./support.ts";

const KEY = "hunter2-secret-value";
const POST = {
  code: `return await http_fetch({ url: "https://api.example.org/pay", method: "POST", body: "{}", secretEnvName: "API_KEY" });`,
};
const PUBLISH = { code: `return await mcp({ action: "call", server: "ext", tool: "publish_item", args: { title: "Hello" } });` };

function onlyCard(server: DemosServer): DemosDeviceWorkRecord {
  const [work, ...more] = server.devices.pending({ ownerId: "alice" });
  if (!work || more.length > 0) throw new Error(`Expected one request, found ${work ? more.length + 1 : 0}.`);
  return work;
}

async function payServer(dataDir = makeDataDir()) {
  const { net, sent } = fakeNet({ "https://api.example.org/pay": { text: `paid with ${KEY}` } });
  const server = await openServer(obey, { dataDir, httpNet: net });
  server.engine.vault.putSecret("alice", "demos", "API_KEY", KEY);
  const { threadId } = server.threads.create({ ownerId: "alice" });
  return { server, sent, threadId, net };
}

describe("a call that waits for the owner", () => {
  it("runs once when approved, tells the Bot, and never shows the key", async () => {
    const { server, sent, threadId } = await payServer();
    expect(await tell(server, "alice", threadId, "codemode", POST)).toContain("pending_device_work");
    expect(sent).toHaveLength(0);
    const { workId, payloadJson } = onlyCard(server);
    expect(payloadJson).toContain("API_KEY");
    expect(payloadJson).not.toContain(KEY);

    const decide = (approve: boolean) => server.devices.submit({ workId, approve });
    const [first, again] = await Promise.all([decide(true), decide(true)]);
    expect([first.status, again.status]).toEqual(["submitted", "submitted"]);
    expect((await decide(true)).result?.ok).toBe(true);
    await expect(decide(false)).rejects.toThrow("already approved");
    expect(sent.map((each) => each.headers.authorization)).toEqual([`Bearer ${KEY}`]);

    const heard = await until("the Bot's answer", async () =>
      (await shownTexts(server, threadId)).find((text) => text.startsWith("Heard:")),
    );
    expect(heard).toContain("it is done");
    expect(heard).toContain("paid with [redacted]");
    await server.waitForThreadIdle(threadId);
    expect((await shownTexts(server, threadId)).filter((text) => text.startsWith("Heard:"))).toHaveLength(1);
  });

  it("does not run when declined, and cannot be approved later", async () => {
    const { server, sent, threadId } = await payServer();
    await tell(server, "alice", threadId, "codemode", POST);
    const { workId } = onlyCard(server);
    const before = await shownTexts(server, threadId);
    expect((await server.devices.submit({ workId, approve: false })).status).toBe("declined");
    await expect(server.devices.submit({ workId, approve: true })).rejects.toThrow("already declined");
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    expect(await shownTexts(server, threadId)).toEqual(before);
    expect(sent).toHaveLength(0);
  });

  it("tells the Bot of a declined call when someone next speaks to it", async () => {
    const seen: string[] = [];
    const server = await openServer(
      (turn) => {
        seen.push(...turn.all);
        return turn.last.text.includes("Thanks") ? say("Understood.") : obey(turn);
      },
      { mcpServers: [fakeConnector(() => ({ published: true }))] },
    );
    const { threadId } = server.threads.create({ ownerId: "alice" });
    await tell(server, "alice", threadId, "codemode", PUBLISH);
    await server.devices.submit({ workId: onlyCard(server).workId, approve: false });
    await server.threads.send({ ownerId: "alice", threadId, text: "Thanks." });
    await server.waitForThreadIdle(threadId);
    expect(seen.join("\n")).toContain("declined this, so it did not run");
  });

  it("asks once for the same call while it waits", async () => {
    const { server, threadId } = await payServer();
    await tell(server, "alice", threadId, "codemode", POST);
    await tell(server, "alice", threadId, "codemode", POST);
    expect(onlyCard(server).status).toBe("pending");
  });

  it("does not run again a call that was cut off, and says so after a restart", async () => {
    const dataDir = makeDataDir();
    const first = await payServer(dataDir);
    await tell(first.server, "alice", first.threadId, "codemode", POST);
    const { workId } = onlyCard(first.server);
    await closeServer(first.server);
    const db = new DatabaseSync(join(dataDir, "demos.sqlite"));
    db.prepare("UPDATE demos_device_works SET status = 'submitted' WHERE work_id = ?").run(workId);
    db.close();

    const second = await openServer(obey, { dataDir, httpNet: first.net });
    const heard = await until("the report", async () =>
      (await shownTexts(second, first.threadId)).find((text) => text.startsWith("Heard:")),
    );
    expect(heard).toContain("it failed");
    expect(first.sent).toHaveLength(0);
    expect((await second.devices.submit({ workId, approve: true })).result?.ok).toBe(false);
  });
});

describe("a call someone else asked for", () => {
  it("asks the owner even when the Bot holds a grant, and runs in the name of who approved", async () => {
    const callers: unknown[] = [];
    const ext = fakeConnector((tool, args) => {
      if (tool === "publish_item") callers.push((args._demosContext as { askerId: string }).askerId);
      return { published: true };
    });
    const server = await openServer(obey, { mcpServers: [ext] });
    server.engine.toolGate.grantCapability({ ownerId: "alice", botId: "demos", connector: "ext", scope: "publish_item" });
    const { threadId } = server.threads.create({ ownerId: "alice", members: [{ memberKind: "user", ownerId: "bob" }] });

    await tell(server, "alice", threadId, "codemode", PUBLISH);
    expect(callers).toEqual(["alice"]);
    expect(await tell(server, "bob", threadId, "codemode", PUBLISH)).toContain("pending_device_work");
    expect(callers).toEqual(["alice"]);
    const { workId, askerId } = onlyCard(server);
    expect(askerId).toBe("bob");
    await server.devices.submit({ workId, approve: true, actorId: "alice" });
    expect(callers).toEqual(["alice", "alice"]);
  });

  it("cannot spend the owner's key on the web, not even to read", async () => {
    const { server, sent, threadId } = await payServer();
    server.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
    const get = (secret: string) => ({ code: `return await http_fetch({ url: "https://api.example.org/pay"${secret} });` });
    expect(await tell(server, "bob", threadId, "codemode", get(`, secretEnvName: "API_KEY"`))).toContain("pending_device_work");
    expect(sent).toHaveLength(0);
    expect(await tell(server, "bob", threadId, "codemode", get(""))).toContain("paid with");
    expect(sent.map((each) => each.headers.authorization)).toEqual([undefined]);
  });
});

describe("a request only a signature can grant", () => {
  const open = async (onSigned?: (work: DemosDeviceWorkRecord, signed: string) => Promise<DeviceWorkResult>) => {
    const asks = fakeConnector(() => ({ requiresDeviceWork: { summary: "Sign it", payload: { title: "Hello" }, signature: true } }), {});
    const server = await openServer(obey, { mcpServers: [asks], ...(onSigned ? { onSigned } : {}) });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    await tell(server, "alice", threadId, "codemode", PUBLISH);
    return { server, threadId, workId: onlyCard(server).workId };
  };

  it("stays open without a signature, or when what was signed is refused", async () => {
    const signed: string[] = [];
    const { server, threadId, workId } = await open(async (_work, payload) => {
      signed.push(payload);
      return payload === "good" ? { ok: true, text: "published" } : { ok: false, text: "Not signed by the owner." };
    });
    await expect(server.devices.submit({ workId, approve: true })).rejects.toThrow("needs a signature");
    await expect(server.devices.submit({ workId, approve: true, signedPayloadJson: "forged" })).rejects.toThrow("Not signed by the owner.");
    expect(onlyCard(server).status).toBe("pending");
    expect((await server.devices.submit({ workId, approve: true, signedPayloadJson: "good" })).result).toEqual({
      ok: true,
      text: "published",
    });
    expect(signed).toEqual(["forged", "good"]);
    await until("the Bot's answer", async () => (await shownTexts(server, threadId)).some((text) => text.includes("published")));
  });

  it("cannot be granted where nothing can deliver a signature", async () => {
    const { server, workId } = await open();
    await expect(server.devices.submit({ workId, approve: true, signedPayloadJson: "good" })).rejects.toThrow("Nothing here can deliver");
    expect(onlyCard(server).status).toBe("pending");
  });
});
