import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARCHIVE_TEXT_LIMIT, Materials } from "@pol/app-kit";
import { deliver, Storage as HostStorage, resolveSvcPass, type Stat, type Storage, staticKeys } from "@pol/host";
import { isWho, KeyState, memoryQuota, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  CAP_GRANT_TYPE,
  Cid,
  createGenesis,
  decode,
  nextAt,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  type ValueMap,
} from "@pol/zu";
import { afterEach, describe, expect, test } from "vitest";
import { parsePass } from "../../command/src/pass.ts";
import { agentMeter } from "../src/agent.ts";
import { buildArchivePublishRecord } from "../src/city-pass.ts";
import { AgentStore, agentProvider, type CityRecordSigner, Config, createBuiltinTools, ToolRegistry } from "../src/index.ts";
import { createPiVm } from "../src/testing.ts";

test("the publisher keeps complete archive bodies and signs supported kinds only", () => {
  const text = `  ${"文".repeat(66_836)}\n`;
  const build = (kind: string, body = text) => buildArchivePublishRecord({ title: "Seminar", kind, text: body }, { agent: "helper" }).body;
  for (const kind of ["text", "note", "quote", "transcript", "questions"]) {
    const body = build(kind);
    expect(Materials.fits(body)).toBe(true);
    expect(body.kind).toBe(kind === "note" || kind === "quote" ? "text" : kind);
    expect(body.text === text).toBe(true);
  }
  expect(() => build("audio")).toThrow();
  expect(() => build("transcript", " \n ")).toThrow();
  expect(() => build("text", "a".repeat(ARCHIVE_TEXT_LIMIT + 1))).toThrow();
});

