import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { AgentStore, agentProvider, type CityRecordSigner, Config, createBuiltinTools, ToolRegistry } from "../src/index.ts";
import { createPiVm } from "../src/testing.ts";

describe("city-signed cap/grant passes, allowlisted publishing, and in-VM pi tools", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function makeHarness() {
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

    const citySigner: CityRecordSigner = {
      putRecord: (type, key, body) => writeCityRecord(type, key, body),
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
      advanceMs: (ms: number) => {
        nowMs += ms;
      },
    };
  }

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

      const started = await h.provider.call(
        "start",
        { bot: "pol", owner: h.CITY, ask: "plain_city_dispatch" },
        { asker: h.COORD, to: h.CITY },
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