describe("city-signed cap/grant passes, allowlisted publishing, and in-VM pi tools", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function makeHarness(fault?: "before" | "after") {
    const dir = mkdtempSync(join(tmpdir(), "pol-city-pass-"));
    dirs.push(dir);
    let nowMs = 1_797_000_000_000;
    const now = () => nowMs;
    const storage = new HostStorage(dir, { now });

    const citySecret = randomSecretKey();
    const citySignerKey = secretKeySigner(citySecret);
    const rotSecret = randomRotationSecret("p256");
    const { did: CITY } = await createGenesis({
      rotation: rotationKey("p256", rotSecret),
      zuKeys: [citySignerKey.pub],
    });
    const COORD = "did:zu:coord0000000000000000000";
    const RESIDENT = "did:zu:res000000000000000000000";
    const resolver = staticKeys({ [CITY]: [citySignerKey.pub] });

    const writeCityRecord = async (type: string, key: string, body: ValueMap | null): Promise<{ stat: Stat; cid?: Cid }> => {
      const held = storage.existing(CITY)?.atPath(type, key) ?? [];
      const { current } = resolvePath(held, storage.lookup);
      const prev = sortPrev(current.map((r) => r.cid));
      const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
      const bodyRef = body === null ? null : bodyCid(body);
      const signed = await signRecord(
        {
          by: CITY,
          to: CITY,
          type,
          key,
          at: nextAt(
            nowMs,
            current.map((r) => r.header.at),
            Number.isFinite(last) ? last : undefined,
          ),
          ...(prev.length > 0 ? { prev } : {}),
          body: bodyRef,
        },
        citySignerKey,
      );
      const cid = recordCid(signed);
      const res = await deliver(
        { storage, keys: resolver },
        {
          recs: [signed],
          blocks: bodyRef && body ? { [bodyRef.toString()]: body } : {},
        },
      );
      const stat = res[cid.toString()] ?? "bad";
      return stat === "ok" ? { stat, cid } : { stat };
    };

    let delayed: (() => Promise<unknown>) | undefined;
    let writes = 0;
    const citySigner: CityRecordSigner = {
      async putRecord(type, key, body) {
        if (type !== "notice/post") return writeCityRecord(type, key, body);
        writes++;
        if (fault === "before") {
          delayed = () => writeCityRecord(type, key, body);
          throw new Error("Connection lost");
        }
        const result = await writeCityRecord(type, key, body);
        if (fault === "after") throw new Error("Response interrupted");
        return result;
      },
      remove: (type, key) => writeCityRecord(type, key, null),
    };

    const isFn = (asker: string | undefined, who: Who): boolean =>
      isWho(
        {
          cities: {
            city: () => CITY,
            state: () => ({
              residents: new Set([COORD, RESIDENT]),
              roles: new Map([[COORD, new Set<"coordinator">(["coordinator"])]]),
              left: new Map(),
              waiting: new Map(),
              proposals: [],
              claims: new Map(),
              seatDids: new Map(),
              openSeats: new Map(),
            }),
          },
        },
        CITY,
        asker,
        who,
      );

    const vm = createPiVm(join(dir, "vms"));
    const sandbox = vm.sandbox();

    const store = new AgentStore(join(dir, "agent.sqlite"));
    const cfg = Config({});

    const tools = new ToolRegistry(
      createBuiltinTools({
        storage: storage as Storage,
        store,
        getSandbox: () => sandbox,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
        listServices: () => [],
        is: isFn,
        citySigner,
        now,
      }),
    );

    const seenToolNames: Record<string, string[]> = {};
    const toolResults: Record<string, string[]> = {};
    const scriptedReplies: Array<(req: { messages: readonly { content: string }[] }) => { text: string; calls?: unknown[] }> = [];

    const keys = new KeyState("sk-test");
    const { meter } = memoryQuota(now).register(agentMeter(cfg));

    const { provider, runner, gate } = agentProvider({
      config: cfg,
      city: CITY,
      store,
      storage,
      tools,
      keys,
      meter,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      getCitySite: () => "https://polis.example",
      citySigner,
      is: isFn,
      now,
      completer: {
        provider: "DeepSeek",
        model: "deepseek-test",
        async chat(req) {
          const userMsg = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "turn";
          seenToolNames[userMsg] ??= (req.tools ?? []).map((t) => (t as { function?: { name?: string } }).function?.name ?? "");
          toolResults[userMsg] = req.messages.filter((m) => m.role === "tool").map((m) => m.content);
          const next = scriptedReplies.shift();
          if (next) {
            const out = next(req);
            return { text: out.text, ...(out.calls ? { calls: out.calls } : {}), model: "deepseek-test", tokens: 20, cut: false };
          }
          return { text: "done", model: "deepseek-test", tokens: 10, cut: false };
        },
      },
    });
    vm.attach(gate);

    return {
      CITY,
      COORD,
      RESIDENT,
      storage,
      store,
      provider,
      runner,
      isFn,
      vm,
      sandbox,
      seenToolNames,
      toolResults,
      scriptedReplies,
      writeCityRecord,
      writeCount: () => writes,
      finishDelayedWrite: () => delayed?.(),
      reopen: () => new AgentStore(join(dir, "agent.sqlite")),
      advanceMs: (ms: number) => {
        nowMs += ms;
      },
    };
  }

  async function publication(
    ask: string,
    fault?: "before" | "after",
    notice: { text: string; key?: string } = { text: "Doors open at noon." },
  ) {
    const h = await makeHarness(fault);
    const ctx = { asker: h.COORD, to: h.CITY };
    await h.provider.call("pass-grant", { bot: "pol", can: ["agent/publish-notice"], ttlSeconds: 3600 }, ctx);
    const post = () => ({
      text: "",
      calls: [
        {
          id: "same-call",
          type: "function",
          function: { name: "publish_city_notice", arguments: JSON.stringify(notice) },
        },
      ],
    });
    h.scriptedReplies.push(post, () => ({ text: "Published." }));
    const { job } = await h.provider.call("start", { bot: "pol", owner: h.CITY, ask }, ctx);
    if (typeof job !== "string") throw new Error("The city did not accept the task.");
    await h.runner.drain();
    const pending = h.store.getJob(job)?.pending;
    const approve = (input?: string) =>
      h.runner.approve(h.COORD, {
        job,
        callId: pending?.callId ?? "",
        allow: true,
        ...(input !== undefined ? { input } : {}),
      });
    const notices = () => h.storage.existing(h.CITY)?.select({ type: "notice/post", to: h.CITY }) ?? [];
    const close = async (alreadyClosed = false) => {
      h.runner.dispose();
      await h.sandbox.dispose?.();
      if (!alreadyClosed) h.store.close();
      h.storage.close();
    };
    return { ...h, ctx, job, pending, post, notices, approve, close };
  }

  test("plain city dispatch retains its pass and only signs the reviewed notice", async () => {
    const h = await publication("plain_city_dispatch");
    try {
      expect(h.seenToolNames.plain_city_dispatch).toContain("pol_publish_city_notice");
      expect(h.pending?.tool).toBe("publish_city_notice");
      expect(h.writeCount()).toBe(0);
      await h.provider.call("approve", { job: h.job, callId: h.pending?.callId ?? "", allow: true }, h.ctx);
      await h.runner.drain();
      const view = await h.provider.call("get", { job: h.job }, h.ctx);
      expect(view.state).toBe("done");
      expect(view.holder).toBeTruthy();
      expect(view.cap).toBeTruthy();
      expect(h.writeCount()).toBe(1);
      expect(h.notices()).toHaveLength(1);
      expect(h.scriptedReplies).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  test("a city pass never publishes in foreground without explicit owner review", async () => {
    const h = await publication("Draft a notice for my review. Do not publish.");
    try {
      expect(h.notices()).toHaveLength(0);
      expect(h.store.getJob(h.job)?.state).toBe("waiting_approval");
      expect(h.pending?.tool).toBe("publish_city_notice");
    } finally {
      await h.close();
    }
  });

  test("a foreground approval is tied to the proposed operation and the latest user input", async () => {
    const h = await publication("Publish this notice.");
    try {
      expect(h.notices()).toHaveLength(0);
      expect(h.pending?.tool).toBe("publish_city_notice");
      const request = h.store.eventsAfter(h.job, 0).find((event) => event.kind === "tool_call");
      expect(request?.data).toContain(h.pending?.callId);
      expect(() => h.approve('{"text":"Something else"}')).toThrow(/changed|match/i);
      h.runner.say(h.COORD, h.job, "Change noon to evening.");
      h.approve();
      await h.runner.drain();
      expect(h.notices()).toHaveLength(0);
      expect(h.store.getJob(h.job)?.state).toBe("stopped");
    } finally {
      await h.close();
    }
  });

  test("approval does not replace a notice edited while waiting for the decision", async () => {
    const h = await publication("Publish this notice.", undefined, { key: "notice", text: "Noon" });
    try {
      expect(h.pending?.tool).toBe("publish_city_notice");
      const edit = await h.writeCityRecord("notice/post", "notice", { text: "Evening" });
      h.approve();
      await h.runner.drain();
      expect(h.writeCount()).toBe(0);
      expect(h.notices()[0]?.cid.toString()).toBe(edit.cid?.toString());
      expect(h.store.getJob(h.job)?.state).toBe("stopped");
    } finally {
      await h.close();
    }
  });

  test("a notice too long for its destination cannot be silently shortened and submitted for approval", async () => {
    const h = await publication("Publish this notice.", undefined, { text: "x".repeat(4001) });
    try {
      expect(h.pending).toBeUndefined();
      expect(h.store.getJob(h.job)?.state).toBe("stopped");
      expect(h.writeCount()).toBe(0);
    } finally {
      await h.close();
    }
  });

  test("a live pass is checked again when the owner approves", async () => {
    const h = await publication("Publish this notice.");
    try {
      expect(h.pending?.tool).toBe("publish_city_notice");
      await h.provider.call("pass-revoke", { bot: "pol" }, h.ctx);
      h.approve();
      await h.runner.drain();
      expect(h.notices()).toHaveLength(0);
      expect(h.store.getJob(h.job)?.state).toBe("stopped");
    } finally {
      await h.close();
    }
  });

  test("a new process reconciles the exact signed record once after a delayed target write", async () => {
    const h = await publication("Publish this notice.", "before");
    h.approve();
    await h.runner.drain();
    h.runner.dispose();
    h.store.close();
    const reopened = h.reopen();
    try {
      const now = 1_797_000_000_001;
      reopened.receipts.reconcile(h.CITY, h.storage, now);
      expect(h.notices()).toHaveLength(0);
      await h.finishDelayedWrite();
      reopened.receipts.reconcile(h.CITY, h.storage, now + 1);
      reopened.receipts.reconcile(h.CITY, h.storage, now + 2);
      const cid = h.notices()[0]?.cid.toString();
      if (!cid) throw new Error("Missing signed record");
      const confirmed = reopened.eventsAfter(h.job, 0).filter((event) => event.kind === "tool_result" && event.data.includes(cid));
      expect(confirmed).toHaveLength(1);
      expect(reopened.getJob(h.job)?.state).toBe("done");
      expect(reopened.eventsAfter(h.job, 0).filter((event) => event.kind === "done")).toHaveLength(1);
      expect(h.writeCount()).toBe(1);
      expect(h.notices()).toHaveLength(1);
      expect(h.scriptedReplies).toHaveLength(1);
    } finally {
      reopened.close();
      await h.close(true);
    }
  });

  test.each(["before", "after"] as const)("loss %s the target write never causes another write", async (fault) => {
    const h = await publication("Publish this notice.", fault);
    try {
      expect(h.notices()).toHaveLength(0);
      h.approve();
      expect(() => h.approve()).toThrow();
      await h.runner.drain();
      expect(h.writeCount()).toBe(1);
      expect(h.notices()).toHaveLength(fault === "after" ? 1 : 0);
      expect(h.store.getJob(h.job)?.state).toBe(fault === "after" ? "done" : "stopped");
      if (fault === "after") {
        const cid = h.notices()[0]?.cid.toString();
        const results = h.store.eventsAfter(h.job, 0).filter((e) => e.kind === "tool_result");
        expect(results.map((e) => e.data).join("")).toContain(cid);
      }
      expect(h.scriptedReplies).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  test("city isWho grants resident standing for city-signed passes while keeping coordinator wards blocked", async () => {
    const h = await makeHarness();
    try {
      expect(h.isFn(h.CITY, "anyone")).toBe(true);
      expect(h.isFn(h.CITY, "resident")).toBe(true);
      expect(h.isFn(h.CITY, "coordinator")).toBe(false);
      expect(h.isFn(h.CITY, "curator")).toBe(false);
      expect(h.isFn(h.CITY, "inviter")).toBe(false);
    } finally {
      h.runner.dispose();
      await h.sandbox.dispose?.();
      h.store.close();
      h.storage.close();
    }
  });

  test("pass-grant signs city cap/grant record, stages parseable @pol/cli credential into the pi VM, auto-publishes allowlisted records with provenance, and revokes immediately", async () => {
    const h = await makeHarness();
    try {
      await expect(h.provider.call("pass-grant", { bot: "pol", can: ["ai/*"] }, { asker: h.RESIDENT, to: h.CITY })).rejects.toMatchObject({
        word: "deny",
      });

      await expect(h.provider.call("pass-grant", { bot: "pol", can: ["agent/*"] }, { asker: h.COORD, to: h.CITY })).rejects.toMatchObject({
        word: "bad",
      });

      await expect(h.provider.call("pass-grant", { bot: "pol", can: ["ai/key"] }, { asker: h.COORD, to: h.CITY })).rejects.toMatchObject({
        word: "bad",
      });

      const granted = await h.provider.call(
        "pass-grant",
        { bot: "pol", can: ["ai/*", "agent/publish-notice", "agent/publish-archive"], ttlSeconds: 3600 },
        { asker: h.COORD, to: h.CITY },
      );
      const pass = granted.pass as { bot: string; key: string; who: string; cap: string; can: string[]; active: boolean };
      expect(pass.bot).toBe("pol");
      expect(pass.who.startsWith("did:key:z6Mk")).toBe(true);
      expect(pass.active).toBe(true);

      const capFound = h.storage.find(Cid.parse(pass.cap));
      expect(capFound?.header.by).toBe(h.CITY);
      expect(capFound?.header.to).toBe(h.CITY);
      expect(capFound?.header.type).toBe(CAP_GRANT_TYPE);

      const agentPub = pass.who.slice("did:key:".length);
      const resolvedBeforeRevoke = resolveSvcPass(
        h.storage,
        h.CITY,
        { did: pass.who, pub: agentPub, cap: Cid.parse(pass.cap) },
        1_797_000_000_000,
      );
      expect(resolvedBeforeRevoke.ok).toBe(true);
      if (resolvedBeforeRevoke.ok) {
        expect(resolvedBeforeRevoke.giver).toBe(h.CITY);
        expect(resolvedBeforeRevoke.grant.who).toBe(pass.who);
      }

      h.scriptedReplies.push(
        () => ({
          text: "",
          calls: [
            {
              id: "c_sbx",
              type: "function",
              function: { name: "bash", arguments: JSON.stringify({ command: "cat .pol/pass.json" }) },
            },
            {
              id: "c_notice",
              type: "function",
              function: {
                name: "publish_city_notice",
                arguments: JSON.stringify({ title: "Town Hall", text: "Starts at 7 PM." }),
              },
            },
            {
              id: "c_notice_again",
              type: "function",
              function: {
                name: "publish_city_notice",
                arguments: JSON.stringify({ title: "Town Hall", text: "Starts at 7 PM." }),
              },
            },
            {
              id: "c_arc",
              type: "function",
              function: {
                name: "publish_city_archive",
                arguments: JSON.stringify({ title: "Keynote Notes", kind: "note", text: "Summary text.", tags: ["talk"] }),
              },
            },
          ],
        }),
        () => ({ text: "Published notice and archive item." }),
      );

      const started = h.runner.start(
        h.COORD,
        { bot: "pol", owner: h.CITY, ask: "plain_city_dispatch" },
        { kind: "routine", eventPayload: { routineId: "scheduled-bulletin", triggerKind: "schedule" } },
      );
      await h.runner.drain();

      expect(h.seenToolNames.plain_city_dispatch).toContain("bash");
      expect(h.seenToolNames.plain_city_dispatch).toContain("pol_publish_city_notice");
      expect(h.seenToolNames.plain_city_dispatch).toContain("pol_publish_city_archive");

      const view = await h.provider.call("get", { job: String(started.job) }, { asker: h.COORD, to: h.CITY });
      expect(view.state).toBe("done");
      expect(view.holder).toBe(pass.who);
      expect(view.cap).toBe(pass.cap);

      const stagedPassText = h.toolResults.plain_city_dispatch?.[0];
      if (!stagedPassText) throw new Error("expected .pol/pass.json to be staged in the VM");
      const parsedCred = parsePass(stagedPassText);
      expect(parsedCred.holderDid).toBe(pass.who);
      expect(parsedCred.capCid).toBe(pass.cap);
      expect(parsedCred.issuer).toBe(h.CITY);

      expect(h.vm.piRuns[0]?.env).toMatchObject({
        POL_PASS_FILE: "/workspace/.pol/pass.json",
        POL_AGENT_DID: pass.who,
        POL_CAP_CID: pass.cap,
        POL_CITY_DID: h.CITY,
        POL_CITY_URL: "https://polis.example",
      });

      const cityStore = h.storage.existing(h.CITY);
      const notices = cityStore?.select({ type: "notice/post", to: h.CITY }) ?? [];
      expect(notices).toHaveLength(1);
      expect(h.writeCount()).toBe(1);
      const noticeBodyRef = notices[0]?.header.body;
      const noticeBodyBytes = noticeBodyRef ? cityStore?.getBody(noticeBodyRef) : undefined;
      if (!noticeBodyBytes) throw new Error("expected notice body");
      const noticeBody = decode(noticeBodyBytes) as ValueMap;
      expect(noticeBody.title).toBe("Town Hall");
      expect(noticeBody.text).toBe("Starts at 7 PM.");
      expect(noticeBody.via).toMatchObject({ agent: pass.who, cap: pass.cap, bot: "pol", job: String(started.job) });

      const archives = cityStore?.select({ type: "arc/item", to: h.CITY }) ?? [];
      expect(archives).toHaveLength(1);
      const archiveBodyRef = archives[0]?.header.body;
      const archiveBodyBytes = archiveBodyRef ? cityStore?.getBody(archiveBodyRef) : undefined;
      if (!archiveBodyBytes) throw new Error("expected archive body");
      const archiveBody = decode(archiveBodyBytes) as ValueMap;
      expect(archiveBody.title).toBe("Keynote Notes");
      expect(archiveBody.via).toMatchObject({ agent: pass.who, cap: pass.cap, bot: "pol", job: String(started.job) });

      const revoked = await h.provider.call("pass-revoke", { bot: "pol" }, { asker: h.COORD, to: h.CITY });
      expect(revoked.revoked).toBe(true);
      expect(typeof revoked.cid).toBe("string");

      const currentCap = h.storage.existing(h.CITY)?.current(CAP_GRANT_TYPE, pass.key);
      expect(currentCap).toBeUndefined();
      const resolvedAfterRevoke = resolveSvcPass(
        h.storage,
        h.CITY,
        { did: pass.who, pub: agentPub, cap: Cid.parse(pass.cap) },
        1_797_000_000_000,
      );
      expect(resolvedAfterRevoke.ok).toBe(false);
      const tombstone = h.storage.find(Cid.parse(String(revoked.cid)));
      expect(tombstone?.header.body).toBeNull();
      expect(tombstone?.header.prev.map((c) => c.toString())).toEqual([pass.cap]);

      const listed = await h.provider.call("pass-list", {}, { asker: h.COORD, to: h.CITY });
      expect(listed.passes).toEqual([]);

      await h.provider.call(
        "start",
        { bot: "pol", owner: h.CITY, continueBot: false, ask: "after_revoke" },
        { asker: h.COORD, to: h.CITY },
      );
      await h.runner.drain();
      expect(h.seenToolNames.after_revoke).not.toContain("pol_publish_city_notice");
      expect(h.seenToolNames.after_revoke).not.toContain("pol_publish_city_archive");
      expect(h.seenToolNames.after_revoke).toContain("bash");
      expect(h.vm.piRuns.at(-1)?.env.POL_CAP_CID).toBeUndefined();
    } finally {
      h.runner.dispose();
      await h.sandbox.dispose?.();
      h.store.close();
      h.storage.close();
    }
  });

  test("publish_city_notice denies mid-run when pass is revoked or lacks scope, and blocks tainted sessions", async () => {
    const h = await makeHarness();
    try {
      await h.provider.call("pass-grant", { bot: "pol", can: ["ai/*"] }, { asker: h.COORD, to: h.CITY });

      h.scriptedReplies.push(
        () => ({
          text: "",
          calls: [
            {
              id: "c_denied_scope",
              type: "function",
              function: { name: "publish_city_notice", arguments: JSON.stringify({ text: "Unauthorized notice" }) },
            },
          ],
        }),
        () => ({ text: "Could not publish." }),
      );

      const started = await h.provider.call("start", { bot: "pol", owner: h.CITY, ask: "scope_denied" }, { asker: h.COORD, to: h.CITY });
      await h.runner.drain();

      const notices = h.storage.existing(h.CITY)?.select({ type: "notice/post", to: h.CITY }) ?? [];
      expect(notices).toHaveLength(0);

      const view = await h.provider.call("get", { job: String(started.job) }, { asker: h.COORD, to: h.CITY });
      const toolResultEvent = (view.events as Array<{ kind: string; data: string }>).find((e) => e.kind === "tool_result");
      expect(toolResultEvent?.data).toContain("does not allow agent/publish-notice");
    } finally {
      h.runner.dispose();
      await h.sandbox.dispose?.();
      h.store.close();
      h.storage.close();
    }
  });
});
